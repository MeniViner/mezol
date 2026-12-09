# Run the backend for the new frontend

Use the paired application and national data PRs linked from the release sheet. The public defaults lack portions of the candidate. Use Node 22+ for the documented commands and Python 3.12 for the national dependencies. The frontend can import `sdk/client.mjs` from the checkout or `/api/sdk/v1/client.mjs` on the same origin. [Release sheet](RELEASE_READINESS.md)

## Start with the reproducible synthetic catalog

From the app checkout, set `MEZOL_SERVING_ROOT` to the absolute national checkout path. Create a fresh temporary local environment. The scripts assume a POSIX shell.

```sh
export MEZOL_SERVING_ROOT="/absolute/path/to/mezol-retailer-prices"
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

## Run acceptance

```sh
npm test
npm run test:backend-v07
```

The cross-repository command uses the two environment variables for the Python checkout and interpreter and builds all three synthetic releases in temporary directories. To replay a captured retailer release, publish its verified immutable bytes to a *separate local* storage namespace, set `MEZOL_SERVING_DATA_KIND=retailer_snapshot`, and supply its real source and evaluation clocks. Reads against a D namespace update its usage ledger. Use a replica for tests touching a pilot's artifacts. [Validation details](TEST_AND_VALIDATION_REPORT.md)
