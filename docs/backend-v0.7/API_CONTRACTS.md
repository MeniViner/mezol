# Frontend API v1

Load the SDK from `/api/sdk/v1/client.mjs` on the application origin. The bundled contract at `GET /api/contract/v1/openapi.json` contains the regional data, image grants, route estimates and all owner-scoped HTTP operations, with local references. Private SDK methods unwrap `{success:true,data:…}`. Public release queries return `schema_version`, `release_id` and `source_context` directly. [OpenAPI 3.1](openapi.json) · [SDK](../../sdk/client.mjs) · [Local setup and first journey](INTEGRATION_GUIDE.md)

## Runtime provenance

`GET /healthz` keeps the `{success:true,data:{ok:true}}` envelope. It can include `build_sha`, `image_digest` and the currently available managed retailer publication in `data_release`. The probe reads in-process state and stays healthy when the reader or feed is unavailable. In cloud mode the existing authenticated `/readyz` checks the reader and private storage, keeps the legacy `revision` field and reports an error if its release changes during the probe.

Successful `basket`, `plan_basket`, `resolve_intent` and `alternatives` responses can include the same optional fields at the top level. A quote's `data_release` matches its own `release_id`, even when the current health snapshot has advanced. Release identity does not change the validity of a price or observation. Missing or invalid build configuration is omitted. The source SHA comes from `MEZOL_IMAGE_REVISION` or, when unset, `RENDER_GIT_COMMIT`. Set `MEZOL_RUNNING_IMAGE_DIGEST` only from the provider's verified running image, and update or clear it when the image changes.

`review_release` retains HTTP 200 and requires fresh shopper approval. The serving API marks these replies with the `release_review` Server-Timing entry. It rejects malformed quote release data with 503 and `provenance_invalid`. The SDK accepts old envelopes and rejects malformed or contradictory provenance as `incompatible_contract`. Prices are excluded from SDK fallback caching.

The producer and SDK can roll out independently. No persisted state or feed schema migration is required. To roll back the producer, return to the prior server artifact. The SDK continues accepting the prior v1 wire format.

## Discover and select a product

| Operation under `POST /api/serving/v1` | What the frontend receives |
| --- | --- |
| `regions`, `stores`, `directory` | Region and store metadata, including quarantined identity where applicable. Prefer the first two operations for browsing. Use the returned canonical store ID to request prices. |
| `search`, `discover` | Release-scoped matches, family suggestions, candidate evidence, missing proof and page state. An open shopping need can survive an empty search. |
| `barcode`, `product` | Package candidates and regional listing evidence. Barcode returns `invalid`, `unknown`, `needs_verification`, `ambiguous` or `exact`, evaluated across the chosen scope before pagination. Selecting store IDs requires regions. |
| `resolve_intent` | Open a choice, request clarification or explicitly approve a particular product and release. Use a text lookup, a barcode, or `{product_id,regions}`. A confirmed selection carries `approval_basis`. Reuse its lookup and constraints when confirming a list need. |
| `alternatives` | Compare packages for one need, physical quantity and store with the same regional release. Choose `exact`, `suggest` or `approved_only`. A selectable proposal supplies its `approval_lookup`. Recalculate the whole basket after the shopper approves a substitution. |
| `basket`, `history` | Integer-agora offer cells, source clocks, freshness, retained-state metadata and scoped history coverage. `same_basis` and both timestamped amounts are required for a price-change comparison. |
| `plan_basket` | Single-store and split options, feasibility, missing needs, calculation basis and optimality. `best_by_stop_count` separates one, two and three stops. Source-listed availability leaves physical stock unknown. |

Use the operation-specific result in `x-operation-response-schemas` on the public POST. Supply only public catalog identifiers, quantities, constraints and selected regions. Keep account IDs, loyalty information, list contents and receipts in owner-scoped storage. Search, store and history cursors belong to one query scope and release. Follow `has_more` and the opaque `next_cursor`, including after an empty page from an older regional index. [Machine schemas](openapi.json) · [Private and public boundaries](DATA_CONTRACTS.md)

A product can carry `verified_attributes` for that exact package and release. Check the listed declarations, source revision, review and expiry time, licence and attribution. A named requirement uses `required_claims`. A dietary claim printed in the product title cannot satisfy it. Responses marked `source_context.attribute_evidence=online_required` require a current evidence check. [Attribute grant schema](../../lib/catalog-attributes.schema.json)

A displayed price can be fresh, aging, stale, future-dated or unknown. A missing cell has null unit and line amounts. Render the regular shelf subtotal separately from conditional estimates, time or extra-stop preferences and reported payments. `savings` is null on a partial, unpriced or superseded comparison. `optimization.optimality` distinguishes `proven_for_supported_terms` from `best_found`. A `review_release` response requires a fresh comparison and user review. [Basket engine](../../lib/basket-plan.mjs)

An alternatives page returns at most 20 examined search results, default 12. Rank only comparable quantities at the same store on that page. Read `difference_cents`, `saving_cents` and their state independently. Overfilling the target may change the purchase total while the saving remains unknown. Mixed-package shelf comparisons examine at most ten products and 128 counts per pair. Their status distinguishes a page minimum from a bounded search. A quantity-dependent promotion requires a new quote. [Alternatives contract](openapi.json)

`GET /api/catalog/v1/images` returns the current package grant or a category/placeholder fallback. Use the returned asset URL, which rechecks the grant and digest. `POST /api/route/v1/estimate` accepts an origin zone and an ordered sequence of one to three stores. Check `state`, `kind`, dates and attribution before using an estimate. An unavailable route has null distance and duration. Shopper-supplied travel estimates in `plan_basket` have their own source and explicit comparison basis. [Image service](../../lib/catalog-images.mjs) · [Route service](../../lib/travel-estimates.mjs)

## Lists, accounts and checkout

| Action | Calls and integrity boundary |
| --- | --- |
| Start or edit | Guest lists and pending edits live in IndexedDB. Authenticated list APIs under `/api/lists/v1` store source lists separately from shopping drafts. Read `index`, then use its revision, a stable operation ID and the selected IDs to save, compose, archive or undo. |
| Select a package | Preserve the original text and reviewed hard constraints. A saved draft exposes `checkout.heldIntents` with per-need reasons. A held condition, removal, unresolved reference or deferred need requires review. An incomplete package/unit selection can leave `checkout.input` null. |
| Confirm a trip | Under `/api/purchases/v1`, call `preview` with the current purchase revision and reviewed basket. Submit its token with the same basket, expected revision and a new operation ID to `confirm`. An approved comparison supplies its exact `inputs`, `approval_id` and selected route. `GET plan?sessionId=…&revision=…` reads a confirmed version. |
| Shop and close | `collect` records an absolute pick. `observe-shelf` records the shopper's price with its unit basis. `undo` accepts the current reversible operation. `close-stop` freezes the visit and accepts a nullable reported payment plus its scope. A missing `picked` list uses the durable cart. Visit-level `promotionReview` may offer to preview a transfer of an existing open quantity. Its new quote determines the effect. The remaining allocation is independent of closed receipts. |
| Finish and restore | `finish` carries a choice per remaining need and an optional new trip ID for transferred needs. `history` paginates finished trips. `restore` copies original, purchased or remaining quantities into a new unpriced context. |
| Account continuity | Obtain the owner `scope` and revision from `/api/account/v1/profile`. Pass them with a stable operation ID for profile mutations and reviewed guest import. `planning-context`, `guest-history` and `export` are owner-scoped reads. On export, select unique comma-separated `scopes` from `lists,drafts,preferences,purchases`. The result names the included sections in `selectedScopes`. An omitted scope exports all four. Explicit consent gates recurring suggestions, learned order, measurement and foreground notices. |
| Share | Household membership, limited-list grants, collection and closed visit payments use the authenticated Firestore SDK/rules surface. The offline SDK retains reviewed conflicts and separates actor and household scopes. Shared visits and the personal purchase ledger have distinct ownership. |

After a lost response, retry exactly the original payload and operation ID. On a 409, refetch the owner scope, revision or quote and present the conflict before submitting changed user intent. Sign-out closes the old account scope on the device. Read `GET /api/account/v1/private-data` for the authenticated owner scope and the available/erased state during a retried account closure. The Firebase private-data erasure endpoint requires a bearer identity and the explicit confirmation literal in its request schema. Send the displayed owner scope to reject account switches with 409. It erases this service's owner-scoped shopping ledger and list/profile library. For full closure the household SDK reviews owned homes and pending device work, rechecks the current identity and stages cleanup across the private service, legacy documents and Firebase identity. Reuse the closure operation ID after interruption. The review identifies retained shared records and backups. [Accounts and households](contracts/account-and-household.md) · [Checkout](../purchase-sessions.md) · [Firestore rules](../../firestore.rules)

## Limits and version handling

| Boundary | Limit |
| --- | --- |
| Public JSON POST | Known `Content-Length` of 1–12,000 bytes. Up to eight regions. Regional stores/search/barcode pages have a maximum of 100 results, history pages 200. |
| Basket | 1–50 unique commercial lines, at most 64 selected stores and 2,000 cells in a raw basket. Plan comparisons allow 1–12 stores and 1–3 stops. Quantities represent whole packages or decimal kilograms. Private open needs may use pieces, millilitres or grams. |
| Private list and account | Lists and reviewed guest imports accept bodies up to 320,000 bytes. A list has at most 1,000 rows. A guest import selects at most 50 records across lists, drafts, purchases and preferences. Other account writes accept up to 32,000 bytes. An offer check accepts 4,000 bytes. |
| Purchases and routes | Private purchase writes accept up to 48,000 bytes. Purchase history pages contain 1–50 summaries, default 20. Route lookups accept up to 2,048 bytes. |
| Admission | Eight outstanding requests per persistent serving reader, seven-second timeout. The application peer budget defaults to 240 API requests per minute. `MEZOL_API_REQUESTS_PER_MINUTE` configures the limit. Behind a reverse proxy, apply per-client limits at the trusted edge. |

Handle 400 for invalid shapes, scope or stale cursors, 401 for an unverified identity, 403 for a rejected origin or authorization, 404 for an unavailable resource, 409 for concurrent or incompatible state and 410 for an erased owner. Body limits return 413, a public JSON content-type error returns 415, a full private collection can return 422 and budget refusal returns 429 with `Retry-After`. A 503 can indicate source failure, queue overload or timeout. Browser network failure has a distinct SDK error. [Versioned endpoint definitions](openapi.json)

V1 permits additive response fields. Consumers must branch on a known schema version. The public SDK can replay explicitly requested release-matched discovery from its bounded in-memory cache after an outage and marks its delivery time and source. Commit mutations and plan approvals against a live service. Treat `source_context.kind=synthetic_fixture`, `retailer_snapshot` and `unclassified` as distinct, and inspect `evaluation_clock` for replays. [SDK behavior](../../sdk/client.mjs)

## Test the contract

Run `node --test test/backend-schema.test.mjs` to check each registered private route, authorization, operation-response mapping and internal reference. With the paired national requirements installed and `MEZOL_SERVING_ROOT` pointing to the locked checkout, run `python test/backend-schema-wire.py`. It creates a temporary synthetic publication, runs the actual server over loopback and validates the HTTP requests and responses with Draft 2020-12, including rejection cases. To lint the OpenAPI document too, install `openapi-spec-validator==0.8.5` in the test environment and add `--openapi`. [Runtime contract checks](../../test/backend-schema-wire.py) · [Integration lock](integration-lock.json)
