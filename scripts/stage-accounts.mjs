// Prepare a private config for an existing isolated stage. Never deploy or provision.
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync, realpathSync, mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

function check(value,explanation) { if (!value) throw Error(explanation); }
const predicate='function authenticatedAccount() { return request.auth != null; }';
const source=readFileSync(new URL('../firestore.rules',import.meta.url),'utf8');
export function cohortConfiguration({project,webApiKey,uids}) {
  check(typeof project==='string' && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)
    && project!=='me-zol' && !project.startsWith('demo-'),'Expected a separate non-production Firebase project');
  check(typeof webApiKey==='string' && /^[A-Za-z0-9_-]{20,128}$/.test(webApiKey),'Invalid Firebase web key');
  check(Array.isArray(uids) && uids.length===2 && new Set(uids).size===2 &&
    uids.every(uid=>typeof uid==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(uid)),'Expected exactly two test UIDs');
  check(source.split(predicate).length===2 && source.match(/request\.auth\s*!=\s*null/g)?.length===1,
    'Review the updated rules entry points before generating a staging policy');
  const rules=source.replace(predicate,
    'function authenticatedAccount() { return request.auth != null && request.auth.uid in '+JSON.stringify(uids)+'; }');
  const uidHashes=uids.map(uid=>createHash('sha256').update(uid).digest('hex'));
  return {account:{project,webApiKey,uidHashes},rules};
}

async function main() {
  process.umask(0o077);
  check(process.argv.length===3 && process.env.NODE_ENV!=='production','Usage: node scripts/stage-accounts.mjs STAGE_DIR < private-input.json');
  const root=realpathSync(process.argv[2]);
  const stat=lstatSync(root);
  check(stat.isDirectory() && !(stat.mode&0o077) && stat.uid===process.getuid(),'Expected a private stage directory');
  check(JSON.parse(readFileSync(join(root,'stage.json'),'utf8')).profile==='mezol-isolated-v1','Unknown stage');
  let input='';
  for await(const part of process.stdin) {
    input+=part;
    check(input.length<=2048,'Oversized account input');
  }
  let settings;
  try { settings=JSON.parse(input); } catch { throw Error('Invalid account settings JSON'); }
  const {account,rules}=cohortConfiguration(settings);
  const dir=join(root,'test-rules');
  mkdirSync(dir,{mode:0o700});
  const write=(path,text)=>writeFileSync(path,text,{flag:'wx',mode:0o600});
  write(join(dir,'firestore.rules'),rules);
  write(join(dir,'firebase.json'),JSON.stringify({firestore:{rules:'firestore.rules'}})+'\n');
  write(join(root,'test-accounts.json'),JSON.stringify(account)+'\n');
  console.log(JSON.stringify({prepared:true,deployed:false,accounts:2}));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
}
