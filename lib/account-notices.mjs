// A foreground, user-requested check of one exact private list item. The feed sees only commercial keys.
import {verifiedShelfCells} from './basket-plan.mjs';
import {digest,fields,id,requireValue} from './purchase-plan.mjs';

export async function accountOffers(library,scope,input,execute,now) {
  fields(input,['scope','listId','itemId','region','storeId','releaseId']);
  requireValue(input.scope===scope,'The signed-in account changed',409);
  const profile=library.profile;
  const kinds=profile?.notifications.kinds ?? [];
  const no=(state)=>({scope,state,candidates:[]});
  if (!kinds.some(kind=>['price-drop','promotion'].includes(kind))) return no('disabled');
  const list=library.lists.find(row=>row.id===id(input.listId) && !row.archived);
  const item=list?.items.find(row=>row.id===id(input.itemId));
  requireValue(item,'Private list item was not found',404);
  const storeId=id(input.storeId), region=id(input.region), releaseId=input.releaseId;
  requireValue(typeof releaseId==='string' && /^[a-f0-9]{64}$/.test(releaseId),'Invalid release');
  if (profile.stores.some(store=>store.storeId===storeId && store.role==='excluded') || !item.productId ||
      ['conditional','deferred','requires_review'].includes(item.intent?.status) ||
      !['package','kg','g'].includes(item.unit)) return no('not_relevant');
  if (!execute) return no('source_unavailable');
  const line={product_id:item.productId,unit:item.unit==='package'?'package':'kg',
    quantity:item.unit==='package'?item.quantity:String(item.unit==='g'?item.quantity/1000:item.quantity)};
  const params={regions:[region],store_ids:[storeId]};
  const response=await execute({operation:'basket_for_checkout',...params,release_id:releaseId,lines:[line]});
  if (response.status!==200) return no('source_unavailable');
  const quote=response.data;
  if (quote?.release_id!==releaseId || quote?.state==='review_release') return no('review_release');
  const verified=verifiedShelfCells({lines:[line],store_ids:[storeId],max_stops:1,extra_stop_cost_cents:0},quote)[0][0];
  const at=Date.parse(quote.at);
  // A frozen test clock, old cached result, or future quote cannot be presented to a live shopper as a new notification.
  if (verified.reason || !Number.isFinite(at) || Math.abs(now-at)>60_000) return no('price_unavailable');
  const cell=quote.lines[0].stores[storeId];
  const min=profile.notifications.minDropCents;
  const candidates=[];
  function candidate(kind,source,values) {
    const candidateId=digest([scope,kind,list.id,item.id,storeId,source]);
    if (!profile.mutedNotices.includes(candidateId)) candidates.push({candidateId,kind,storeId,itemId:item.id,
      productId:item.productId,releaseId,sourceTimestamp:verified.source_timestamp,...values});
  }
  if (kinds.includes('promotion') && cell.promotion_freshness?.status==='fresh') {
    // Club codes can repeat between retailers. Local membership is checked against the canonical chain.
    const retailerId=/^mezol:store:v1:([^:]+):/.exec(storeId)?.[1];
    const eligible=(cell.promotions??[]).filter(p=>{
      const club=p.eligibility==='club_quote' && profile.memberships.some(m=>
        m.retailerId===retailerId && m.clubId===p.club_id && m.membershipState==='declared');
      return (p.eligibility==='eligible' && p.club_id==='0' || club) && !p.minimum_basket_cents &&
        Date.parse(p.starts_at)<=now && now<Date.parse(p.ends_at) && Number.isSafeInteger(p.offer_total_cents) &&
        p.offer_total_cents>=0 && verified.shelf_cents-p.offer_total_cents>=Math.max(1,min);
    }).sort((a,b)=>a.offer_total_cents-b.offer_total_cents || String(a.id).localeCompare(String(b.id)));
    const best=eligible[0];
    if (best) candidate('promotion',[best.id,best.ends_at,best.offer_total_cents],{shelfCents:verified.shelf_cents,
      estimatedOfferCents:best.offer_total_cents,expiresAt:best.ends_at});
  }
  if (kinds.includes('price-drop')) {
    const result=await execute({operation:'history',...params,ident:item.productId,limit:1});
    if (result.status!==200 || result.data?.release_id!==releaseId)
      return {...no('history_unavailable'),candidates};
    const change=result.data.history_input_loaded && result.data.events?.[0];
    if (change?.same_basis===true && change.store_id===storeId && Number.isSafeInteger(change.before_cents) &&
      change.after_cents===verified.unit_price_cents && change.before_cents-change.after_cents>=Math.max(1,min) &&
      Number.isFinite(Date.parse(change.observed_at)) && Date.parse(change.observed_at)<=now) {
      candidate('price-drop',[change.observed_at,change.after_cents],{priorUnitCents:change.before_cents,
        currentUnitCents:change.after_cents,observedAt:change.observed_at});
    }
  }
  return {scope,state:'checked',candidates};
}
