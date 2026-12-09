# Account and household screen inventory

| Original Stitch export | Product states | v0.7 design chapters | Original tasks | Actions and missing states | Shared components |
| --- | --- | --- | --- | --- | --- |
| `mezol_2.0_10/code.html` | AC-04, AC-02 | 16, 17 | MZ-06-01, MZ-06-02, MZ-06-11 | Open settings, connect or sign out, show owner and guest states, loading and service failure | Account frame, grouped action rows, buttons |
| `mezol_2.0_11/code.html` | HH-01–HH-06 | 18, 20, 22 | MZ-06-08, MZ-06-09, MZ-06-10, MZ-06-12 | Create home, review and accept invitation, restrict lists, assign collection, review queued operations and conflicts, show authorization loss | Grouped rows, segmented scope, forms, status, visit controls |
| `mezol_2.0_14/code.html` | AC-01, AC-02 | 16, 20, 23 | MZ-01-11, MZ-01-12, MZ-06-01 | Guest list or search, optional sign-in and invitation, network failure return path | Heading, action rows, buttons |
| `mezol_2.0_19/code.html` | AC-05, AC-06, PE-05, PE-07 | 16, 17, 20 | MZ-06-06, MZ-06-11, MZ-07-06 | Consent toggles, data selection, local and remote erasure, privacy errors and conflict | Switches, status, forms, buttons |
| `mezol_2.0_23/code.html` | UX-STORES, PE-03, PE-04 | 09, 16, 17 | MZ-02-12, MZ-06-04, MZ-06-05 | Region selection, preferred/excluded branch, retailer-scoped club declaration, unresolved directory and pending writes | Group heading, directory rows, form inputs, pills |
| `mezol_2.0_26/code.html` | AC-03 | 16, 20, 22, 23 | MZ-01-10, MZ-06-01, MZ-06-11, MZ-06-12 | Select records, review destination and same-name target behavior, apply or resume exact receipt pending, stop on conflicts | Header, checkbox rows, summary, primary action |
| `mezol_2.0_27/code.html` | PE-01, PE-02, PE-05 | 17, 20, 22 | MZ-06-03, MZ-06-06, MZ-06-12 | Filter, create/edit/remove an explicit preference or mark it hard, review transferred preferences and conflicting values | Input, segmented filter, list rows, inline editor |
| `mezol_2.0_28/code.html` | PE-05, PE-06, PE-08 | 15, 17, 20, 23 | MZ-04-11, MZ-06-06, MZ-06-07, MZ-06-12 | Pick destination, select nonduplicates, adjust quantities, defer/reject and show consent/read errors | Group heading, checks, quantities, sticky action |

## Application routes

| Route | Verified service behavior |
| --- | --- |
| `/welcome`, `/account`, `/account/sign-in` | Guest browsing stays available. Configured identity uses the existing Firebase project. Signed and guest IndexedDB scopes are separate. |
| `/account/migrate` | Selection and destination scope are reviewed before commit. Equivalent names retain separate records. An interrupted receipt resumes with the same operation. Cloud accepts the SDK's mapped records, including transferred history and preferences that still need review. |
| `/account/products`, `/account/stores` | The SDK reads and writes explicit profile attributes, retailer-scoped club declarations, and canonical store references. Applying a household preference to economic planning still requires a supported shopping constraint. |
| `/account/privacy`, `/account/notifications` | Consent is applied on acknowledged revision. Withdrawal takes effect locally during an outage. Personal export, private data removal and coordinated Firebase closure have distinct reviews. Foreground offer checks use an exact list item, verified scope and a selected regional release. Fixture freshness stays subject to server checks. |
| `/account/suggestions` | Suggestions come from the authenticated service. Users choose a list and positive quantities, review duplicates and confirm selected entries. |
| `/account/household` | Firestore authorizes invites, grants and visits. Shared visits use the SDK's persistent absolute-quantity outbox and explicit conflict review. The affected queue resumes after connectivity returns. A fresh offline tab requires restored authorization before reopening the shared list. Membership discovery uses owned homes or an explicit invitation or household link. |

## Visual review

Compared the eight rendered originals and application screenshots at 390×844. The application uses local Heebo, the Stitch surface and typography roles, horizontal separators, section rhythm, contextual back actions and 48 px controls. Recorded differences follow the actual service state. The privacy screen exposes separate consents, the transfer screen shows an authenticated destination and a distinct review, participating member identifiers come from Firestore, and the store screen shows canonical fixture labels. Product thumbnails use category glyphs where no approved packaging is available. Recurring suggestions in the application capture come from successful local fixture visits.

## Acceptance

The local application suite covers J12 guest import and account boundaries, J13 stored explicit constraint and offline consent withdrawal, J14 invite and authorization denial, shared list and assigned visit, competing offline quantities, explicit conflict resolution, reported payment and subsequent revocation, and J16 narrow viewport checks with doubled type, dark theme and axe. Browser evidence uses emulator identities and fixture data. Hosted fixture operation exposes existing sign-in and excludes registration, Firestore household operations and account erasure. Physical devices and production Firebase authorization are external checks.
