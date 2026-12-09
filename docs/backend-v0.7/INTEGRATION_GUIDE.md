# Run the backend for the new frontend

For a private HTTPS API with disposable test data and mutual TLS, use the [isolated staging procedure](closure/operations.md).

Check out the app PR and its declared national revision in two separate directories.

```sh
gh repo clone MeniViner/mezol mezol-v07-app -- --branch codex/mezol-v07-backend
gh repo clone MeniViner/mezol-retailer-prices mezol-v07-data -- --branch codex/mezol-v07-data
cd mezol-v07-app
mz_feed_sha="$(python3 -c 'import json; print(json.load(open("docs/backend-v0.7/integration-lock.json"))["national_revision"])')"
git -C ../mezol-v07-data checkout --detach "$mz_feed_sha"
export MEZOL_SERVING_ROOT="$(cd ../mezol-v07-data && pwd)"
```

 The public defaults lack portions of the candidate. Use Node 22+, Python 3.12 and a local redis-server binary for the regression suite. The frontend can import `sdk/client.mjs` from the checkout or `/api/sdk/v1/client.mjs` on the same origin. [Release sheet](RELEASE_READINESS.md)

## Start with the reproducible synthetic catalog

From the app checkout, set `MEZOL_SERVING_ROOT` to the absolute national checkout path. Create a fresh temporary local environment. The scripts assume a POSIX shell.

```sh
mz_work="$(mktemp -d)"
python3.12 -m venv "$mz_work/venv"
export MEZOL_SERVING_PYTHON="$mz_work/venv/bin/python"
"$MEZOL_SERVING_PYTHON" -m pip install -r "$MEZOL_SERVING_ROOT/requirements-audit.txt"
PYTHONPATH="$MEZOL_SERVING_ROOT" "$MEZOL_SERVING_PYTHON" scripts/build-backend-fixture.py "$mz_work/demo"
export MEZOL_SERVING_STORAGE="$mz_work/demo/storage.json"
export MEZOL_NATIONAL_SHOPPING=1 MEZOL_SERVING_DATA_KIND=synthetic_fixture
export MEZOL_SERVING_AT=2026-12-08T08:00:00Z
HOST=127.0.0.1 PORT=4396 DATA_DIR="$mz_work/private" node server.mjs
```

The builder creates a local object store, consumes the canonical fixture and writes `fixture.json` containing the actual release, stores and product IDs. Its `--variant r8` and `--variant stale` switches require another new output directory. All variants use the real service, validation, error envelopes and storage reader. Using the evaluation clock shown above is necessary to reproduce the fixture's freshness.

```js
import {createMeZolClient, parseShoppingText} from '/api/sdk/v1/client.mjs';
const client = createMeZolClient();
const preview = parseShoppingText('2 חלב 3 אחוז, 6 ביצים, קולה אם יש מבצע');
const discovery = await client.catalog({
  operation: 'discover', text: 'חלב', regions: ['demo-region'], query_version: 1
});
const directory = await client.catalog({operation: 'stores', regions: ['demo-region'], limit: 3});
```

Keep `preview.raw` and each row's decision until the shopper accepts it. Resolve a candidate by ID in the same release. Read product details and images separately. Store C in r7 supplies five of six needs. Comparison returns a complete one-, two- or three-store product total of 11,100, 9,600 or 9,000 agorot respectively. The SDK's `fallbackRelease` only allows explicitly release-matched public discovery. Calling `clearCache()` clears that client's discovery memory.

## Confirm, collect and finish

1. Send `plan_basket` with the selected release, lines, store IDs, regions, stop limit and inconvenience amount. Display the complete-coverage status next to the estimate. An unpriced need stays in the denominator.
2. Pass `inputs`, `approval_id` and the chosen route in the private purchase `preview`. Keep the token and expected revision. Confirm with the same basket, token and a stable operation ID.
3. Apply collection/exception commands to the active session, then submit picked quantities when closing a visit. Omit payment or send null when the amount is unknown. Replan only the outstanding lines. A 409 requires a new review or explicit conflict decision. Retrying an identical command uses the same operation ID.
4. Persist source lists independently. Use the signed-in owner's GET routes to read the session/history. Restore into a new context. The integrated executable journey includes the full request bodies and tests release changes, unknown prices, duplicate confirmation and unpaid remainder protection. [Executable HTTP journey](../../test/backend-journey.mjs) · [Purchase contracts](../purchase-sessions.md)

## Accounts, migration and recovery

For Firebase bearer mode pass `token: () => auth.currentUser?.getIdToken()` when creating the SDK. Production verification needs the project ID and its own public web API key plus access to Google's signing-key and account-lookup services. Local demo Auth/Firestore uses the emulator settings in the repository. The web client must share the origin of the application API. On account switch close the old queue, clear private in-memory state and select the new verified owner. Never take an owner ID from a JSON body.

Historical list migration provides a read-only preview, explicit selections and an undo with a destination-version check. A concurrent edit halts rollback; retry after reviewing the newer state. Use a copy of guest input and preserve it until a matching durable acknowledgment. For legacy private imports and recovery see the documented CLI. [Legacy list migration](../legacy-list-migration.md) · [Household rules](../shared-households.md) · [API contracts](API_CONTRACTS.md)

## Guest, sharing and account lifecycle

Import `openOfflineShopping`, `guestLibrary`, `offlineAccount`, `householdClient` and `offlineVisit` from the same SDK. The linked examples include durable guest review/confirm, accepting invitations, list grants, visit mutations, payments and conflict review. A membership invitation targets one Firebase UID and a specific grant generation. [Guest and household guide](contracts/account-and-household.md)

`const bind = householdClient({project, getIdentity})` binds each request to the signed-in UID and a fresh token. Use `bind(uid, homeId)` for a household. Ownership changes require `offerOwnership(targetUid,{operationId,expiresAt})` and the named member's `acceptOwnership(operationId)`. A last owner receives `last_owner_transfer_required` on exit.

For personal closure, use `const privacy = bind(uid)` and `await privacy.review({origin,device})`. Show the affected domains, other retained records, local pending count and any homes requiring succession. After explicit confirmation call `privacy.close({origin,device,reviewed,operationId,confirm:'erase-account-and-private-data',authApiKey})` using a recent sign-in. Resume a pending closure with its existing operation ID. A privacy-only erase is available separately. Export selected domains with `client.read('account','export',{scopes:'lists,drafts'})`. The result remains private until the shopper chooses to export it. [Privacy and recovery](SECURITY_AND_PRIVACY.md)

## Run acceptance

```sh
npm test
npm run test:backend-v07
"$MEZOL_SERVING_PYTHON" -m pip install openapi-spec-validator==0.8.5
"$MEZOL_SERVING_PYTHON" test/backend-schema-wire.py --openapi
```

The cross-repository command uses the two environment variables for the Python checkout and interpreter and builds all three synthetic releases in temporary directories. To replay a captured retailer release, publish its verified immutable bytes to a *separate local* storage namespace, set `MEZOL_SERVING_DATA_KIND=retailer_snapshot`, and supply its real source and evaluation clocks. Reads against a D namespace update its usage ledger. Use a replica for tests touching a pilot's artifacts. [Validation details](TEST_AND_VALIDATION_REPORT.md)
