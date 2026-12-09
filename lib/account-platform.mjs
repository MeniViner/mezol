import {digest,id,requireValue} from './purchase-plan.mjs';
import {purchaseKey} from './purchases.mjs';
import {sourceListsKey,sourceListService} from './source-lists.mjs';
import {freshProfile,ownerScope,privateCommands,recurringSuggestions,suggestedOrders} from './private-profile.mjs';

import {accountOffers} from './account-notices.mjs';

export function accountService(store, now = Date.now, execute) {
  const lists=sourceListService(store);
  async function snapshot(user) {
    const library=await store.get(sourceListsKey(user));
    requireValue(!library?.deleted,'Private library was erased',410);
    return library ?? {revision:0,lists:[],drafts:[],activeDraftId:null};
  }
  async function purchases(user) {
    const ledger=await store.get(purchaseKey(user));
    requireValue(!ledger?.deleted,'Private purchase ledger was erased',410);
    return ledger;
  }
  async function read(user, action, listId, requestedScopes) {
    const library=await snapshot(user);
    const profile=library.profile ?? freshProfile();
    const scope=ownerScope(user), revision=library.revision;
    if (action==='profile') return {scope,revision,profile,departmentSuggestions:suggestedOrders(profile),
      guestPreferenceReview:library.guestArchive?.preferences??[]};
    if (action==='guest-history') return {scope,revision,purchases:library.guestArchive?.purchases??[]};
    if (action==='planning-context') {
      const contextRef=listId==null ? null : id(listId);
      const scoped=profile.stores.filter(row=>row.contextRef===null);
      if (contextRef!==null) scoped.push(...profile.stores.filter(row=>row.contextRef===contextRef));
      const selected=new Map();
      // An exclusion always wins. A persistent preference is still reviewable for this trip.
      for (const store of scoped) if (selected.get(store.storeId)!=='excluded') selected.set(store.storeId,store.role);
      return {scope,revision,consentRevision:profile.consentRevision,contextRef,preferences:profile.preferences,
        stores:[...selected].map(([storeId,role])=>({storeId,role})),memberships:profile.memberships};
    }
    const permittedScopes=['lists','drafts','preferences','purchases'];
    const selectedScopes=action==='export' && requestedScopes != null ? requestedScopes.split(',') : permittedScopes;
    requireValue(selectedScopes.every(key=>permittedScopes.includes(key)) && new Set(selectedScopes).size===selectedScopes.length,
      'Unknown or duplicate personal export scope');
    const usesHistory=action==='export' ? selectedScopes.includes('purchases') : profile.consents.learning && profile.consents.personalization;
    const ledger=usesHistory ? await purchases(user) : null;
    // The purchase read occurred while the private library and its consent generation were stable.
    requireValue((await snapshot(user)).revision===revision,'Private data changed. Retry this read.',409);
    if (action==='export') {
      const sessions=Object.entries(ledger??{}).filter(([key])=>key.startsWith('trip:'))
        .map(([,session])=>{ const {operations,...data}=session; return data; });
      return {schemaVersion:1,scope,asOf:new Date(now()).toISOString(),revision,selectedScopes,
        ...(selectedScopes.includes('lists') && {lists:library.lists}),
        ...(selectedScopes.includes('drafts') && {drafts:library.drafts,activeDraftId:library.activeDraftId}),
        ...(selectedScopes.includes('preferences') && {profile,guestPreferenceReview:library.guestArchive?.preferences??[]}),
        ...(selectedScopes.includes('purchases') && {purchases:sessions,guestReportedPurchases:library.guestArchive?.purchases??[]})};
    }
    requireValue(action==='suggestions','Unknown account query',404);
    const list=listId ? library.lists.find(row=>row.id===id(listId)) : null;
    requireValue(!listId || (list && !list.archived),'Target list is unavailable',404);
    const suggestions=recurringSuggestions(profile,ledger,list);
    const notices=profile.notifications.kinds.includes('recurring') ? suggestions.filter(hit=>!hit.alreadyPresent)
      .map(hit=>({kind:'recurring',candidateId:digest([scope,'recurring',list?.id??null,hit.suggestionId]),
        suggestionId:hit.suggestionId,listId:list?.id??null}))
      .filter(row=>!profile.mutedNotices.includes(row.candidateId)) : [];
    return {scope,revision,consentRevision:profile.consentRevision,listRevision:list?.revision ?? null,suggestions,notices};
  }
  async function write(user, action, body) {
    requireValue(body && typeof body==='object' && !Array.isArray(body),'Invalid account mutation');
    requireValue(body.scope===ownerScope(user),'The signed-in account changed',409);
    const {scope,...input}=body;
    const ledger=['apply-recurring','feedback','record-order'].includes(action) ? await purchases(user) : null;
    const result=await lists.write(user,action,input,{now:now(),ledger});
    const data={scope,operationId:input.operationId,revision:result.revision,appliedRevision:result.appliedRevision,replayed:result.replayed};
    if (action==='import-guest') {
      const current=await snapshot(user);
      const record=current.guestImports?.find(record=>record.migrationId===input.migrationId);
      requireValue(record,'Migration receipt is unavailable',409);
      data.mapping=record.mapping;
    }
    return data;
  }
  async function offers(user,input) {
    const current=await snapshot(user);
    const result=await accountOffers(current,ownerScope(user),input,execute,now());
    requireValue((await snapshot(user)).revision===current.revision,'Refresh changed notification preferences',409);
    return result;
  }
  return {read,write,offers};
}

export function accountRoutes(store, readJson, execute) {
  const service=accountService(store,Date.now,execute), base='/api/account/v1/';
  const routes={};
  for (const action of ['profile','planning-context','suggestions','guest-history','export']) {
    routes['GET '+base+action]=(url,req,res,me)=>service.read(me,action,url.searchParams.get(action==='planning-context'?'contextRef':'listId'),url.searchParams.get('scopes'));
  }
  routes['POST '+base+'check-offers']=async (url,req,res,me)=>service.offers(me,await readJson(req,4000));
  for (const action of Object.keys(privateCommands)) {
    routes['POST '+base+action]=async (url,req,res,me)=>service.write(me,action,await readJson(req,action==='import-guest'?320_000:32_000));
  }
  return routes;
}
