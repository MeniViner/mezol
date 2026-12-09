# Frontend verification

## Evidence by environment

| Environment | Scope |
|---|---|
| Unit and build | TypeScript and the packaged Vite application passed, along with 8 unit tests. Unit coverage for the list wire boundary, data-mode isolation, pricing projection and shopping policy. |
| Local API regression | Application `0dded2d`, national reader `3790357`, v1 SDK and the canonical r7 fixture. 209 application/backend tests and 3 paired reader tests passed. The paired suite reproduced full product totals of ₪111, ₪96 and ₪90, a null full total for incomplete coverage, and a separate ₪99 reported total in the verified service testcase. |
| Chromium | 36 tests passed against the built app, r7 and r8 APIs, and local Firebase Auth/Firestore emulators. Includes decoded synthetic camera frames, public API unavailability, approval revision changes, durable offline browser state, authenticated mutation replay, explicit migration and shared visit revocation. |
| Responsive and accessibility | Home at 320, 360, 390, 430, 768, 1024 and 1440 CSS px. The list/camera/discovery screens also exercised dark, reduced motion, 200% text and 844×390 landscape. Automated axe passed for the measured Home and Account cases. |
| Restricted hosted backend | Verified public health HTTP 200, denied ungated contract HTTP 403 and allowed documented-origin preflight HTTP 204. The protected frontend journey requires the owner's integration key, approved preview origin and test account. |
| Field | Physical camera, assistive technology, source coverage, actual receipts and production performance remain open. |

## Canonical journeys

The tests exercise the indicated branch of a journey. Several specification variants require their own acceptance runs.

| Journey | Evidence and residual |
|---|---|
| J01 | Guest entry, manual add, reload, list-only plan, collection and receipt with unknown payment. |
| J02 | Text, Sally Copy and fixed-list composition, condition review, edit and undo; signed-in save and reload. The exact 30-line/8-clarification branch needs separate acceptance. |
| J03 | Hebrew API outage, retained typed query, open-need addition, exact product and released cached result, with ranked offer and failed-image tests. |
| J04 | Invalid, unknown and known manual codes, permission denial and EAN-13 camera simulation with real ZXing. A fixture with an ambiguous commercial barcode and physical confirmation were not exercised. |
| J05 | Browser comparison and incomplete coverage, pinned service one/two/three-stop canonical totals. |
| J06 | The browser moved milk to the chosen store, observed ₪98, then undid the move and recovered ₪96. |
| J07 | Swapped the browser from real pinned r7 to real pinned r8 during review and verified confirmation was blocked. The backend suite exercised idempotent confirmation. |
| J08 | Guest active-visit recovery in the built app and signed-in pick replay with Firebase emulators. Physical weight/barcode matrices remain open. |
| J09 | Missing item, shelf and store transition screens rendered. Full alternative, changed-promotion and transfer combinations need additional acceptance. |
| J10 | The browser closed two visits at ₪68 and ₪31 and showed ₪99 paid beside the original ₪96 estimate in History. A separate guest flow closed with an unknown payment. |
| J11 | Injected IndexedDB denial and quota failure, API/asset failure, stale and missing offers. No false success on those tested paths. |
| J12 | Guest selection, target confirmation and Firebase-scoped active draft. Service and existing SDK tests cover duplicate and version checks. |
| J13 | Required product preference, learning consent withdrawal during network loss and reconciliation. |
| J14 | Two independent emulated identities, targeted invitation, authorized list, cross-device pick conflict, explicit resolution, reported ₪15 and access denial after revocation. |
| J15 | Offer freshness, declaration and expiry handling, settings and foreground offer checks. Full loyalty-to-checkout eligibility and notification delivery remain open. |
| J16 | Width, dark, reduced motion, focus and zoom checks on selected pages. Full-route WCAG 2.2 AA and screen-reader walkthroughs remain open. |

Test sources are in `frontend/test/`. Each targeted case names the existing tasks where relevant. [Local commands](FRONTEND_INTEGRATION_GUIDE.md)
