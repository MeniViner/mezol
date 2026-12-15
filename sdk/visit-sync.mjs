// Binds the durable queue to one actual Firestore visit. A local projection may contain work awaiting acknowledgement.
const fail = (code,status=409) => Object.assign(new Error(code),{code,status});
export async function offlineVisit(device,household,{actorUid,homeId,listId,sessionId,visitId}) {
  const identity={actorUid,homeId,listId,sessionId,visitId};
  const bytes=new TextEncoder().encode(JSON.stringify(Object.values(identity)));
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  const context='visit:'+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
  const remote=household.visit(listId,sessionId,visitId);
  if (remote.actorUid!==actorUid || remote.homeId!==homeId) throw fail('visit_identity_mismatch',403);
  const receipt=ack=>Object.entries(identity).every(([key,value])=>ack[key]===value);
  async function snapshot() {
    const actorGrantAt=await remote.grantAt();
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
    if ((await remote.grantAt())?.timestampValue!==actorGrantAt?.timestampValue) throw fail('membership_changed',403);
    return {visit,picks,actorGrantAt};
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
    if (cached.blocked) return cached;
    if (cached.queue.length) {
      // A pending local projection must never let a known access loss be ignored.
      const checked=await review();
      if (Object.hasOwn(cached.state,'actorGrantAt') &&
          checked.actorGrantAt?.timestampValue!==cached.state.actorGrantAt?.timestampValue) {
        await device.revoke(context);
        throw fail('membership_changed',403);
      }
      return device.read(context);
    }
    const state=await review();
    const undo=cached.state?.undoPick;
    if (state.visit.state==='open' && undo && undo.operationId===state.visit.lastOperationId &&
        undo.revision===state.visit.revision && cached.state.actorGrantAt?.timestampValue===state.actorGrantAt?.timestampValue) {
      state.undoPick=undo;
    }
    await device.commit(context,{localRevision:cached.localRevision,operationId:crypto.randomUUID(),action:'refresh',
      payload:{remoteRevision:state.visit.revision},state,localOnly:true});
    return device.read(context);
  }
  function projected(state,input) {
    const {visit,picks}=state;
    if (!Object.hasOwn(state,'actorGrantAt')) throw fail('refresh_membership');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(input.operationId??'')) throw fail('invalid_operation',400);
    if (visit.state!=='open') throw fail('visit_is_closed');
    if (input.revision!==visit.revision) throw fail('review_current_revision');
    if (input.kind==='close') {
      if (input.paidCents!==null && (!Number.isSafeInteger(input.paidCents) || input.paidCents<0 ||
        input.paidCents>1000000000 || (!visit.collectedLines && input.paidCents>0))) throw fail('invalid_payment',400);
      return {actorGrantAt:state.actorGrantAt,visit:{...visit,state:'closed',paidCents:input.paidCents,revision:visit.revision+1,lastOperationId:input.operationId},picks};
    }
    if (input.kind!=='pick' || typeof input.needId!=='string' || !/^[A-Za-z0-9_-]{1,80}$/.test(input.needId) ||
      typeof (input.excessConfirmed??false)!=='boolean' || !Number.isSafeInteger(input.quantity) || input.quantity<0 ||
      input.quantity>999999 || !Number.isSafeInteger(input.needRevision) || input.needRevision<=0) throw fail('invalid_pick',400);
    const existing=picks.find(row=>row.id===input.needId);
    const picked={...existing,id:input.needId,actorUid,quantity:input.quantity,needRevision:input.needRevision,
      excessConfirmed:input.excessConfirmed??false,operationId:input.operationId};
    // The inverse stores the previous absolute quantity only for the same need
    // revision. A changed unit/package or sealed visit must never be undone.
    const undoPick=existing && existing.needRevision!==input.needRevision ? null : {
      operationId:input.operationId,revision:visit.revision+1,needId:input.needId,
      needRevision:input.needRevision,quantity:existing?.quantity??0,excessConfirmed:existing?.excessConfirmed??false
    };
    return {actorGrantAt:state.actorGrantAt,undoPick,visit:{...visit,lastOperationId:input.operationId,revision:visit.revision+1,
      collectedLines:visit.collectedLines+Number(input.quantity>0)-Number((existing?.quantity??0)>0)},
      picks:[...picks.filter(row=>row.id!==input.needId),picked]};
  }
  async function enqueue(input,localRevision) {
    const rec=await device.read(context);
    if (!rec.state || rec.blocked) throw fail('visit_unavailable');
    if (rec.queue.some(op=>op.status!=='pending')) throw fail('review_conflict_first');
    const state=projected(rec.state,input);
    return device.commit(context,{localRevision,operationId:input.operationId,action:input.kind,payload:{...input,actorGrantAt:state.actorGrantAt},state});
  }
  // Undo is a compensating, revision-checked write. Removing a possibly delivered
  // command from the outbox would be unsafe after a lost acknowledgement.
  async function undo({localRevision,operationId,undoOf,excessConfirmed=false}) {
    const record=await device.read(context), previous=record.state?.undoPick;
    if (localRevision!==record.localRevision || !previous || undoOf!==previous.operationId ||
        previous.revision!==record.state.visit.revision || operationId===undoOf) throw fail('review_current_pick');
    if (previous.excessConfirmed && excessConfirmed!==true) throw fail('confirm_prior_overage');
    return enqueue({kind:'pick',needId:previous.needId,needRevision:previous.needRevision,
      revision:previous.revision,quantity:previous.quantity,excessConfirmed:previous.excessConfirmed,operationId},localRevision);
  }
  async function synchronize() {
    const result=await device.flush(context,async op=>{
      // Older queues must be reviewed against the current membership first.
      if (!Object.hasOwn(op.payload,'actorGrantAt')) throw fail('refresh_membership');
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
    const cached=await device.read(context);
    if (cached.blocked || cached.queue[0]?.operationId!==operationId || cached.localRevision!==localRevision)
      throw fail('refresh_conflict');
    const remoteState=await review();
    if (!cached.state || !Object.hasOwn(cached.state,'actorGrantAt') ||
        cached.state.actorGrantAt?.timestampValue!==remoteState.actorGrantAt?.timestampValue) {
      await device.revoke(context);
      throw fail('membership_changed',403);
    }
    if (remoteState.visit.revision!==remoteRevision) throw fail('refresh_conflict');
    const state=replacement?projected(remoteState,replacement):remoteState;
    return device.resolve(context,{localRevision,operationId,state,replacement:replacement && {
      operationId:replacement.operationId,action:replacement.kind,payload:{...replacement,actorGrantAt:remoteState.actorGrantAt}}});
  }
  async function reauthorize() {
    const cached=await device.read(context);
    return device.reauthorize(context,cached.localRevision,await review());
  }
  return {context,read:()=>device.read(context),refresh,review,enqueue,undo,synchronize,resolve,reauthorize};
}
