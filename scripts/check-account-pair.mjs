// Offline checker. The two phones run bind(uid).probe against the authorized host.
// No credentials, network calls, account mutations, or physical-device attestation here.
import {createHash, randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {testAccountDigests} from '../lib/firebase-purchase-auth.mjs';

const check = (ok, code) => { if (!ok) throw Error(code); };
const hash = value => createHash('sha256').update(value).digest('hex');
const hex = value => typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const keys = ['version','project','origin','challenge','account','owner','installation','observedAt'];

export function checkAccountPair(reports, env = process.env, now = Date.now()) {
  const project = env.MEZOL_FIREBASE_AUTH_PROJECT, origin = env.MEZOL_PUBLIC_ORIGIN;
  const challenge = env.MEZOL_PAIR_CHALLENGE;
  const cohort = testAccountDigests(env.MEZOL_FIREBASE_TEST_UID_SHA256);
  check(typeof project==='string' && project!=='me-zol' && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project),'invalid_project');
  let url;
  try { url = new URL(origin); } catch { throw Error('invalid_origin'); }
  const demo = project.startsWith('demo-');
  check(url.origin===origin && (demo ? url.protocol==='http:' && ['127.0.0.1','[::1]'].includes(url.hostname) :
    url.protocol==='https:'), 'invalid_origin');
  check(hex(challenge),'missing_challenge');
  const expected = new Set([...cohort].map(uid => hash(JSON.stringify(['account',challenge,uid]))));
  check(Array.isArray(reports) && reports.length===2,'expected_two_probes');
  for (const entry of reports) {
    check(entry?.version===1 && Object.keys(entry).length===keys.length && keys.every(k=>Object.hasOwn(entry,k)),
      'invalid_probe_shape');
    check(entry.project===project && entry.origin===origin && entry.challenge===challenge,'probe_target_changed');
    check(expected.delete(entry.account) && hex(entry.owner) && hex(entry.installation),'wrong_or_duplicate_identity');
    const observed = Date.parse(entry.observedAt);
    check(Number.isFinite(observed) && new Date(observed).toISOString()===entry.observedAt &&
      observed<=now && now-observed<=15*60_000,'stale_or_future_probe');
  }
  check(reports[0].owner!==reports[1].owner && reports[0].installation!==reports[1].installation,'same_scope_or_installation');
  return {status:'pair_preflight_passed',environment:demo?'emulator':'hosted',accounts:2,installations:2,
    physicalDevicesVerified:false,fieldJourneyVerified:false};
}

async function main() {
  const mode=process.argv[2];
  if (mode==='--challenge') return console.log(randomBytes(32).toString('hex'));
  check(mode==='--check' && process.argv.length===3,'usage: --challenge | --check < probes.json');
  let raw='';
  for await (const part of process.stdin) {
    raw+=part;
    check(raw.length<=4096,'probe_input_too_large');
  }
  let reports;
  try { reports=JSON.parse(raw); } catch { throw Error('invalid_probe_json'); }
  console.log(JSON.stringify(checkAccountPair(reports)));
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
}
