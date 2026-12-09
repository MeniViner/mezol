# Run and integrate the frontend

## Run the locked local fixture

Install Node 22.12 or later and Python 3.12. Check out the national reader revision in the [integration lock](../backend-v0.7/integration-lock.json). Use its requirements in a local environment as described in the [backend integration guide](../backend-v0.7/INTEGRATION_GUIDE.md).

```sh
npm ci --prefix frontend
export MEZOL_SERVING_ROOT=/absolute/path/to/mezol-retailer-prices
export MEZOL_SERVING_PYTHON=/absolute/path/to/venv/bin/python
frontend/scripts/local-fixture.sh
```

Open [the local preview](http://127.0.0.1:4397/). The script prints the path to the generated fixture map, and starts the pinned backend on loopback port 4396 with a new local data directory. Override `MEZOL_FIXTURE_API_PORT` and `MEZOL_FRONTEND_PORT` if those ports are occupied. The development indicator reads **נתוני דוגמה**. Every catalog response must declare the synthetic fixture in this mode. The app rejects synthetic catalog responses in online mode. Live calls never fall back to demo data.

```sh
npm --prefix frontend run test:unit
npm --prefix frontend run build
MEZOL_E2E_FIXTURE_FILE=/path/printed/by/the/runner/fixture.json npm --prefix frontend test
```

For a built preview, run `MEZOL_API_UPSTREAM=http://127.0.0.1:4396 MEZOL_FRONTEND_MODE=fixture MEZOL_FRONTEND_PORT=4399 npm --prefix frontend run preview`. Use `MEZOL_E2E_URL=http://127.0.0.1:4399` to run browser tests against it.

## Run the CI-equivalent checks locally

Install Java 21, Firebase CLI 15.29.0, and Chrome. Use the same reader checkout and Python environment as above. The runner allocates loopback ports and temporary state, builds both synthetic releases, starts the Auth and Firestore emulators, and runs against the production frontend build. It stops all services when the suite finishes.

```sh
npm ci --prefix frontend
npm --prefix frontend run build
npm --prefix frontend run test:unit
node frontend/scripts/verify-e2e.mjs
```

For the Playwright-managed Chromium used in CI, run `cd frontend && npx playwright install chromium` and set `MEZOL_E2E_BUNDLED_CHROMIUM=1`. Pass a Playwright test filename or `--grep` to run a focused regression. [Remediation and acceptance coverage](REMEDIATION_ACCEPTANCE.md)

## Configure an emulator manually

Use a fresh demo Firebase project ID with local Auth and Firestore emulators. Apply the checked-in `firestore.rules` to the emulator. Start the local Node service with `MEZOL_FIREBASE_AUTH_PROJECT=demo-mezol-frontend`, `MEZOL_FIREBASE_USE_AUTH_EMULATOR=1`, and `FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9499` in addition to the fixture variables. Start Vite with the same fixture flag, its upstream pointing to that Node service, and a local configuration such as:

```sh
export MEZOL_FRONTEND_CONFIG='{"firebase":{"projectId":"demo-mezol-frontend","apiKey":"demo-key","appId":"demo-mezol-frontend","authEmulator":"http://127.0.0.1:9499","firestoreEmulator":"127.0.0.1:8480"}}'
```

Use disposable identities in the emulator. Leave Firebase configuration unset for a local guest-only preview.

## Configure the approved online endpoint

1. Build with `npm --prefix frontend run build`. Serve the contents of `frontend/dist/` at the approved shopper origin over HTTPS.
2. Forward `/api/*` on that origin to the approved versioned backend and set the backend's `MEZOL_PUBLIC_ORIGIN` to the public HTTPS origin. Preserve response status and the user's authorization and content headers. Serve `index.html` for shopper route navigations, with API and file routes taking precedence.
3. Serve `/mezol-config.json` as JSON with `Cache-Control: no-store`. Online mode is the default. Supply the authorized existing Firebase web configuration only after the backend owner has enabled Firebase bearer verification and the correct Firestore authorization. The public config may also contain default region IDs.

```json
{
  "dataMode": "online",
  "firebase": {
    "projectId": "EXISTING_PROJECT_ID",
    "apiKey": "EXISTING_WEB_API_KEY",
    "appId": "EXISTING_WEB_APP_ID",
    "authDomain": "EXISTING_AUTH_DOMAIN"
  },
  "regions": []
}
```

The backend must include the backward-compatible draft contract from commit `b21d337` before enabling authenticated writes from this frontend. That revision adds atomic creation, explicit activation and durable draft names to `/api/lists/v1/save-draft`. It also supports naming and activation in `compose-draft`. The shopping API and SDK routes stay on v1.

The backend URL lives in the same-origin proxy configuration. Changing upstream or public app configuration does not require rebuilding the frontend. Health checks should confirm the contract version, catalog source kind and private 401/403 behavior before consumer access. Keep server secrets in the approved backend's environment.

## Restricted hosted fixture

The backend owner has an HTTPS synthetic integration environment. Its [integration guide](../backend-v0.7/cloud/README.md) records the provider and the current origin allowlist. An isolated HTTPS preview must be explicitly allowlisted by that service. Have the owner supply the existing Firebase web configuration and the two authorized test identities through the approved private handoff.

Set `dataMode` to `fixture` and add this public property to that preview's runtime configuration. Use the existing `me-zol` Firebase web configuration. The app will show a session-key gate before enabling the fixture UI.

```json
{
  "dataMode": "fixture",
  "hostedIntegration": { "origin": "https://mezol-backend-integration.onrender.com" }
}
```

Enter the owner-issued integration key in the preview. It remains in memory for that tab, as does the hosted Firebase sign-in. Reloading requires reopening the session. Do not embed the key in the runtime config or forward real shopper data to the synthetic service. Use the local emulators for household permissions and destructive account actions.

## Bundle assets

Heebo and the Material Symbols subset are bundled. The font licenses ship in `public/licenses`. Run `python frontend/scripts/subset-icons.py` with FontTools and Brotli after adding icon names. The browser uses the approved catalog image API and local category glyphs for absent or failed images.

For the complete browser suite, run the built preview against the emulator-backed API and set `MEZOL_E2E_BUILD=1` and `MEZOL_E2E_AUTH=1`. Add `MEZOL_E2E_REVISED_ORIGIN` for the price-release test by starting a separate loopback backend using the fixture builder's `--variant r8` option and its own data directory. The test switches only public pricing requests to that comparison release.
