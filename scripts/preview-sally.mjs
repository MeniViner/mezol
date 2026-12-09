// Only the local Copy text and this repository's decoded sallyLists/{uid} record
// are accepted. A shared link is neither a list nor permission to fetch one.
import {createHash} from 'node:crypto';
import {activeSallyItems} from '../hosting/sally-items.js';
import {departments} from '../hosting/departments.js';
import {previewLegacyLists} from '../lib/legacy-lists.mjs';
import {parseShoppingText} from '../sdk/shopping-intent.mjs';

export function previewSally(input, selectors, format) {
  if (!['sally-copy','sally-record'].includes(format) || !Array.isArray(selectors) ||
      selectors.length>1 || (selectors.length && selectors[0]!=='sally')) throw Error('Expected --select sally.');
  const record = format==='sally-record';
  if (record && (!input || typeof input!=='object' || Array.isArray(input) ||
      !Object.keys(input).every(k=>['listId','items','departments'].includes(k)) ||
      typeof input.listId!=='string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(input.listId))) {
    throw Error('Expected a decoded legacy sallyLists record.');
  }
  const raw=record?input.items:input;
  if (typeof raw!=='string' || !raw.trim() || raw.length>20000 || /https?:\/\//i.test(raw) ||
      /[\0\u0001-\u0008\u000b\u000c\u000e-\u001f]/u.test(raw)) throw Error('Expected local Sally item text without links, up to 20,000 characters.');
  const original=raw.split(/\r?\n/);
  const codes=record?input.departments:undefined;
  if (codes!==undefined && (!Array.isArray(codes) || codes.length!==original.length || codes.length>500 ||
      !codes.every(code=>Number.isSafeInteger(code) && code>=0 && code<departments.length))) {
    throw Error('Review the department mapping for each original line.');
  }
  const active=original.flatMap((raw,i)=>activeSallyItems(raw)?[{raw:raw.trim(),category:departments[codes?.[i]]??''}]:[]);
  const result=previewLegacyLists({version:1,saved:{},today:{},imports:[{name:'רשימת סאלי',text:activeSallyItems(raw)}]},
    selectors.length?['import:0']:[]);
  result.available=[{selector:'sally',name:'רשימת סאלי',rows:active.length}];
  if (original.some(s=>/^~.*~$/u.test(s.trim()))) result.warnings.push('checked_text_rows_stay_in_source');
  if (!selectors.length) return result;
  for (const issue of result.problems) issue.selector='sally';
  if (!active.length) result.problems.push({selector:'sally',issue:'no_active_items'});
  const list=result.selected[0];
  // Never transfer the link UUID or mistake a replacement list for a retry.
  list.key='i-'+createHash('sha256').update(JSON.stringify([format,record?input.listId:null])).digest('hex');
  if (result.problems.length) return result;
  const duplicates=new Set();
  for (const [i,row] of list.items.entries()) {
    const {raw,category}=active[i];
    row.category=category;
    const {rows}=parseShoppingText(raw);
    if (rows.length===1) {
      const parsed=rows[0];
      row.intent=parsed.intent;
      // Keep the historical gram/ml conversion. A word quantity or a package
      // count is meaningful even when the old parser only saw one piece.
      if (row.unit==='piece' && parsed.intent.quantityExplicit && parsed.intent.status==='open' &&
          (parsed.unit==='package' || (row.name===raw && parsed.unit==='piece'))) {
        row.unit=parsed.unit; row.quantity=parsed.quantity; row.name=parsed.name;
      }
    } else {
      row.intent={raw,status:'requires_review',action:'add'};
    }
    if (row.intent.status!=='open' || row.intent.reference) result.warnings.push('review_ambiguous_items');
    const key=JSON.stringify([row.name.normalize('NFC'),row.unit,row.category]);
    if (duplicates.has(key)) result.warnings.push('duplicate_rows_retained');
    duplicates.add(key);
  }
  result.warnings=[...new Set(result.warnings)];
  return result;
}
