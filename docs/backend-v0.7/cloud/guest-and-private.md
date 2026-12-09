# Guest catalog and private Firestore storage

The retailer integration supports stateless guest browsing without a Firebase account. Guests can use regions, stores, product and barcode lookup, search, discovery, history, basket comparison, planning and approved product alternatives. The public contract advertises the permitted operations. The existing catalog request envelope, release identifiers and response envelopes carry through to the guest path.

Read-only requests use the same deterministic retailer release as authenticated requests. The instance applies its existing ingress budget plus shared per-instance guest admission of 240 serving requests per minute, including up to 120 compute-intensive operations. The application sends `Cache-Control: no-store`. The compatibility directory covers up to two fresh regions by default. Internal quote operations are outside the guest contract. `/readyz` still requires the operator integration key.

## Frontend integration

Use the checked Northflank HTTPS origin explicitly in the frontend's allowlist. The exact frontend origin belongs in `MEZOL_INTEGRATION_ORIGINS`. The production mode uses the existing `me-zol` Firebase web settings. Visitors begin with the local guest library. Signed-in users obtain private access through their Firebase ID token.

```javascript
const client = createMeZolClient({
  origin: approvedApiOrigin,
  publicApi: true,
  token: () => currentUser()?.getIdToken() ?? Promise.resolve(null),
});

const regions = await client.catalog({ operation: 'regions' });
const listIndex = await client.read('lists', 'index');
```

Only call the private methods once Firebase reports a supported signed-in account. The cross-origin SDK mode omits browser cookies, rejects redirects, and disallows passing an integration key. Keep the origin pinned before handing the client a Firebase token. The same-origin mode and the existing restricted integration configuration still work.

Firebase anonymous sign-in would require enabling a provider and creating and managing accounts for simple browsing. The guest catalog supports browsing without issuing those identities. The scalable private path accepts verified named Firebase accounts and continues to consult Firebase for account status and revocation. Existing guest-to-account import remains an explicit account operation. [Firebase anonymous authentication](https://firebase.google.com/docs/auth/web/anonymous-auth)

## Deployment profiles

Set `MEZOL_GUEST_CATALOG=1` with `MEZOL_CLOUD_DATA=retailer`. The opt-in requires an authentic verified release. Retain the existing integration key as an operator secret for readiness. The following settings control which private routes run with the guest catalog.

| Profile | Private routes |
| --- | --- |
| `MEZOL_PRIVATE_STORE=firestore-fixture` | Integration key plus the existing two-account Firebase cohort. |
| `MEZOL_PRIVATE_STORE=firestore-private` with existing `MEZOL_FIREBASE_TEST_UID_SHA256` | Firebase ID token for the allowed named QA identities. |
| `MEZOL_PRIVATE_STORE=firestore-private` without the cohort variable | Firebase ID token for a named account in `me-zol`, with data scoped to its account incarnation. Use after approval for broader access. |

Reuse the existing `MEZOL_FIREBASE_AUTH_PROJECT=me-zol`, `MEZOL_FIREBASE_WEB_API_KEY`, `MEZOL_FIRESTORE_FIXTURE_UID` and the protected service identity's refresh token or password settings. The variable names remain compatible with the existing deployment. Keep the preexisting cohort when activating the hosted QA profile. The SHA-256 digests are for the two authorized Firebase UIDs. The original fixture uses a separate legacy QA document. Retain that profile as rollback for old fixture QA state. A real account starts with its own scoped private state and uses the established import workflow when it has a guest library to move.

## Private and household persistence

The two route-level aggregates, personal lists and the purchase ledger, have independent Firestore records named by a hash of the existing account-scoped key. The hash includes the account creation time, so recreating a UID does not reopen its prior data. Larger records use multiple bounded documents, written in one Firestore commit with an update-time precondition. The reader checks the content hash if a publication changes between the manifest and block reads. The service overwrites retired blocks when records shrink or are erased. A tombstone prevents stale edits from recreating deleted data.

The existing Firestore rules protect those documents under the service identity's owner-only trip path. Signed-in shoppers access the server API. Household lists, roles, membership generation, assignment and payment continue to use the existing shared-household model and Firestore rules. No provider or project changes are required for this storage adapter.

A small record fits in one document. Large records can span up to 12 blocks of 480 KiB before encoding, within an 8 MB atomic request envelope. The 800-operation daily default counts individual document reads and writes, including retries, inside the Northflank process. A named-account deployment without a QA cohort can set `MEZOL_FIRESTORE_PRIVATE_DAILY_OPERATIONS` up to 4,000 per process. The two-account QA profile retains 800. The private API admits up to three concurrent requests and 48 requests per minute per account. Native liveness checks use `/healthz`. Firestore's project quotas, 10 MiB API maximum and Security Rules remain in effect. The adapter is a compatibility bridge for the existing list and ledger contracts. Pagination of large owner histories is an application evolution, separate from the former shared 128 KiB limit. [Firestore limits](https://firebase.google.com/docs/firestore/quotas) · [Atomic Firestore commit](https://firebase.google.com/docs/firestore/reference/rest/v1/projects.databases.documents/commit)

## Specification evidence

- **MZ-01-11** adds hosted read-only guest access to the existing local guest library and preserves guest import.
- **MZ-05-04** verifies exact origins, credentialless catalog requests, bearer authorization for private routes, closed operator routes, and per-account ordinary-rule isolation.
- **MZ-06-01, MZ-06-08 to MZ-06-12** keep the existing account, membership, concurrent collection and privacy workflows. The emulator checks writes through the ordinary list route that exceed the former shared limit, process-adapter restart, competing commits and erasure across both private streams. Physical-device use and production account migration require their existing acceptance checks.
