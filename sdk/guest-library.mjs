import {previewGuestMigration} from './offline-shopping.mjs';

const fail = code => Object.assign(new Error(code),{code});
const valid = id => typeof id==='string' && /^[A-Za-z0-9][A-Za-z0-9_.:|-]{0,100}$/.test(id);
const empty = () => ({lists:[],drafts:[],purchases:[],preferences:[],activeDraftId:null});
const undoTarget = state => ({lists:state.lists,drafts:state.drafts,activeDraftId:state.activeDraftId});

// Create sourceId once on the device and retain it independently of subsequent account sign-ins.
export async function guestLibrary(offline,sourceId) {
  if (!valid(sourceId)) throw fail('invalid_source');
  const device=await offline.activate('guest:'+sourceId);
  async function read() {
    const snapshot=await device.read('library');
    return {localRevision:snapshot.localRevision,library:snapshot.state??empty()};
  }
  async function save(kind,row,{localRevision,operationId,activate=false}) {
    if (!['list','draft'].includes(kind) || !valid(row?.id) || !Array.isArray(row.items) || row.items.length>1000 ||
      (kind==='list' && (typeof row.name!=='string' || !row.name.trim() || row.name.length>150))) throw fail('invalid_guest_record');
    const ids=row.items.map(r=>r?.id);
    if (ids.some(id=>!valid(id)) || new Set(ids).size!==ids.length) throw fail('invalid_guest_items');
    const {library}=await read();
    const key=kind==='list'?'lists':'drafts';
    const rows=[...library[key]];
    const existing=rows.findIndex(entry=>entry.id===row.id);
    if (existing>=0) rows[existing]=structuredClone(row);
    else rows.push(structuredClone(row));
    const state={...library,[key]:rows,undo:undoTarget(library)};
    if (kind==='draft' && activate) state.activeDraftId=row.id;
    return device.commit('library',{localRevision,operationId,action:'save-'+kind,payload:{row,activate},state,localOnly:true});
  }
  // Move between local lists in one transaction. Existing drafts keep their
  // snapshots. Neither a duplicate item ID nor a stale tab can overwrite a row.
  async function moveItem({sourceListId,targetListId,itemId,localRevision,operationId}) {
    if (sourceListId===targetListId || ![sourceListId,targetListId,itemId].every(valid)) throw fail('invalid_transfer');
    const {library}=await read();
    const from=library.lists.find(row=>row.id===sourceListId);
    const to=library.lists.find(row=>row.id===targetListId);
    const item=from?.items.find(row=>row.id===itemId);
    if (!to || !item || to.items.length>=1000 || to.items.some(row=>row.id===itemId)) throw fail('review_transfer');
    const state={...library,undo:undoTarget(library),lists:library.lists.map(row=>
      row===from ? {...row,items:row.items.filter(entry=>entry.id!==itemId)} :
      row===to ? {...row,items:[...row.items,item]} : row)};
    return device.commit('library',{localRevision,operationId,action:'move-item',
      payload:{sourceListId,targetListId,itemId},state,localOnly:true});
  }
  async function undo({localRevision,operationId}) {
    const {library}=await read();
    if (!library.undo) throw fail('nothing_to_undo');
    return device.commit('library',{localRevision,operationId,action:'undo',payload:{localRevision},state:{...library,...library.undo,undo:null},localOnly:true});
  }
  async function savePrivateRecord(kind,row,{localRevision,operationId}) {
    if (!['purchases','preferences'].includes(kind) || !valid(row?.id)) throw fail('invalid_guest_record');
    const {library}=await read();
    const rows=library[kind]??[];
    const prior=rows.find(entry=>entry.id===row.id);
    if (kind==='purchases' && prior && JSON.stringify(prior)!==JSON.stringify(row)) throw fail('reported_purchase_immutable');
    const next=prior ? rows.map(entry=>entry.id===row.id?structuredClone(row):entry) : [...rows,structuredClone(row)];
    return device.commit('library',{localRevision,operationId,action:'save-'+kind,payload:{row},state:{...library,[kind]:next},localOnly:true});
  }
  async function review(targetProfile,selection) {
    if (!/^[0-9a-f]{64}$/.test(targetProfile?.scope) || !Number.isSafeInteger(targetProfile.revision)) throw fail('invalid_target');
    const {library,localRevision}=await read();
    const {retained,...selected}=previewGuestMigration(library,selection);
    const previous=await device.read('migration');
    const old=previous.state;
    const sameSource=old && old.preview.sourceRevision===localRevision && old.preview.targetScope===targetProfile.scope;
    if (sameSource && JSON.stringify(old.preview.selection)===JSON.stringify(selection) &&
      (old.attempted || old.preview.request.revision===targetProfile.revision)) return old.preview;
    if (old?.attempted && !old.ack) throw fail('finish_pending_migration');
    const migrationId=crypto.randomUUID();
    const preview={selection:structuredClone(selection),retained,sourceRevision:localRevision,sourceId,targetScope:targetProfile.scope,
      request:{...selected,scope:targetProfile.scope,sourceId,sourceRevision:localRevision,revision:targetProfile.revision,
        migrationId,operationId:migrationId}};
    await device.commit('migration',{localRevision:previous.localRevision,operationId:migrationId+'-review',
      action:'review',payload:preview,state:{preview,attempted:false,ack:null},localOnly:true});
    return preview;
  }
  async function pending() { return (await device.read('migration')).state; }
  // The reviewed request and attempt survive a tab closure between server commit and receipt processing.
  async function confirm(preview,send) {
    let saved=await device.read('migration');
    if (JSON.stringify(saved.state?.preview)!==JSON.stringify(preview)) throw fail('guest_review_changed');
    if (saved.state.ack) return saved.state.ack;
    if (!saved.state.attempted) {
      if ((await read()).localRevision!==preview.sourceRevision) throw fail('guest_review_changed');
      await device.commit('migration',{localRevision:saved.localRevision,operationId:preview.request.operationId+'-attempt',
        action:'attempt',payload:{migrationId:preview.request.migrationId},
        state:{...saved.state,attempted:true},localOnly:true});
    }
    let ack;
    try { ack=await send(preview.request); }
    catch(error) {
      // A definitive server conflict permits another review. Network failures keep the exact attempt for replay.
      if (error.status===400 || error.status===409) {
        saved=await device.read('migration');
        if (saved.state?.preview.request.migrationId===preview.request.migrationId && !saved.state.ack) {
          await device.commit('migration',{localRevision:saved.localRevision,operationId:crypto.randomUUID(),
            action:'review-conflict',payload:{migrationId:preview.request.migrationId},state:null,localOnly:true});
        }
      }
      throw error;
    }
    if (ack?.scope!==preview.targetScope || ack.operationId!==preview.request.operationId ||
      !ack.mapping || ack.appliedRevision!==preview.request.revision+1) throw fail('unmatched_migration_receipt');
    // Never mark a partial or cross-source mapping as a durable transfer.
    for (const kind of ['lists','drafts','purchases','preferences']) {
      const rows=preview.request[kind], mapping=ack.mapping[kind];
      if (!Array.isArray(mapping) || mapping.length!==rows.length) throw fail('unmatched_migration_receipt');
      for (const [i,row] of rows.entries()) {
        const bytes=new TextEncoder().encode(JSON.stringify([sourceId,kind,row.id]));
        const hash=await crypto.subtle.digest('SHA-256',bytes);
        const expected='guest-'+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
        if (mapping[i]?.sourceId!==row.id || mapping[i]?.targetId!==expected) throw fail('unmatched_migration_receipt');
      }
    }
    saved=await device.read('migration');
    if (saved.state?.preview.request.migrationId!==preview.request.migrationId) throw fail('guest_review_changed');
    await device.commit('migration',{localRevision:saved.localRevision,operationId:preview.request.operationId+'-ack',
      action:'ack',payload:ack,state:{...saved.state,ack},localOnly:true});
    return ack;
  }
  return {read,save,savePrivateRecord,moveItem,undo,review,pending,confirm};
}
