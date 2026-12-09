import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { previewLegacyLists } from '../lib/legacy-lists.mjs';

async function main() {
  const {values: options, positionals} = parseArgs({allowPositionals:true, options:{
    format:{type:'string',default:'household'}, source:{type:'string'}, select:{type:'string',multiple:true,default:[]}, apply:{type:'boolean'}, undo:{type:'boolean'},
  }});
  if (positionals.length !== 1 || (options.apply && options.undo) || !['household','sally-copy','sally-record'].includes(options.format)) {
    throw Error('Usage: node scripts/migrate-legacy-lists.mjs FILE [--format household|sally-copy|sally-record] [--source LABEL --select saved|today|import:N|sally ...] [--apply | --undo]');
  }
  const file = await open(positionals[0],'r');
  let raw;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 4_000_000) throw Error('Expected a local snapshot of up to 4 MB.');
    raw = await file.readFile({encoding:'utf8'});
  } finally { await file.close(); }
  let input=raw;
  if (options.format!=='sally-copy') {
    try { input=JSON.parse(raw); } catch { throw Error('Invalid local snapshot JSON.'); }
  }
  const preview=options.format==='household' ? previewLegacyLists(input,options.select)
    : (await import('./preview-sally.mjs')).previewSally(input,options.select,options.format);
  if (!options.apply && !options.undo) {
    console.log(JSON.stringify({mode:'preview',...preview},null,2));
    if (preview.problems.length) process.exitCode = 2;
    return;
  }
  if (!options.source || !options.select.length) throw Error('Supply a stable --source and an explicit --select for writes.');
  if (options.apply && preview.problems.length) throw Error('Selected data cannot be represented. Review the dry-run problems before importing.');
  const origin = new URL(process.env.MEZOL_LISTS_ORIGIN || 'http://127.0.0.1:3000');
  if (origin.protocol !== 'http:' || !['127.0.0.1','[::1]'].includes(origin.hostname) || origin.username || origin.password ||
    origin.pathname !== '/' || origin.search || origin.hash) throw Error('Expected a numeric loopback HTTP origin.');
  const bearer = process.env.MEZOL_LISTS_BEARER;
  const cookie = process.env.MEZOL_LISTS_COOKIE;
  if (Boolean(bearer) === Boolean(cookie)) throw Error('Provide exactly one owner session through MEZOL_LISTS_BEARER or MEZOL_LISTS_COOKIE.');
  const credentials = bearer ? {authorization:'Bearer '+bearer} : {cookie};
  async function request(action, body) {
    const response = await fetch(new URL('/api/lists/v1/' + action,origin), {
      method:body ? 'POST' : 'GET', headers:{...credentials,'content-type':'application/json'},
      redirect:'error', ...(body ? {body:JSON.stringify(body)} : {}), signal:AbortSignal.timeout(10_000),
    });
    const result = await response.json();
    if (!response.ok) throw Error('Lists HTTP '+response.status+' · '+(result.message || action));
    return result.data;
  }
  const index = await request('index');
  const action = options.undo ? 'undo-legacy' : 'import-legacy';
  const payload = {source:options.source, selected:options.undo ? preview.selected.map(l => l.key) : preview.selected};
  const requestKey = createHash('sha256').update(JSON.stringify([action,index.revision,payload])).digest('hex');
  const result = await request(action,{...payload,revision:index.revision,operationId:'migration-'+requestKey});
  console.log(JSON.stringify({action, revision:result.revision, replayed:result.replayed,
    selected:options.select, listCount:result.lists.length, warnings:preview.warnings}));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
