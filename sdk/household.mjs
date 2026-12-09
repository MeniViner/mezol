import { personalAccountLifecycle } from './account-privacy.mjs';

// Authenticated Firestore REST boundary. Every call obtains a fresh token for the captured actor.
// The emulator option is accepted only for a demo project on loopback.
const makeError = (status,code) => Object.assign(new Error(code),{status,code});
function check(ok,code='invalid_request') { if (!ok) throw makeError(400,code); }
const identifier = key => {
  check(typeof key==='string' && /^[A-Za-z0-9_-]{1,80}$/.test(key));
  return key;
};
const uidSegment = value => {
  check(typeof value==='string' && /^[^/]{1,128}$/u.test(value) && !['.','..'].includes(value));
  return value;
};
function encode(value) {
  if (value===null) return {nullValue:null};
  if (typeof value==='boolean') return {booleanValue:value};
  if (typeof value==='string') return {stringValue:value};
  if (Number.isSafeInteger(value)) return {integerValue:String(value)};
  if (typeof value?.timestampValue==='string') return {timestampValue:value.timestampValue};
  if (value && typeof value==='object' && !Array.isArray(value)) return {mapValue:{fields:encodeFields(value)}};
  throw makeError(400,'invalid_document_field');
}
const encodeFields = doc => Object.fromEntries(Object.entries(doc).map(([k,v])=>[k,encode(v)]));
function decodeFields(doc) {
  return Object.fromEntries(Object.entries(doc.fields??{}).map(([k,v])=>{
    if ('nullValue' in v) return [k,null];
    if ('timestampValue' in v) return [k,{timestampValue:v.timestampValue}];
    if ('mapValue' in v) return [k,decodeFields(v.mapValue)];
    return [k,'integerValue' in v?Number(v.integerValue):v.booleanValue??v.stringValue];
  }));
}
function equalFields(a,b) {
  return Object.keys(a).length===Object.keys(b).length && Object.entries(a).every(([k,v])=>JSON.stringify(b[k])===JSON.stringify(v));
}

export function householdClient({project,getIdentity,emulatorHost,fetcher=fetch}) {
  check(typeof project==='string' && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project));
  if (emulatorHost) check(project.startsWith('demo-') && /^127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(emulatorHost));
  const origin=emulatorHost?'http://'+emulatorHost:'https://firestore.googleapis.com';
  const root='projects/'+project+'/databases/(default)/documents';
  const base=origin+'/v1/'+root;
  return function forActor(uid,homeId) {
    uidSegment(uid);
    const home=homeId === undefined ? null : 'sharedHouseholds/'+identifier(homeId);
    async function request(path,method='GET',body) {
      const identity=await getIdentity();
      if (!identity || identity.uid!==uid || typeof identity.idToken!=='string' || !identity.idToken) {
        throw makeError(401,'identity_changed');
      }
      const url=[':commit',':runQuery'].includes(path)?base+path:base+'/'+path.split('/').map(encodeURIComponent).join('/');
      const result=await fetcher(url,{method,headers:{authorization:'Bearer '+identity.idToken,'content-type':'application/json'},
        ...(body && {body:JSON.stringify(body)}),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10_000)});
      if (!result.ok) throw makeError(result.status,(await result.json().catch(()=>null))?.error?.status??'household_unavailable');
      return result.json();
    }
    async function page(parent,collection,{size=25,cursor,where}={}) {
      check(Number.isSafeInteger(size) && size>=1 && size<=100);
      const query={from:[{collectionId:collection}],limit:size+1,orderBy:[{field:{fieldPath:'__name__'},direction:'ASCENDING'}]};
      if (where) query.where={fieldFilter:{field:{fieldPath:where.key},op:'EQUAL',value:encode(where.value)}};
      if (cursor) query.startAt={values:[{referenceValue:[root,parent,collection,identifier(cursor)].filter(Boolean).join('/')}],before:false};
      const data=await request(parent+':runQuery','POST',{structuredQuery:query});
      const rows=data.filter(row=>row.document).map(({document})=>({id:document.name.split('/').at(-1),...decodeFields(document)}));
      return {rows:rows.slice(0,size),nextCursor:rows.length>size?rows[size-1].id:null};
    }
    const get=async path=>{const snapshot=await request(path);return {data:decodeFields(snapshot),version:snapshot.updateTime};};
    async function optional(path) {
      try { return await get(path); } catch(error) { if (error.status===404) return null; throw error; }
    }
    const write=(path,doc,precondition)=>({update:{name:root+'/'+path,fields:encodeFields(doc)},
      ...(precondition && {currentDocument:precondition})});
    const commit=writes=>request(':commit','POST',{writes});
    async function create(path,doc) {
      try { await commit([write(path,doc,{exists:false})]); }
      catch (error) {
        if (![400,403,409,412].includes(error.status)) throw error;
        const existing=await optional(path);
        if (!existing || !equalFields(doc,existing.data)) throw error;
      }
      return get(path);
    }
    if (home === null) {
      return personalAccountLifecycle({uid, project, getIdentity, root, fetcher, get, optional, page, write, commit, request});
    }
    const member=target=>home+'/members/'+uidSegment(target);
    const listPath=listId=>home+'/lists/'+identifier(listId);
    const sessionPath=(listId,sessionId)=>listPath(listId)+'/sessions/'+identifier(sessionId);
    async function grantAt() {
      const owner=(await get(home)).data.ownerUid;
      if (owner===uid) return null;
      return (await get(member(uid))).data.issuedAt;
    }
    async function invite(target,role,expiresAt) {
      check(['member','viewer','limited','guest'].includes(role) && Number.isFinite(Date.parse(expiresAt)));
      const path=member(target);
      const mutation=write(path,{role,state:'invited',expiresAt:{timestampValue:expiresAt}},{exists:false});
      mutation.updateTransforms=[{fieldPath:'issuedAt',setToServerValue:'REQUEST_TIME'}];
      try { await commit([mutation]); }
      catch (error) {
        const existing=(await optional(path))?.data;
        if (!existing || existing.role!==role || (existing.state!=='active' &&
          Date.parse(existing.expiresAt.timestampValue)!==Date.parse(expiresAt))) throw error;
      }
      return get(path);
    }
    async function accept(expectedGrantAt) {
      const path=member(uid), current=await get(path);
      check(expectedGrantAt?.timestampValue,'missing_invitation_version');
      if (current.data.issuedAt.timestampValue!==expectedGrantAt.timestampValue) throw makeError(409,'invitation_changed');
      if (current.data.state==='active') return current;
      await commit([write(path,{...current.data,state:'active',acceptedGrantAt:expectedGrantAt},{updateTime:current.version})]);
      return get(path);
    }
    const transferPath=home+'/succession/current';
    async function offerOwnership(target,{operationId,expiresAt}) {
      const grant=await get(member(target));
      check(grant.data.state==='active' && grant.data.role==='member','successor_must_be_active_member');
      return create(transferPath,{fromUid:uid,toUid:target,grantAt:grant.data.issuedAt,
        operationId:identifier(operationId),expiresAt:{timestampValue:expiresAt}});
    }
    async function acceptOwnership(operationId) {
      const current=await get(home);
      if (current.data.ownerUid===uid) return current;
      const offer=await get(transferPath);
      if (offer.data.operationId!==identifier(operationId) || offer.data.toUid!==uid)
        throw makeError(409,'ownership_offer_changed');
      await commit([write(home,{...current.data,ownerUid:uid},{updateTime:current.version}),
        {delete:root+'/'+transferPath,currentDocument:{updateTime:offer.version}}]);
      return get(home);
    }
    async function leave() {
      if ((await get(home)).data.ownerUid===uid) throw makeError(409,'last_owner_transfer_required');
      return request(member(uid),'DELETE');
    }
    async function putItem(listId,needId,{name,quantity,unit,removed=false,revision,operationId}) {
      const path=listPath(listId)+'/items/'+identifier(needId);
      check(Number.isSafeInteger(revision) && revision>=0);
      const next={name,quantity,unit,removed,actorUid:uid,revision:revision+1,operationId:identifier(operationId)};
      const opPath=listPath(listId)+'/itemOperations/'+operationId;
      const op={needId:identifier(needId),item:next};
      function replay(existing) {
        if (!existing) return false;
        if (existing.data.needId!==needId || !equalFields(existing.data.item,next)) throw makeError(409,'operation_id_reused');
        return true;
      }
      if (replay(await optional(opPath))) return {data:next,replayed:true};
      const current=await optional(path);
      if ((current?.data.revision??0)!==revision) throw makeError(409,'list_item_changed');
      try {
        await commit([write(opPath,op,{exists:false}),write(path,next,current?{updateTime:current.version}:{exists:false})]);
      } catch(error) {
        if (replay(await optional(opPath))) return {data:next,replayed:true};
        if (((await optional(path))?.data.revision??0)!==revision) throw makeError(409,'list_item_changed');
        throw error;
      }
      return {data:next,replayed:false};
    }
    async function setPreference(prefId,command) {
      const path=home+'/preferences/'+identifier(prefId), current=await optional(path);
      const next={...command,revision:command.revision+1,removed:command.removed??false};
      if (current && equalFields(current.data,next)) return current;
      if ((current?.data.revision??0)!==command.revision) throw makeError(409,'household_preference_changed');
      await commit([write(path,next,current?{updateTime:current.version}:{exists:false})]);
      return get(path);
    }
    function visit(listId,sessionId,visitId) {
      const path=sessionPath(listId,sessionId)+'/visits/'+identifier(visitId);
      const pickPath=id=>path+'/picks/'+identifier(id);
      async function mutate(command) {
        const {operationId,revision}=command;
        check(Number.isSafeInteger(revision) && revision>=0);
        const opPath=path+'/operations/'+identifier(operationId);
        const close=command.kind==='close';
        check(close || command.kind==='pick');
        const common={kind:command.kind,actorUid:uid,visitRevision:revision+1};
        const op=close?{...common,paidCents:command.paidCents}:
          {...common,needId:identifier(command.needId),quantity:command.quantity,needRevision:command.needRevision,
            excessConfirmed:command.excessConfirmed??false};
        const ack=()=>({operationId,revision:revision+1,actorUid:uid,homeId,listId,sessionId,visitId});
        function replay(stored) {
          if (!stored) return false;
          if (!equalFields(stored.data,op)) throw makeError(409,'operation_id_reused');
          return true;
        }
        if (replay(await optional(opPath))) return ack();
        const current=await get(path);
        if (current.data.state==='closed' || current.data.revision!==revision) throw makeError(409,'visit_changed');
        const next={...current.data,revision:revision+1,lastOperationId:operationId};
        const writes=[write(opPath,op,{exists:false})];
        if (close) Object.assign(next,{state:'closed',paidCents:command.paidCents});
        else {
          const [previous,need]=await Promise.all([optional(pickPath(op.needId)),optional(listPath(listId)+'/items/'+op.needId)]);
          if (!need || need.data.removed || need.data.revision!==op.needRevision) throw makeError(409,'need_changed');
          next.collectedLines+=Number(op.quantity>0)-Number((previous?.data.quantity??0)>0);
          writes.push(write(pickPath(op.needId),{operationId,actorUid:uid,needRevision:op.needRevision,quantity:op.quantity,
            excessConfirmed:op.excessConfirmed,name:need.data.name,unit:need.data.unit,requestedQuantity:need.data.quantity},previous?{updateTime:previous.version}:{exists:false}));
        }
        writes.push(write(path,next,{updateTime:current.version}));
        try { await commit(writes); }
        catch(error) {
          if (replay(await optional(opPath))) return ack();
          const latest=await get(path);
          if (latest.data.revision!==revision) throw makeError(409,'visit_changed');
          if (!close) {
            const item=await optional(listPath(listId)+'/items/'+op.needId);
            if (!item || item.data.removed || item.data.revision!==op.needRevision) throw makeError(409,'need_changed');
          }
          throw error;
        }
        return ack();
      }
      async function activity(afterRevision,size=25) {
        check(Number.isSafeInteger(afterRevision) && afterRevision>=0 && Number.isSafeInteger(size) && size>=1 && size<=100);
        const rows=await request(path+':runQuery','POST',{structuredQuery:{from:[{collectionId:'operations'}],
          where:{fieldFilter:{field:{fieldPath:'visitRevision'},op:'GREATER_THAN',value:encode(afterRevision)}},
          orderBy:[{field:{fieldPath:'visitRevision'},direction:'ASCENDING'}],limit:size+1}});
        const operations=rows.filter(row=>row.document).map(({document})=>({operationId:document.name.split('/').at(-1),
          recordedAt:document.createTime,...decodeFields(document)}));
        return {homeId,listId,sessionId,visitId,operations:operations.slice(0,size),hasMore:operations.length>size};
      }
      return {read:()=>get(path),activity,picks:options=>page(path,'picks',options),pick:needId=>optional(pickPath(needId)),mutate,
        create:async storeId=>create(path,{createdBy:uid,grantAt:await grantAt(),storeId,state:'open',paidCents:null,
          revision:0,lastOperationId:null,collectedLines:0}),
        assign:async target=>{
          const grant=await get(member(target));
          return commit([write(path+'/collectors/'+uidSegment(target),{grantAt:grant.data.issuedAt})]);
        }};
    }
    return {createHome:name=>create(home,{ownerUid:uid,name}), readHome:()=>get(home),invite,accept,leave,offerOwnership,acceptOwnership,
      ownershipOffer:()=>get(transferPath),cancelOwnershipOffer:()=>request(transferPath,'DELETE'),
      invitation:()=>get(member(uid)), setPreference, preferences:options=>page(home,'preferences',options),
      householdLists:options=>page(home,'lists',{...options,where:{key:'visibility',value:'household'}}),
      ownedLists:options=>page(home,'lists',options), scopedLists:async options=>page(member(uid),'lists',{
        ...options,where:{key:'grantAt',value:(await get(member(uid))).data.issuedAt}}),
      revoke:target=>request(member(target),'DELETE'),
      createList:(listId,name,visibility='household')=>create(listPath(listId),{name,visibility,createdBy:uid}),
      readList:listId=>get(listPath(listId)), items:(listId,options)=>page(listPath(listId),'items',options),
      sessions:(listId,options)=>page(listPath(listId),'sessions',options),
      visits:(listId,sessionId,options)=>page(sessionPath(listId,sessionId),'visits',options), putItem, item:(listId,needId)=>get(listPath(listId)+'/items/'+identifier(needId)),
      grantList:async(listId,target,mode)=>{
        const grant=await get(member(target));
        return commit([write(member(target)+'/lists/'+identifier(listId),{grantAt:grant.data.issuedAt,mode})]);
      },
      createSession:(listId,sessionId)=>create(sessionPath(listId,sessionId),{createdBy:uid}),visit};
  };
}
