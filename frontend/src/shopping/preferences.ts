import { comparisonScope } from '../../../sdk/client.mjs';
import type { Api, ServingRequest } from '../api';
import type { components } from '../contract';
import type { Need } from './model';

export type Policy = components['schemas']['PlanningContext'];
type PlanningRequest = Extract<ServingRequest, { operation: 'plan_basket' }>;
const applyScope = comparisonScope as unknown as (request: PlanningRequest, options: { excludedStoreIds: string[] }) => { request: PlanningRequest | null };
export const scopedComparison = (request: PlanningRequest, excludedStoreIds: string[]) =>
  applyScope(request, { excludedStoreIds }).request;
type Required = Policy['preferences'][number];
type Profile = { suggested_family?: { family_id?: string } | null; family_conflict?: boolean };
type Resolve = {
  delivery?: {mode?: string};
  release_id: string;
  state: string;
  selected_product_id?: string;
  candidates?: { product: { id: string }; catalog_profile?: Profile; eligible_for_selection?: boolean }[];
};
export async function readPolicy(api: Api, scope: string, contextRef?: string, signal?: AbortSignal) {
  const policy = await api.read<Policy>('account', 'planning-context', contextRef ? { contextRef } : {}, { signal });
  if (policy.scope !== scope || (policy.contextRef ?? undefined) !== contextRef) {
    throw new Error('התקבלו הגדרות מקנייה אחרת. יש לטעון את הקנייה מחדש.');
  }
  return policy;
}
export function checkPriorMemberships(policy: Policy, saved: {storeId:string; clubId:string}[] = []) {
  for (const {storeId, clubId} of saved) {
    const chain = storeId.match(/^mezol:store:v1:([0-9]{13}):/)?.[1];
    if (!chain || clubId === '0' || !policy.memberships.some(entry =>
      entry.retailerId === chain && entry.clubId === clubId && entry.membershipState === 'declared')) {
      throw new Error('החברות במועדון השתנתה. יש לסקור את יתרת הקנייה לפני עדכון ההטבות.');
    }
  }
}

export const excludedStores = (policy?: Policy | null) => policy?.stores.filter(row => row.role === 'excluded').map(row => row.storeId) ?? [];
const normalized = (value: string) => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');

function toRequirements(need: Need, preferences: Required[]) {
  const requirements: Record<string, unknown> = { ...need.requirements };
  const original = requirements.required_claims;
  const claims = Array.isArray(original) ? [...original] as {kind:string;name:string}[] : [];
  for (const preference of preferences) {
    const value = preference.value.trim();
    if (!value || normalized(value) === 'לא ידוע' || normalized(value) === 'unknown') return null;
    if (preference.attribute === 'variant') {
      const fat = normalized(value).match(/^(\d{1,3}(?:[.,]\d+)?)\s*(?:%|אחוז(?:ים)?)(?: שומן)?$/u);
      const medium = /^(?:טונה )?במים$/.test(normalized(value)) ? 'water'
        : /^(?:טונה )?בשמן$/.test(normalized(value)) ? 'oil' : null;
      if (fat) {
        const percent = Number(fat[1].replace(',', '.'));
        if (percent > 100 || (requirements.fat_percent !== undefined && requirements.fat_percent !== percent)) return null;
        requirements.fat_percent = percent;
      } else if (medium) {
        if (requirements.tuna_medium !== undefined && requirements.tuna_medium !== medium) return null;
        requirements.tuna_medium = medium;
      } else return null;
      continue;
    }
    if (preference.attribute === 'brand') {
      const previous = requirements.brand;
      if (typeof previous === 'string' && normalized(previous) !== normalized(value)) return null;
      requirements.brand = value;
      continue;
    }
    const kinds: Partial<Record<Required['attribute'], string>> = { diet: 'dietary_declaration', kosher: 'certification', allergen: 'ingredient_declaration' };
    const kind = kinds[preference.attribute];
    if (!kind || value.length > 100) return null;
    if (!claims.some(claim => claim.kind === kind && normalized(claim.name) === normalized(value))) claims.push({ kind, name: value });
  }
  if (claims.length > 8) return null;
  if (claims.length) requirements.required_claims = claims;
  return requirements;
}

// A profile preference does not authorize substitutions. Retain unmatched and
// unverified needs in the coverage denominator until the shopper reviews them.
export async function reviewRequiredPreferences(
  api: Api, policy: Policy | null, needs: Need[], release: string | null, regions: string[], signal?: AbortSignal,
) {
  const required = policy?.preferences.filter(row => row.kind === 'required') ?? [];
  if (!required.length) return { rows: needs, held: [] as string[] };
  const held = new Set<string>();
  const familyRequired = required.some(row => row.targetKind === 'family');
  const rows: Need[] = [];
  for (let cursor = 0; cursor < needs.length; cursor += 3) {
    const reviewed = await Promise.all(needs.slice(cursor, cursor + 3).map(async need => {
      const hold = (requirements = need.requirements) => {
        held.add(need.name);
        return { ...need, productId: null, approval: undefined, packageTarget: undefined, requirements };
      };
      const { productId } = need;
      const lookup = productId && regions.length ? { product_id: productId, regions } : null;
      let family = typeof need.requirements?.family_id === 'string' ? need.requirements.family_id : undefined;
      if (familyRequired && !family && lookup && release) {
        try {
          const reply = await api.catalog<Resolve>({ operation: 'resolve_intent', lookup }, { signal });
          const profile = reply.candidates?.find(row => row.product.id === productId)?.catalog_profile;
          if (reply.delivery?.mode !== 'cached' && reply.release_id === release && !profile?.family_conflict) family = profile?.suggested_family?.family_id;
        } catch (error) {
          if (signal?.aborted) throw error;
        }
      }
      const matching = required.filter(preference =>
        preference.targetKind === 'sku' && preference.targetId === productId ||
        preference.targetKind === 'intent' && preference.targetId === need.id ||
        preference.targetKind === 'family' && preference.targetId === family);
      if (familyRequired && !family) return hold();
      if (!matching.length) return need;
      const requirements = toRequirements(need, matching);
      if (!requirements || !lookup || !productId || !release) return hold(requirements ?? need.requirements);
      try {
        const reply = await api.catalog<Resolve>({
          operation: 'resolve_intent', lookup, requirements,
          approval: { product_id: productId, release_id: release },
        }, { signal });
        if (reply.delivery?.mode !== 'cached' && reply.state === 'confirmed' && reply.release_id === release && reply.selected_product_id === productId)
          return { ...need, requirements, approval: { lookup, releaseId: release } };
      } catch (error) {
        if (signal?.aborted) throw error;
      }
      return hold(requirements);
    }));
    rows.push(...reviewed);
  }
  return { rows, held: [...held] };
}
