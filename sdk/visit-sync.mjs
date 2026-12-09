// Binds the durable queue to one actual Firestore visit. A local projection may contain work awaiting acknowledgement.
const fail = (code,status=409) => Object.assign(new Error(code),{code,status});
export async function offlineVisit(device,household,{actorUid,homeId,listId,sessionId,visitId}) {
  const identity={actorUid,homeId,listId,sessionId,visitId};
  const bytes=new TextEncoder().encode(JSON.stringify(Object.values(identity)));
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  const context='visit:'+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
  const remote=household.visit(listId,sessionId,visitId);
  const receipt=ack=>Object.entries(identity).every(([key,value])=>ack[key]===value);
  async function snapshot() {
    const visit=(await remote.read()).data;
    const picks=[];
    let cursor;
    do {
      const page=await remote.picks({size:100,cursor});
      if (picks.length+page.rows.length>1000) throw fail('visit_too_large',422);
      picks.push(...page.rows);
      cursor=page.nextCursor;
    } while(cursor);
    // Paginated reads are a snapshot only if the visit head still identifies the same set of committed picks.
    if ((await remote.read()).data.revision!==visit.revision) throw fail('visit_changed');
    return {visit,picks};
  }
  async function review() {
    try { return await snapshot(); }
    catch(error) {
      if (error.status===403) await device.revoke(context);
      throw error;
    }
  }
  async function refresh() {
    const cached=await device.read(context);
    if (cached.queue.length || cached.blocked) return cached;
    const state=await review();
    await device.commit(context,{localRevision:cached.localRevision,operationId:crypto.randomUUID(),action:'refresh',
      payload:{remoteRevision:state.visit.revision},state,localOnly:true});
    return device.read(context);
  }
  function projected(state,input) {
    const {visit,picks}=state;
    if (visit.state!=='open') throw fail('visit_is_closed');
    if (input.revision!==visit.revision) throw fail('review_current_revision');
    if (input.kind==='close') {
      if (input.paidCents!==null && (!Number.isSafeInteger(input.paidCents) || input.paidCents<0 ||
        input.paidCents>1000000000 || (!visit.collectedLines && input.paidCents>0))) throw fail('invalid_payment',400);
      return {visit:{...visit,state:'closed',paidCents:input.paidCents,revision:visit.revision+1},picks};
    }
    if (input.kind!=='pick' || !Number.isSafeInteger(input.quantity) || input.quantity<0 ||
      input.quantity>999999 || !Number.isSafeInteger(input.needRevision) || input.needRevision<=0) throw fail('invalid_pick',400);
    const existing=picks.find(row=>row.id===input.needId);
    const picked={...existing,id:input.needId,actorUid,quantity:input.quantity,needRevision:input.needRevision,
      excessConfirmed:input.excessConfirmed??false,operationId:input.operationId};
    return {visit:{...visit,revision:visit.revision+1,
      collectedLines:visit.collectedLines+Number(input.quantity>0)-Number((existing?.quantity??0)>0)},
      picks:[...picks.filter(row=>row.id!==input.needId),picked]};
  }
  async function enqueue(input,localRevision) {
    const rec=await device.read(context);
    if (!rec.state || rec.blocked) throw fail('visit_unavailable');
    if (rec.queue.some(op=>op.status!=='pending')) throw fail('review_conflict_first');
    const state=projected(rec.state,input);
    return device.commit(context,{localRevision,operationId:input.operationId,action:input.kind,payload:input,state});
  }
  async function synchronize() {
    const result=await device.flush(context,async op=>{
      const ack=await remote.mutate(op.payload);
      if (!receipt(ack) || ack.operationId!==op.operationId || ack.revision!==op.payload.revision+1) {
        throw fail('unmatched_visit_receipt',502);
      }
      return {scope:device.scope,context,operationId:ack.operationId,revision:ack.revision};
    });
    if (result.status==='synced') await refresh();
    return result;
  }
  // Require the actual remote revision presented to the shopper. Only a newly confirmed command may replace a conflict.
  async function resolve({localRevision,operationId,remoteRevision,replacement=null}) {
    const remoteState=await review();
    if (remoteState.visit.revision!==remoteRevision) throw fail('refresh_conflict');
    const state=replacement?projected(remoteState,replacement):remoteState;
    return device.resolve(context,{localRevision,operationId,state,replacement:replacement && {
      operationId:replacement.operationId,action:replacement.kind,payload:replacement}});
  }
  async function reauthorize() {
    const cached=await device.read(context);
    return device.reauthorize(context,cached.localRevision,await review());
  }
  return {context,read:()=>device.read(context),refresh,review,enqueue,synchronize,resolve,reauthorize};
}
