// Browser-only storage. A context identifies one private library, draft, or household visit.
// Bind account scopes to the authenticated /api/account/v1/profile response.
const stores = ['context','identity'];
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9:._|-]{0,180}$/.test(value);
function check(value, code) { if (!value) throw Object.assign(new Error(code),{code}); }
function requestResult(request) {
  return new Promise((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
function complete(tx) {
  return new Promise((resolve,reject)=>{
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error ?? new Error('Storage transaction aborted'));
    tx.onerror=()=>{};
  });
}
const blank = () => ({localRevision:0,state:null,queue:[],recent:[],blocked:false});
const copy = value => structuredClone(value);
const stable = value => JSON.stringify(value,(_,v) => v && typeof v==='object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);

async function fingerprint(value) {
  const bytes=new TextEncoder().encode(stable(value));
  check(bytes.length<=480_000,'operation_too_large');
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return [...new Uint8Array(hash)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}

export async function openOfflineShopping({database='mezol-shopping-v1',indexedDB=globalThis.indexedDB}={}) {
  check(indexedDB,'storage_unavailable');
  const request=indexedDB.open(database,1);
  request.onupgradeneeded=()=>{ for (const name of stores) request.result.createObjectStore(name); };
  const db=await requestResult(request);
  db.onversionchange=()=>db.close();
  function transaction(mode) {
    return mode==='readwrite' ? db.transaction(stores,mode,{durability:'strict'}) : db.transaction(stores,mode);
  }
  // All local contexts and tabs observe the same active sign-in generation. Old handles cannot write after a switch.
  async function activate(scope) {
    check(identifier(scope),'invalid_scope');
    const tx=transaction('readwrite'), done=complete(tx);
    const identity=tx.objectStore('identity');
    const prior=await requestResult(identity.get('active'));
    const epoch=prior?.scope===scope ? prior.epoch : (prior?.epoch??0)+1;
    identity.put({scope,epoch},'active');
    await done;
    async function access(context, mode, apply) {
      check(identifier(context),'invalid_context');
      const tx=transaction(mode), done=complete(tx);
      const key=[scope,context], contexts=tx.objectStore('context');
      try {
        const [active, prior]=await Promise.all([requestResult(tx.objectStore('identity').get('active')),
          requestResult(contexts.get(key))]);
        check(active?.scope===scope && active.epoch===epoch,'identity_changed');
        const record=prior ?? blank();
        const result=apply(record);
        if (mode==='readwrite') contexts.put(record,key);
        await done;
        return result;
      } catch (error) {
        try { tx.abort(); } catch {}
        await done.catch(()=>{});
        throw error;
      }
    }
    function read(context) {
      return access(context,'readonly',record=>copy(record));
    }
    function remember(record, operationId, hash) {
      record.recent=[...record.recent.slice(-127),{operationId,hash}];
    }
    // Supply the entire next projection and its previously read localRevision.
    // The projection and the operation become durable together, including during a reload.
    async function commit(context,{localRevision,operationId,action,payload,state,localOnly=false}) {
      check(identifier(operationId) && identifier(action) && payload && typeof payload==='object' &&
        state!==undefined && Number.isSafeInteger(localRevision),'invalid_operation');
      check(typeof localOnly==='boolean','invalid_operation');
      // The payload is the complete command. The projection can be recomputed on a lost acknowledgement.
      const hash=await fingerprint({action,payload});
      return access(context,'readwrite',record=>{
        check(!record.blocked,'permission_denied');
        const previous=[...record.queue,...record.recent].find(op=>op.operationId===operationId);
        if (previous) {
          check(previous.hash===hash,'operation_id_reused');
          return {localRevision:record.localRevision,replayed:true};
        }
        check(record.localRevision===localRevision,'local_conflict');
        check(localOnly || record.queue.length<128,'offline_queue_full');
        if (localOnly) remember(record,operationId,hash);
        else record.queue.push({scope,context,operationId,action,payload:copy(payload),hash,status:'pending'});
        record.state=copy(state);
        check(new TextEncoder().encode(stable(record)).length<=2_000_000,'offline_context_full');
        return {localRevision:++record.localRevision,replayed:false};
      });
    }
    // Invoked once on reconnection or retry. send authenticates the captured scope and
    // returns {scope, context, operationId, revision} only after the server durably accepts.
    async function flush(context,send) {
      for (let i=0;i<128;i++) {
        const record=await read(context);
        if (record.blocked) return {status:'permission_denied'};
        const head=record.queue[0];
        if (!head) return {status:'synced'};
        if (head.status!=='pending') return {status:head.status,operationId:head.operationId};
        let ack;
        try { ack=await send(copy(head)); }
        catch (error) {
          if (error.status===403 || error.status===410) {
            await revoke(context);
            return {status:'permission_denied'};
          }
          if (error.status===401) return {status:'authentication_required'};
          const status=error.status===409 ? 'conflict' : error.status>=400 && error.status<500 &&
            ![408,425,429].includes(error.status) ? 'rejected' : 'retryable';
          if (status!=='retryable') await access(context,'readwrite',latest=>{
            if (latest.queue[0]?.operationId===head.operationId) {
              latest.queue[0].status=status;
              latest.localRevision++;
            }
          });
          return {status,operationId:head.operationId};
        }
        check(ack?.scope===scope && ack?.context===context && ack.operationId===head.operationId &&
          Number.isSafeInteger(ack.revision) && ack.revision>=0,'unmatched_receipt');
        await access(context,'readwrite',latest=>{
          if (latest.queue[0]?.operationId!==head.operationId) return;
          latest.queue.shift();
          remember(latest,head.operationId,head.hash);
          latest.lastAck={operationId:head.operationId,revision:ack.revision};
          latest.localRevision++;
        });
      }
      return {status:(await read(context)).queue.length?'pending':'synced'};
    }
    // Caller reviewed the authoritative snapshot and chose the resulting local state.
    // Following commands depend on the earlier local projection, even if a numeric revision happens to match.
    async function resolve(context,{localRevision,operationId,state,replacement}) {
      check(state!==undefined,'missing_projection');
      const hash=replacement?await fingerprint({action:replacement.action,payload:replacement.payload}):null;
      return access(context,'readwrite',record=>{
        const op=record.queue[0];
        check(!record.blocked && localRevision===record.localRevision && op?.operationId===operationId &&
          ['conflict','rejected'].includes(op.status),'review_current_conflict');
        for (const dependent of record.queue.slice(1)) dependent.status='conflict';
        if (replacement) {
          check(identifier(replacement.operationId) && identifier(replacement.action) &&
            replacement.payload && typeof replacement.payload==='object' && stable(replacement).length<=480_000 &&
            !record.recent.some(old=>old.operationId===replacement.operationId) &&
            !record.queue.some(a=>a.operationId===replacement.operationId),'invalid_replacement');
          record.queue[0]={scope,context,operationId:replacement.operationId,action:replacement.action,
            payload:copy(replacement.payload),hash,status:'pending'};
        } else record.queue.shift();
        remember(record,operationId,op.hash);
        record.state=copy(state);
        check(new TextEncoder().encode(stable(record)).length<=2_000_000,'offline_context_full');
        return ++record.localRevision;
      });
    }
    function revoke(context) {
      return access(context,'readwrite',record=>{
        // Keep only the IDs needed to explain rejected pending work. Remove the cached shared data.
        if (record.blocked) return;
        const blockedIds=record.queue.map(op=>op.operationId);
        Object.assign(record,blank(),{localRevision:record.localRevision+1,blocked:true,blockedIds});
        delete record.lastAck;
      });
    }
    function reauthorize(context,localRevision,verifiedState) {
      check(verifiedState!==undefined,'missing_verified_state');
      return access(context,'readwrite',record=>{
        check(record.blocked && record.localRevision===localRevision,'review_current_permission');
        record.blocked=false; record.state=copy(verifiedState);
        delete record.blockedIds;
        check(new TextEncoder().encode(stable(record)).length<=2_000_000,'offline_context_full');
        return ++record.localRevision;
      });
    }
    // One local random installation key, shared by tabs and account switches. Only its
    // challenge-bound digest leaves IndexedDB. Clearing site data creates a new installation.
    async function installationProbe(challenge) {
      check(typeof challenge==='string' && /^[a-f0-9]{64}$/.test(challenge),'invalid_challenge');
      const tx=transaction('readwrite'), done=complete(tx), identity=tx.objectStore('identity');
      try {
        const [active,prior]=await Promise.all([requestResult(identity.get('active')),requestResult(identity.get('probe-key'))]);
        check(active?.scope===scope && active.epoch===epoch,'identity_changed');
        const key=prior??crypto.randomUUID();
        if (!prior) identity.put(key,'probe-key');
        await done;
        return fingerprint(['installation',challenge,key]);
      } catch(error) {
        try { tx.abort(); } catch {}
        await done.catch(()=>{});
        throw error;
      }
    }
    async function pendingCount() {
      const tx=transaction('readonly'),done=complete(tx);
      const active=await requestResult(tx.objectStore('identity').get('active'));
      check(active?.scope===scope && active.epoch===epoch,'identity_changed');
      const cursor=tx.objectStore('context').openCursor(IDBKeyRange.bound([scope],[scope,[]]));
      const total=await new Promise((resolve,reject)=>{
        let count=0;
        cursor.onerror=()=>reject(cursor.error);
        cursor.onsuccess=()=>{
          const row=cursor.result;
          if (!row) return resolve(count);
          count+=row.value.queue.length;
          if (row.key[1]==='migration' && row.value.state?.attempted && !row.value.state?.ack) count++;
          row.continue();
        };
      });
      await done;
      return total;
    }
    async function eraseLocal({confirmScope,discardPending=false}) {
      check(confirmScope===scope && typeof discardPending==='boolean','confirm_owner_scope');
      const tx=transaction('readwrite'),done=complete(tx),identity=tx.objectStore('identity');
      try {
        const active=await requestResult(identity.get('active'));
        check(active?.scope===scope && active.epoch===epoch,'identity_changed');
        // A compound key beginning in another owner is outside this cursor.
        const range=IDBKeyRange.bound([scope],[scope,[]]);
        const cursor=tx.objectStore('context').openCursor(range);
        await new Promise((resolve,reject)=>{
          cursor.onerror=()=>reject(cursor.error);
          cursor.onsuccess=()=>{
            const row=cursor.result;
            if (!row) {resolve();return;}
            const pending=row.value.queue.length || (row.key[1]==='migration' && row.value.state?.attempted && !row.value.state?.ack);
            if (pending && !discardPending) {reject(Object.assign(new Error('pending_work'),{code:'pending_work'}));return;}
            row.delete(); row.continue();
          };
        });
        identity.put({scope:null,epoch:epoch+1},'active');
        await done;
      } catch(error) {
        try {tx.abort();} catch {}
        await done.catch(()=>{});
        throw error;
      }
    }
    return {scope,epoch,read,commit,flush,resolve,revoke,reauthorize,installationProbe,pendingCount,eraseLocal};
  }
  async function signOut() {
    const tx=transaction('readwrite'), done=complete(tx), identity=tx.objectStore('identity');
    const current=await requestResult(identity.get('active'));
    identity.put({scope:null,epoch:(current?.epoch??0)+1},'active');
    await done;
  }
  return {activate,signOut,close:()=>db.close()};
}

// A guest keeps the local source until the server identifies each durable target.
// Historical guest payments retain user-reported provenance. Imported personal preferences require review.
export function previewGuestMigration(guest,{listIds=[],draftIds=[],purchaseIds=[],preferenceIds=[],activateDraft=false}={}) {
  function select(collection,ids,kind) {
    check(Array.isArray(ids) && new Set(ids).size===ids.length,'invalid_selection');
    return ids.map(id=>{
      const row=collection.find(row=>row.id===id);
      check(row && identifier(row.id),'unknown_guest_record');
      if (kind==='purchase' || kind==='preference') return copy(row);
      check(Array.isArray(row.items),'invalid_guest_items');
      return {id:row.id,...(kind==='list' && {name:row.name}),items:copy(row.items)};
    });
  }
  const lists=select(guest.lists??[],listIds,'list'), drafts=select(guest.drafts??[],draftIds,'draft');
  const purchases=select(guest.purchases??[],purchaseIds,'purchase'), preferences=select(guest.preferences??[],preferenceIds,'preference');
  return {lists,drafts,purchases,preferences,activeDraftId:activateDraft && draftIds.includes(guest.activeDraftId)?guest.activeDraftId:null,
    retained:{purchases:(guest.purchases?.length??0)-purchases.length,preferences:(guest.preferences?.length??0)-preferences.length,
      otherLists:(guest.lists?.length??0)-lists.length,otherDrafts:(guest.drafts?.length??0)-drafts.length}};
}
