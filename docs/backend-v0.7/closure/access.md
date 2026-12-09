# Account and physical-device acceptance

## What passed locally

Two independent Chromium contexts used Firebase Auth and Firestore emulators against the actual Node API. They verified two installation probes, competing edits, conflict review, durable undo, reconnection after revoked and reissued membership, and a locked payment. A separate test installed the generated restricted policy on the loopback emulator, admitted both approved users, denied a third user even on their own closure marker and restored the ordinary demo rules. The closure test transferred ownership and resumed interrupted erasure. No hosted identity or physical-device result follows from these tests.

## Prepare the isolated environment

The release owner must designate a **separate, disposable Firebase project** with Auth and Firestore, two dedicated accounts, a cleanup owner and an approved no-cost budget. Do not use the customer project. Keep sign-up restricted, disable unused providers and verify there are no other identities with administrative access to the data. The project owner must approve rules changes. Use a new directory created by [stage.mjs](../../../scripts/stage.mjs) and set `STAGE` to its absolute path. A private input JSON outside source control contains `project`, `webApiKey` and `uids` with the two Firebase UID strings. Use an owner-only file and never paste credentials into a command or a report.

```sh
umask 077
node scripts/stage-accounts.mjs "$STAGE" < "$PRIVATE_INPUT"
node scripts/stage.mjs check "$STAGE"
export MEZOL_FIREBASE_AUTH_PROJECT="$(node -p 'require(process.argv[1]).project' "$STAGE/test-accounts.json")"
export MEZOL_FIREBASE_TEST_UID_SHA256="$(node -p 'require(process.argv[1]).uidHashes.join(",")' "$STAGE/test-accounts.json")"
export MEZOL_PUBLIC_ORIGIN="$(node scripts/stage.mjs check "$STAGE" | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).origin')"
export MEZOL_PAIR_CHALLENGE="$(node scripts/check-account-pair.mjs --challenge)"
```

The generator only writes private configuration. The server checks signed Firebase tokens and live account state, then scopes storage to UID and account creation time. Firestore uses the same two UIDs independently. Its generated rules contain private identifiers. Review the project ID, keep the previous policy privately for rollback and verify there is no customer data. **Only on the approved isolated project**, the owner can run the following command.

```sh
firebase deploy --only firestore:rules --project "$MEZOL_FIREBASE_AUTH_PROJECT" --config "$STAGE/test-rules/firebase.json"
```

Serve the isolated stage and install a separate, short-lived client certificate on each phone. Never transfer the server key. Use the matching SDK and rules as a pair. New visit operations require `actorGrantAt`. A pre-upgrade pending operation needs a fresh review. Historical sealed records stay readable.

## Probe both devices before a test trip

Use the same fresh challenge on both phones. With the authorized tester signed in on the same HTTPS origin, run this module code in the integration harness. Supply its live Firebase Auth instance as `auth`, the approved project ID as `project` and the challenge string as `challenge`. Do not pass tokens through chat, URLs or logs.

```js
const {createMeZolClient, openOfflineShopping, householdClient} = await import('/api/sdk/v1/client.mjs');
const getIdentity = async () => {
  const user = auth.currentUser;
  if (!user) throw Error('Sign in to the test project');
  return {uid:user.uid, idToken:await user.getIdToken()};
};
const api = createMeZolClient({mutualTls:true, token:async () => (await getIdentity()).idToken});
const storage = await openOfflineShopping();
const device = await storage.activate((await api.read('account','profile')).scope);
const bind = householdClient({project,getIdentity});
const report = await bind(auth.currentUser.uid).probe({device,challenge});
```

Place just those two report objects in a private JSON array. Run `node scripts/check-account-pair.mjs --check < "$PROBES"` within 15 minutes. It checks challenge, origin, project, cohort, distinct account scopes, installation digests and clock freshness. This is a consistency check of operator-supplied results. Two browser profiles can pass on one machine. Record physical-device participation independently. Rotate the challenge for each run and discard the temporary reports.

## Field acceptance

1. On A, preview a guest list, confirm migration once, retry the same command after a lost response and check the mappings. B must have no access to A's private list or scoped exports. Check pending changes before switching accounts. Old handles must fail with `identity_changed`.
2. Have A create a test household, a restricted list, a session and a visit. Confirm B cannot read it before accepting the exact invitation and receiving the list grant. Assign B to the visit. Retain only non-identifying status codes and revisions.
3. Refresh both devices, disconnect both, record competing absolute counts, close and reopen the app. Sync A then B. Expect one acknowledgement and one conflict. Review both counts and resolve explicitly. Use `visit.undo({localRevision,operationId,undoOf})` with a fresh ID. Restoring a previous overage also requires `excessConfirmed:true`.
4. Repeat with B offline. Revoke B, re-invite and reassign before reconnecting. The old event must return `permission_denied`, leave the server quantity intact and clear the cached visit. Use `reauthorize()` for a fresh read. Confirm a sealed checkout rejects late edits and undo.
5. Use `home.reviewRemainder(listId,sessionId)` after all visits close. Only explicit pick snapshots have a known initial quantity. A missing payment stays unknown. Changed units or need revisions require review. After showing the destination and its readers, explicitly copy one remainder with `home.carryRemainder(review,needId,targetListId,operationId)`. Only a distinct list in the same home is eligible. Check replay, original template and immutable payments.
6. Confirm an excluded branch stays out of `offlineAccount(...).planStores` unless overridden for this trip. Revoke learning offline, check suppression and review a stale edit before retransmission. For cleanup transfer ownership, sign in again and review the exact disposable account with `bind(uid).review`. Only its authorized owner may confirm deletion using [the lifecycle procedure](../INTEGRATION_GUIDE.md). Check denied future reads, surviving shared data and local erasure. The project owner must remove remaining synthetic shared data, restore the previous rules or retire the isolated project and remove test certificates.

## Sally and list recovery

The local importer understands Sally Copy text and the earlier app's decoded `sallyLists` record as written by [the legacy adapter](../../../hosting/sally-account.js). Use `node scripts/migrate-legacy-lists.mjs "$LOCAL_COPY" --format sally-copy --select sally`, or use `--format sally-record` for a decoded JSON file. Check held decisions, categories, checked rows, duplicate warnings and quantities in the private preview. Apply or undo only with the [owner-authorized loopback procedure](../../legacy-list-migration.md). External URLs and undocumented export schemas are unsupported. No request to Sally is made.
