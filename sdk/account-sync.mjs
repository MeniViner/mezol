import {comparisonScope} from './shopping-choices.mjs';

const actions=new Set(['consents','notifications','preference','remove-preference','stores','loyalty','reset-learning']);
// request(path, body?) returns unwrapped account API data and throws {status} on HTTP errors.
// Use the signed-in identity's transport. scope comes from GET /api/account/v1/profile.
export function offlineAccount(device,request) {
  const context='private-profile-v1';
  const base='/api/account/v1/';
  const read=()=>device.read(context);
  const fail=(code,status=409)=>Object.assign(new Error(code),{code,status});
  async function review() {
    const before=await read();
    if (before.blocked) throw fail('permission_denied',403);
    let fresh;
    try { fresh=await request(base+'profile'); }
    catch (error) {
      if (error.status===403 || error.status===410) await device.revoke(context);
      throw error;
    }
    if (fresh.scope!==device.scope) throw fail('identity_changed',401);
    if ((await read()).localRevision!==before.localRevision) throw fail('review_profile');
    return fresh;
  }
  async function refresh() {
    const cached=await read();
    if (cached.queue.length || cached.blocked) return cached;
    const fresh=await review();
    await device.commit(context,{localRevision:cached.localRevision,operationId:crypto.randomUUID(),action:'refresh',
      payload:{revision:fresh.revision},state:fresh,localOnly:true});
    return read();
  }
  async function enqueue(action,input,{localRevision,operationId}) {
    const record=await read();
    if (!record.state || record.blocked || record.queue.some(op=>op.status!=='pending')) throw fail('review_profile');
    const {state,payload}=project(record.state,action,input,operationId);
    await device.commit(context,{localRevision,operationId,action,payload,state});
    return read();
  }
  function project(current,action,input,operationId) {
    if (!actions.has(action)) throw fail('unsupported_offline_command',400);
    const state=structuredClone(current), profile=state.profile;
    // Suppress learning, suggestions and notifications immediately when consent is withdrawn offline.
    // An expansion of consent is shown only after a verified server acknowledgement.
    if (action==='consents') {
      for (const [key,value] of Object.entries(input.settings??{})) if (value===false) profile.consents[key]=false;
      if (input.settings?.measurement===false) {
        profile.measurements=[];
        delete profile.measurementWeeks;
      }
    } else if (action==='notifications') {
      profile.notifications.kinds=profile.notifications.kinds.filter(kind=>input.settings?.kinds?.includes(kind));
    } else if (action==='reset-learning') {
      profile.departmentObservations=[]; profile.feedback=[]; state.departmentSuggestions=[];
    }
    if (!profile.consents.learning || !profile.consents.personalization) state.departmentSuggestions=[];
    const payload={...input,operationId,scope:device.scope,revision:state.revision};
    state.revision++;
    return {state,payload};
  }
  // Resolve only the displayed conflict. Never auto-merge independent consent
  // changes. Dependent pending operations require their own review.
  async function resolve({localRevision,operationId,remoteRevision,replacement=null}) {
    const fresh=await review();
    if (fresh.revision!==remoteRevision) throw fail('refresh_conflict');
    if (!replacement) return device.resolve(context,{localRevision,operationId,state:fresh});
    const {action,input,operationId:nextId}=replacement;
    const {state,payload}=project(fresh,action,input,nextId);
    return device.resolve(context,{localRevision,operationId,state,replacement:{action,payload,operationId:nextId}});
  }
  // Use only explicit commercial store IDs. Never attach a profile or location
  // to the public query, and never apply an exception to future comparisons.
  async function planStores(basket,{contextRef=null,allowForThisTrip=[]}={}) {
    const local=await read();
    if (!local.state || local.blocked || local.queue.length) throw fail('review_profile');
    const suffix=contextRef===null?'':'?contextRef='+encodeURIComponent(contextRef);
    const fresh=await request(base+'planning-context'+suffix);
    if (fresh.scope!==device.scope || fresh.contextRef!==contextRef || fresh.revision!==local.state.revision ||
      (await read()).localRevision!==local.localRevision) throw fail('review_profile');
    const excludedStoreIds=fresh.stores.filter(s=>s.role==='excluded').map(s=>s.storeId);
    return comparisonScope(basket,{excludedStoreIds,allowForThisTrip});
  }
  async function synchronize() {
    const result=await device.flush(context,async op=>{
      if (!actions.has(op.action) || op.payload.scope!==device.scope || op.payload.operationId!==op.operationId) {
        throw fail('invalid_account_operation',400);
      }
      const ack=await request(base+op.action,op.payload);
      if (ack.scope!==device.scope || ack.operationId!==op.operationId || ack.appliedRevision!==op.payload.revision+1) {
        throw fail('unmatched_account_receipt',502);
      }
      return {scope:ack.scope,context,operationId:ack.operationId,revision:ack.appliedRevision};
    });
    if (result.status==='synced') await refresh();
    return result;
  }
  // Read-only use while a consent edit is offline must also apply this local gate.
  async function suggestions(listId) {
    const local=await read();
    const allowed=local.state?.profile?.consents;
    if (local.blocked || local.queue.length || !allowed?.learning || !allowed.personalization) return [];
    const result=await request(base+'suggestions'+(listId?'?listId='+encodeURIComponent(listId):''));
    const current=await read();
    if (result.scope!==device.scope || current.localRevision!==local.localRevision ||
      result.consentRevision!==current.state.profile.consentRevision) return [];
    return result.suggestions;
  }
  // Foreground activity for one authorized visit. Keep a per-visit revision cursor after displaying the batch.
  async function householdNotices(visit,actorUid,afterRevision) {
    const local=await read();
    if (local.blocked || local.queue.length || !local.state?.profile.notifications.kinds.includes('household')) {
      return {notices:[],nextRevision:afterRevision,hasMore:false};
    }
    const fresh=await request(base+'profile');
    if (fresh.scope!==device.scope || !fresh.profile.notifications.kinds.includes('household')) return {notices:[],nextRevision:afterRevision,hasMore:false};
    const events=await visit.activity(afterRevision);
    const notices=[];
    let nextRevision=afterRevision;
    for (const event of events.operations) {
      nextRevision=event.visitRevision;
      if (event.actorUid===actorUid) continue;
      const key=[device.scope,events.homeId,events.listId,events.sessionId,events.visitId,event.operationId];
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(key)));
      const candidateId=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
      if (!fresh.profile.mutedNotices.includes(candidateId)) notices.push({candidateId,kind:'household',homeId:events.homeId,
        sessionId:events.sessionId,visitId:events.visitId,operation:event.kind,revision:event.visitRevision,recordedAt:event.recordedAt});
    }
    if ((await read()).localRevision!==local.localRevision) return {notices:[],nextRevision:afterRevision,hasMore:false};
    return {notices,nextRevision,hasMore:events.hasMore};
  }
  return {context,refresh,read,enqueue,synchronize,review,resolve,planStores,suggestions,householdNotices};
}
