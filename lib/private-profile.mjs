// This document lives with the owner's source library and shares its atomic revision.
import {count, digest, distinct, fields, id, requireValue} from './purchase-plan.mjs';

const toggles = ['learning', 'personalization', 'location', 'measurement'];
const noticeKinds = ['recurring', 'promotion', 'price-drop', 'household'];
const attributes = ['brand','package','quantity','diet','kosher','variant','allergen','other'];
const oneOf = (value, allowed) => {
  requireValue(allowed.includes(value), 'Unsupported preference value');
  return value;
};
function text(value, max) {
  requireValue(typeof value === 'string' && value.trim().length && value.length <= max, 'Invalid preference text');
  return value.trim();
}
function upsert(rows, key, entry, limit = 200) {
  const index = rows.findIndex(row => row[key] === entry[key]);
  requireValue(index >= 0 || rows.length < limit, 'Profile limit reached', 422);
  if (index >= 0) rows[index] = entry;
  else rows.push(entry);
}
export const ownerScope = user => digest(['private-owner-v1', user.id, user.created ?? null]);
export const freshProfile = () => ({
  consents:{learning:false, personalization:false, location:false, measurement:false}, consentRevision:0, learnAfter:null,
  preferences:[], stores:[], memberships:[], feedback:[], mutedNotices:[], departmentObservations:[], approvedOrders:[], measurements:[], notifications:{kinds:[], minDropCents:0},
});

export const privateCommands = {
  consents:['settings'], preference:['preference'], 'remove-preference':['preferenceId'],
  stores:['stores'], loyalty:['retailerId','clubId','membershipState'], 'reset-learning':[],
  notifications:['settings'], 'dismiss-notice':['candidateId'],
  'record-order':['sessionId','storeId','sequence','consentRevision'], 'department-order':['storeId','departments','consentRevision','source'],
  'measure-journey':['journey','durationMs','clarifications','completed','consentRevision'], feedback:['suggestionId','consentRevision','response','rememberAsFavorite'],
  'apply-recurring':['listId','listRevision','consentRevision','selected'],
  'import-guest':['sourceId','sourceRevision','migrationId','lists','drafts','activeDraftId','purchases','preferences'],
  'restore-guest-purchase':['purchaseId','draftId'], 'adopt-guest-preference':['guestPreferenceId','replacePreferenceId'],
};

function explicitPreference(input) {
  fields(input, ['id','targetKind','targetId','attribute','value','kind']);
  return {id:id(input.id),targetKind:oneOf(input.targetKind,['family','sku','intent']),
    targetId:id(input.targetId),attribute:oneOf(input.attribute,attributes),value:text(input.value,120),
    kind:oneOf(input.kind,['required','preferred','flexible']),origin:'explicit'};
}

function reviewStores(rows) {
  requireValue(Array.isArray(rows) && rows.length <= 100, 'Too many store settings');
  const stores=rows.map(row => {
    fields(row,['storeId','role','contextRef']);
    return {storeId:id(row.storeId),role:oneOf(row.role,['primary','additional','excluded']),
      contextRef:row.contextRef == null ? null : id(row.contextRef)};
  });
  distinct(stores.map(row => JSON.stringify([row.storeId,row.contextRef])));
  return stores;
}

function selectedNotifications(settings) {
  fields(settings,['kinds','minDropCents']);
  requireValue(Array.isArray(settings.kinds) && settings.kinds.length <= noticeKinds.length,'Invalid notification types');
  distinct(settings.kinds);
  return {kinds:settings.kinds.map(kind=>oneOf(kind,noticeKinds)), minDropCents:count(settings.minDropCents,0,1_000_000_000)};
}

// Suggestions are calculated from closed visits belonging to this owner. No client may submit observations.
// Only confirmed SKU identity/unit equality can combine receipts; each session counts at most once.
export function recurringSuggestions(profile, ledger, list) {
  if (!profile.consents.learning || !profile.consents.personalization) return [];
  const observations = new Map();
  for (const [key,session] of Object.entries(ledger ?? {})) {
    if (!key.startsWith('trip:') || !session?.sessionId || key !== 'trip:'+session.sessionId || !Array.isArray(session.receipts)) continue;
    const byProduct = new Map();
    for (const receipt of session.receipts) {
      if (!(Date.parse(receipt.closedAt) > profile.learnAfter)) continue;
      for (const row of receipt.items) {
        if (!row.productId || !['g','package'].includes(row.unit) || !Number.isSafeInteger(row.quantity) || row.quantity <= 0) continue;
        const identity = digest([row.productId,row.unit]);
        let sample = byProduct.get(identity);
        if (!sample) byProduct.set(identity,sample={name:row.name,unit:row.unit,productId:row.productId,quantity:0});
        sample.quantity += row.quantity;
      }
    }
    for (const [identity,sample] of byProduct) {
      let hit=observations.get(identity);
      if (!hit) {
        hit={...sample,suggestionId:'repeat-'+identity,sourceSessions:[],quantities:new Set()};
        observations.set(identity,hit);
      }
      hit.sourceSessions.push(session.sessionId);
      hit.quantities.add(sample.quantity);
    }
  }
  // Two incompatible units for the same SKU cannot be combined or selected twice.
  const units = new Map();
  for (const hit of observations.values()) {
    const previous = units.get(hit.productId);
    units.set(hit.productId, previous === undefined || previous === hit.unit ? hit.unit : null);
  }
  const results=[];
  for (const {suggestionId,sourceSessions,quantities,name,productId,unit} of observations.values()) {
    if (sourceSessions.length < 2 || units.get(productId) !== unit) continue;
    const feedback = profile.feedback.find(row => row.suggestionId === suggestionId);
    // Revisit a deferred choice only after another purchase of this SKU.
    // Historical deferrals without a count remain suppressed until reset.
    const resumed = feedback?.response === 'defer' && Number.isSafeInteger(feedback.observedPurchases)
      && sourceSessions.length > feedback.observedPurchases;
    const response = resumed ? null : feedback?.response ?? null;
    if (response === 'reject' || response === 'defer') continue;
    results.push({suggestionId,sourceSessions:sourceSessions.sort(),observedPurchases:sourceSessions.length,
      name,productId,unit,quantity:quantities.size === 1 ? [...quantities][0] : null,response,
      alreadyPresent:list ? list.items.some(row=>row.productId === productId) : null});
  }
  return results.sort((a,b)=>b.observedPurchases-a.observedPurchases || a.suggestionId.localeCompare(b.suggestionId));
}

export function suggestedOrders(profile) {
  if (!profile.consents.learning || !profile.consents.personalization) return [];
  const groups=new Map();
  for (const sample of profile.departmentObservations) {
    const key=JSON.stringify([sample.storeId,sample.departments]);
    const prior=groups.get(key);
    if (prior) prior.sampleCount++;
    else groups.set(key,{storeId:sample.storeId,departments:sample.departments,sampleCount:1,source:'reported_pick_order'});
  }
  return [...groups.values()].filter(row=>row.sampleCount>=2)
    .sort((a,b)=>b.sampleCount-a.sampleCount || a.storeId.localeCompare(b.storeId));
}

function recordOrder(profile,library,input,ledger) {
  const sessionId=id(input.sessionId), storeId=id(input.storeId);
  const receipt=ledger?.['trip:'+sessionId]?.receipts.find(r=>r.storeId===storeId);
  requireValue(receipt && Date.parse(receipt.closedAt)>profile.learnAfter,'No eligible closed visit',409);
  const draft=library.drafts.find(row=>row.id===sessionId);
  requireValue(draft && Array.isArray(input.sequence) && input.sequence.length>=2 &&
    input.sequence.length<=50,'An observed collection sequence and the source draft are required');
  distinct(input.sequence);
  const departments=[];
  for (const rawId of input.sequence) {
    const needId=id(rawId), item=draft.items.find(row=>row.id===needId);
    const picked=receipt.items.find(row=>row.id===needId);
    requireValue(picked && item && item.category && picked.productId===item.productId,'Unverified department in visit',409);
    if (!departments.includes(item.category)) departments.push(item.category);
  }
  requireValue(departments.length>=2,'A department sequence needs at least two departments');
  requireValue(!profile.departmentObservations.some(row=>row.sessionId===sessionId && row.storeId===storeId),
    'This visit already has a reported order',409);
  profile.departmentObservations=[...profile.departmentObservations.slice(-63),{sessionId,storeId,departments}];
}

function importGuest(library, body, normalizeItems) {
  const sourceId=id(body.sourceId), migrationId=id(body.migrationId);
  const purchases=body.purchases??[], preferences=body.preferences??[];
  const selections=[body.lists,body.drafts,purchases,preferences];
  requireValue(selections.every(Array.isArray),'Invalid guest selections');
  const numSelected=selections.reduce((n,rows)=>n+rows.length,0);
  requireValue(numSelected>0 && numSelected<=50,'Select 1–50 guest records');
  if (body.sourceRevision!==undefined) count(body.sourceRevision);
  const canonicalRows = rows => normalizeItems(rows).map(row => ({...row,productId:null}));
  const mapping = {lists:[],drafts:[],purchases:[],preferences:[]};
  const history = library.guestImports ??= [];
  const fingerprint = digest([sourceId,body.sourceRevision??null,body.lists,body.drafts,body.activeDraftId??null,purchases,preferences]);
  const prior = history.find(entry=>entry.migrationId===migrationId);
  if (prior) {
    requireValue(prior.fingerprint===fingerprint,'Migration source changed',409);
    return false;
  }
  requireValue(history.length < 200,'Guest import limit reached',422);
  for (const kind of ['lists','drafts']) {
    distinct(body[kind].map(row=>id(row.id)));
    for (const row of body[kind]) {
      fields(row, kind==='lists' ? ['id','name','items'] : ['id','items']);
      const targetId='guest-'+digest([sourceId,kind,row.id]);
      requireValue(!history.some(entry=>entry.mapping[kind].some(ref=>ref.targetId===targetId)) &&
        !library[kind].some(entry=>entry.id===targetId),'This source was already imported',409);
      const items=canonicalRows(row.items);
      const entry={id:targetId,revision:library.revision+1,items};
      if (kind==='lists') Object.assign(entry,{name:text(row.name,150),archived:false});
      else entry.sources=[];
      library[kind].push(entry);
      mapping[kind].push({sourceId:row.id,targetId});
    }
  }
  if (body.activeDraftId != null) {
    const active = mapping.drafts.find(row=>row.sourceId===body.activeDraftId);
    requireValue(active,'Active draft must be among selected drafts');
    library.activeDraftId=active.targetId;
  }
  const archive=library.guestArchive??={purchases:[],preferences:[]};
  function archiveRecord(kind,row,data) {
    const sourceKey=id(row.id), targetId='guest-'+digest([sourceId,kind,sourceKey]);
    requireValue(!archive[kind].some(entry=>entry.id===targetId),'Guest record was already imported',409);
    archive[kind].push({...data,id:targetId});
    mapping[kind].push({sourceId:sourceKey,targetId});
  }
  for (const purchase of purchases) {
    fields(purchase,['id','receipts']);
    requireValue(Array.isArray(purchase.receipts) && purchase.receipts.length>0 && purchase.receipts.length<=20,'Invalid guest receipts');
    const receipts=purchase.receipts.map(receipt=>{
      fields(receipt,['visitId','storeId','closedAt','items','paidCents']);
      requireValue(typeof receipt.closedAt==='string' && Number.isFinite(Date.parse(receipt.closedAt)),'Invalid reported date');
      const items=canonicalRows(receipt.items);
      const paidCents=receipt.paidCents===null ? null : count(receipt.paidCents,0,1_000_000_000);
      requireValue(items.length>0 || !paidCents,'An empty visit cannot have a positive payment');
      return {visitId:id(receipt.visitId),storeId:id(receipt.storeId),closedAt:new Date(receipt.closedAt).toISOString(),items,paidCents};
    });
    distinct(receipts.map(receipt=>receipt.visitId));
    archiveRecord('purchases',purchase,{source:'guest_reported',receipts});
  }
  for (const input of preferences) {
    const preference=explicitPreference(input);
    archiveRecord('preferences',input,{preference,state:'awaiting_review'});
  }
  history.push({migrationId,fingerprint,mapping,revision:library.revision+1});
}

export function applyPrivate(library, action, input, context, normalizeItems) {
  if (action==='import-guest') return importGuest(library,input,normalizeItems);
  const profile=library.profile ??= freshProfile();
  if (action==='restore-guest-purchase') {
    const purchase=library.guestArchive?.purchases.find(p=>p.id===id(input.purchaseId));
    requireValue(purchase,'Unknown guest purchase',404);
    const draftId=id(input.draftId);
    requireValue(!library.drafts.some(draft=>draft.id===draftId),'Draft already exists',409);
    const items=purchase.receipts.flatMap(receipt=>receipt.items.map(row=>({...row,
      id:'restore-'+digest([draftId,receipt.visitId,row.id]),productId:null})));
    library.drafts.push({id:draftId,items:normalizeItems(items),sources:[],restoredGuestPurchaseId:purchase.id,revision:library.revision+1});
    library.activeDraftId=draftId;
  } else if (action==='adopt-guest-preference') {
    const entry=library.guestArchive?.preferences.find(p=>p.id===id(input.guestPreferenceId));
    requireValue(entry?.state==='awaiting_review','Guest preference already handled or unavailable',409);
    const pref=entry.preference;
    const matching=profile.preferences.filter(row=>row.targetKind===pref.targetKind && row.targetId===pref.targetId && row.attribute===pref.attribute);
    const replacing=input.replacePreferenceId==null ? null : id(input.replacePreferenceId);
    requireValue(replacing ? matching.length===1 && matching[0].id===replacing : matching.length===0,
      'Review the existing preference before adopting a transferred choice',409);
    upsert(profile.preferences,'id',{...pref,id:replacing??entry.id,origin:'explicit'});
    entry.state='adopted';
  } else if (action==='consents') {
    fields(input.settings,toggles);
    requireValue(Object.keys(input.settings).length && Object.values(input.settings).every(v=>typeof v==='boolean'),
      'Supply explicit consent settings');
    const learning=input.settings.learning;
    if (learning!==undefined && learning!==profile.consents.learning) {
      profile.learnAfter=learning ? context.now : null;
      profile.feedback=[];
      profile.departmentObservations=[];
    }
    if (input.settings.measurement===false) {
      profile.measurements=[];
      delete profile.measurementWeeks;
    }
    Object.assign(profile.consents,input.settings);
    profile.consentRevision++;
  } else if (action==='reset-learning') {
    profile.learnAfter=profile.consents.learning ? context.now : null;
    profile.feedback=[];
    profile.departmentObservations=[];
    profile.consentRevision++;
  } else if (action==='preference') {
    upsert(profile.preferences,'id',explicitPreference(input.preference));
  } else if (action==='remove-preference') {
    const preferenceId=id(input.preferenceId);
    requireValue(profile.preferences.some(p=>p.id===preferenceId),'Unknown preference',404);
    profile.preferences=profile.preferences.filter(p=>p.id!==preferenceId);
  } else if (action==='stores') {
    profile.stores=reviewStores(input.stores);
  } else if (action==='loyalty') {
    const clubId=id(input.clubId), retailerId=id(input.retailerId);
    requireValue(clubId.length<=40 && retailerId.length<=64,'Invalid membership reference');
    upsert(profile.memberships,'id',{id:digest([retailerId,clubId]),retailerId,clubId,
      membershipState:oneOf(input.membershipState,['declared','notDeclared','unknown'])},100);
  } else if (action==='notifications') {
    profile.notifications=selectedNotifications(input.settings);
    profile.consentRevision++;
  } else if (action==='dismiss-notice') {
    requireValue(typeof input.candidateId==='string' && /^[0-9a-f]{64}$/.test(input.candidateId),'Invalid notification identifier');
    profile.mutedNotices=[...profile.mutedNotices.filter(key=>key!==input.candidateId).slice(-255),input.candidateId];
  } else if (action==='measure-journey') {
    requireValue(profile.consents.measurement && count(input.consentRevision)===profile.consentRevision,'Measurement consent changed',409);
    const journey=oneOf(input.journey,['first-list','recurring-list','compare','shopping','clarification']);
    const durationMs=count(input.durationMs,0,86_400_000), clarifications=count(input.clarifications,0,1000);
    requireValue(typeof input.completed==='boolean','Missing journey outcome');
    let bucket=profile.measurements.find(row=>row.journey===journey);
    if (!bucket) {
      bucket={journey,samples:0,totalDurationMs:0,totalClarifications:0,completed:0};
      profile.measurements.push(bucket);
    }
    requireValue(bucket.samples<1_000_000,'Measurement sample limit reached',422);
    bucket.samples++; bucket.totalDurationMs+=durationMs; bucket.totalClarifications+=clarifications;
    bucket.completed+=Number(input.completed);
    // Server UTC weeks only. Keep 13 calendar weeks and five journey kinds.
    // A replay returns the original private mutation receipt before reaching here.
    const week = 604800000, monday = 4 * 86400000;
    const start = Math.floor((context.now-monday)/week)*week + monday;
    profile.measurementWeeks = (profile.measurementWeeks ?? []).filter(row =>
      row.weekStartMs >= start-12*week && row.weekStartMs <= start);
    let period = profile.measurementWeeks.find(row=>row.journey===journey && row.weekStartMs===start);
    if (!period) {
      period = {weekStartMs:start,journey,samples:0,completed:0,totalDurationMs:0,totalClarifications:0,completedWithinMinute:0};
      profile.measurementWeeks.push(period);
    }
    period.samples++;
    period.completed+=Number(input.completed);
    period.totalDurationMs+=durationMs;
    period.totalClarifications+=clarifications;
    if (input.completed && durationMs<=60000) period.completedWithinMinute++;
  } else if (action==='department-order' && (input.departments===null || input.source!==undefined)) {
    requireValue(input.source===undefined || input.source==='manual','Unknown department order source');
    requireValue(count(input.consentRevision)===profile.consentRevision,'Review the current consent revision',409);
    const storeId=id(input.storeId);
    if (input.departments===null) profile.approvedOrders=profile.approvedOrders.filter(row=>row.storeId!==storeId);
    else {
      requireValue(Array.isArray(input.departments) && input.departments.length>0 && input.departments.length<=100,
        'Choose between one and 100 departments');
      const departments=input.departments.map(value=>text(value,100).normalize('NFC'));
      distinct(departments);
      upsert(profile.approvedOrders,'storeId',{storeId,departments,source:'manual'});
    }
  } else {
    requireValue(profile.consents.learning && profile.consents.personalization &&
      count(input.consentRevision)===profile.consentRevision, 'Review current consent before applying a suggestion',409);
    if (action==='record-order') return recordOrder(profile,library,input,context.ledger);
    if (action==='department-order') {
      const storeId=id(input.storeId);
      const match=suggestedOrders(profile).find(row=>row.storeId===storeId && digest(row.departments)===digest(input.departments));
      requireValue(match,'Review a supported department order',409);
      upsert(profile.approvedOrders,'storeId',{storeId,departments:match.departments,source:'acceptedSuggestion'});
      return;
    }
    const list=action==='apply-recurring' ? library.lists.find(row=>row.id===id(input.listId)) : null;
    if (action==='apply-recurring') {
      requireValue(list && !list.archived && list.revision===count(input.listRevision), 'Review the current list',409);
    }
    const candidates=recurringSuggestions(profile,context.ledger,list);
    function candidate(suggestionId) {
      const found=candidates.find(c=>c.suggestionId===id(suggestionId));
      requireValue(found, 'Suggestion is unavailable',409);
      return found;
    }
    if (action==='feedback') {
      const hit=candidate(input.suggestionId);
      const response=oneOf(input.response,['accept','reject','defer']);
      if (input.rememberAsFavorite!==undefined) {
        requireValue(response==='accept' && input.rememberAsFavorite===true,'Select an explicit favorite');
        const preferenceId='favorite-'+hit.productId;
        requireValue(!profile.preferences.some(row=>row.id===preferenceId && row.origin==='explicit'),
          'Review the existing manual preference',409);
        upsert(profile.preferences,'id',{id:preferenceId,targetKind:'sku',targetId:hit.productId,attribute:'variant',
          value:hit.productId,kind:'preferred',origin:'acceptedSuggestion'});
      }
      upsert(profile.feedback,'suggestionId',{suggestionId:input.suggestionId,response,
        ...(response==='defer' && {observedPurchases:hit.observedPurchases})});
    } else {
      requireValue(Array.isArray(input.selected) && input.selected.length>0 && input.selected.length<=50,'Select 1–50 suggestions');
      distinct(input.selected.map(row=>row.suggestionId));
      const additions=input.selected.map(inputRow=>{
        fields(inputRow,['suggestionId','quantity']);
        const hit=candidate(inputRow.suggestionId);
        requireValue(!hit.alreadyPresent,'This product is already on the list',409);
        return {id:'repeat-'+digest([input.operationId,hit.suggestionId]),productId:hit.productId,name:hit.name,
          unit:hit.unit,quantity:count(inputRow.quantity,1,999999)};
      });
      list.items=normalizeItems([...list.items,...additions]);
      list.revision=library.revision+1;
    }
  }
}
