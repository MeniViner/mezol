# Backend compatibility ledger

| Dependency | Pinned identity |
|---|---|
| Application API | OpenAPI 0.7.0, shopper HTTP v1, application base `0dded2da66f2dc240782e13d6c0152c8ce2228bf` |
| Browser SDK | v1 import surface `/api/sdk/v1/client.mjs`; bundled directly from the pinned application checkout |
| National price reader | `379035759d243dc7836e552220aca62326a4c054` |
| Ashkelon reference | Lock records `f90104759dfceef0ed4565aea010d95867ffe5d0` as read-only. Frontend does not route to it directly |
| Product source | Locked v0.7 spec SHA-256 `3f1255ca14e7ac19538d0980bf500551108ee8c5e2c5c358c9048a53e4be7492` |

Frontend work started on application `5acaff7` and reader `6c300e7`. It advanced to the six-commit successor after reviewing the SDK, hosting and lock changes and rerunning the paired regression. The lock agrees with app [draft #1](https://github.com/MeniViner/mezol/pull/1) and national [draft #11](https://github.com/MeniViner/mezol-retailer-prices/pull/11).

| Area | Contract and handling | Environment |
|---|---|---|
| Discovery, barcode and package identity | `/api/serving/v1` with release-bound IDs, scope and explicit intent decisions. Typed from v1 schema. | Pinned response path and local canonical release |
| Product offers and plans | Public v1 serving and approved product image contract. Display unknown prices and incomplete coverage explicitly. | Pinned reader with canonical r7 prices; no retailer acceptance implied |
| Private approval and checkout | `/api/purchases/v1`; captured Firebase identity, expected session revision, operation IDs and confirmed snapshots. | Local backend; Firebase acceptance requires an authorized project or isolated emulator |
| Guest lists and trips | Existing offline SDK and guest library for durable storage. Public price calls remain available without a private identity. | Local device; draft and journal namespaces are separate |
| Signed-in source lists | `/api/lists/v1`; compose pins source revisions, list edit uses library revision, undo uses the applied operation ID. | Remote contract; guest-only atomic cross-list move because v1 has per-list writes |
| Profile, preferences and migration | `/api/account/v1` and SDK guest migration with target-scope/revision verification. | Isolated Firebase environment can verify account identity |
| Households and privacy closure | Household and visit SDKs with Firebase bearer and Firestore authorization, bounded scope and expected revisions. | Firestore emulator configuration supported on loopback; live permissions need separate acceptance |
| Freshness, stock and source rights | Release and offer provenance through v1; stock is not implied by the price list. Product pictures require approved image evidence. | Current demo uses an explicit replay clock; field conditions remain separate |

The hosted synthetic API has a separate restricted browser transport, an HTTPS origin allowlist and a Firebase cohort. Its public health returned HTTP 200, its gated contract returned 403 without a key, and its documented preview-origin CORS preflight returned 204. Frontend hosted acceptance would require the owner-issued key, a designated account and the final preview origin on the allowlist. The existing service was used only for these probes. [Backend cloud integration](../backend-v0.7/cloud/README.md)

No versioned backend guest purchase authorization is exposed. The app can collect and complete a guest shopping trip in its local journal; signed-in shopping uses the remote purchase contract. A signed-in cross-list atomic move needs a backend command with both list versions. Signed-in offline list editing uses an account-scoped snapshot and replay queue with the library-wide revision. Lost acknowledgements replay the original operation ID. Draft writes depend on the backward-compatible name, creation and activation fields introduced in `b21d337`. The browser saves the selected visit and open shopping contexts for the authenticated scope. Discovering open private purchases on a new device would require a server endpoint. Account preference and shopping replay use their own SDK contexts. [Remediation and acceptance coverage](REMEDIATION_ACCEPTANCE.md)
