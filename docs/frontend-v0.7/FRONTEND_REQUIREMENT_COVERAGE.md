# Frontend requirement coverage

The task IDs refer to the existing v0.7 work items. The status applies to the consumer frontend and the local environment. Refer to the [backend requirement coverage](../backend-v0.7/REQUIREMENT_COVERAGE.md) for server-side completion and to the [test report](FRONTEND_TEST_REPORT.md) for the difference between browser and service evidence.

| Existing tasks | Frontend coverage and remaining work |
|---|---|
| MZ-00-01 to MZ-00-08 | Scoped from the locked spec and the 30 selected Stitch exports. A reusable shell, screen inventory, comparison evidence and integration guide are available. Formal moderated usability acceptance and release cutover remain open. |
| MZ-01-01 to MZ-01-05 | RTL home, saved and active lists, durable guest edits, composition from template items, and manual and parsed addition. Browser exercises draft independence and persistence. |
| MZ-01-06 | Text paste, Sally Copy and file import have review before applying. Sally Copy leaves checked lines in the source. Decoded historic Firebase snapshots still use the backend migration CLI. |
| MZ-01-07 to MZ-01-10 | Quantities, notes, categories, duplicate choices, undo, and IndexedDB failure feedback. Signed-in list writing persists a revision-bound offline queue with explicit conflict resolution. An atomic transfer between two signed-in lists requires a backend operation. |
| MZ-01-11 to MZ-01-12 | Guest entry and optional account, with browser coverage of local persistence and start without prices. |
| MZ-02-01 to MZ-02-05 | Product/need distinctions, local serving integration and Hebrew discovery with scope and a product result path. Field catalog breadth and identity evidence follow the backend/source gates. |
| MZ-02-06 to MZ-02-08 | Explicit need kinds, batched clarification, local parser, undo and manual fallback. Current source evidence controls exact-match confirmation. |
| MZ-02-09 to MZ-02-13 | Catalog-approved image and fallback, camera and manual barcode paths, regional quantity quote, store scope, and browser tests. A real phone, source-owned images and live retailer identities remain unverified. |
| MZ-03-01 to MZ-03-05 | Backend-owned amounts and coverage, approved compatible candidates, unit-aware quotes and allocation. The paired r7 service reproduced ₪111/₪96/₪90, and the browser showed the priced r7 basket and the partial store. |
| MZ-03-06 to MZ-03-10 | One-store/split controls, bounded stops, explicit store locks/transfers, separation of inconvenience from product savings, and supported promotion and alternative review. Advanced route estimation and field eligibility are open. |
| MZ-03-11 to MZ-03-13 | Confirmed snapshots, release-change rejection, incomplete-basket explanation and finance regression coverage. No assumption of retail checkout parity. |
| MZ-04-01 to MZ-04-05 | Durable visit pointer, focused in-store layout, scoped progress, quantity changes, undo, and explicit missing-item choices. |
| MZ-04-06 to MZ-04-09 | Barcode verification, explicit unpaid cart additions, recorded shelf observations, unpaid-only recalculation and store transition. A manual barcode path is available inside the visit. |
| MZ-04-10 to MZ-04-14 | Checkout review, optional separate reported payment, durable completed history, explicit per-item remainder decisions, offline guest recovery, and grouped visit controls. Advanced learned ordering and field tests are open. |
| MZ-05-01 to MZ-05-05 | Same-origin SDK, build, failure and absence messaging, scoped identity, and targeted browser/authorization tests. The test report records which screens reached automated WCAG checks. |
| MZ-05-06 to MZ-05-07 | Local build, browser and service evidence. Production load, actual devices, accessibility walk-throughs with assistive technology and comprehensive release acceptance remain open. |
| MZ-06-01 to MZ-06-05 | Emulator-verified sign-in and guest migration, profile, explicit preferences, stores and loyalty declarations. Production Firebase and checkout eligibility are open. |
| MZ-06-06 to MZ-06-07 | Consent-first account behavior, earlier-purchase suggestions and selected repeat additions. Local consent withdrawal and sync have emulator checks. Device notifications can show verified foreground updates with permission and a separate local opt-in. External delivery and background push remain open. |
| MZ-06-08 to MZ-06-12 | Household, invitation, member grant, shared list and visit, queue and conflict, privacy export/review, ownership and authorization. Two browser identities exercised targeted grant, offline conflict, reported payment and revoked access. |
| MZ-07-01 to MZ-07-03 | Supported eligibility terms come from the backend. The UI keeps shelf observations, estimates, conditions and reported payment separate. Unsupported terms have no price effect; live receipt matching and complete complex-promotion acceptance remain open. |
| MZ-07-04 to MZ-07-06 | Product history availability, closed purchases and restore, foreground offer and notification settings. Current production privacy, notification delivery and long history coverage remain open. |
| MZ-07-07 | Natural-language text available. Voice input uses browser speech recognition when available and returns editable Hebrew text to the normal preview. Physical speech testing remains open. |
| MZ-07-08 to MZ-07-10 | Conditions remain explicit, eligible alternatives require selection, and personal suggestions require consent. All combinations of hard preferences, loyalty and conditional offers have not been exercised end to end. |
| MZ-08-01 to MZ-08-05 | Department groups, local UI regression and mobile-width evidence are available. Learned in-store ordering, advanced routing, national optimization, long-term measurement and field rollout remain open. |

[Task-level remediation and remaining gates](REMEDIATION_ACCEPTANCE.md)
