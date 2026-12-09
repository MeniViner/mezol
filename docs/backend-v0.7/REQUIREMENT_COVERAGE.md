# Requirement coverage

The [regional expansion](cloud/regional-expansion.md) records current Northflank, guest, storage and retailer evidence. The [original cloud verification](cloud/README.md) and six local classifications from the [earlier closure](closure/README.md#requirement-coverage) remain historical references.

Each row describes the **backend share** of one original task. A locally verified backend share does not close a multi-disciplinary product task. The original nine sprints and all 270 direct dependencies were cross-checked against the connected backlog.

| Priority | All | L | P | X | F | D |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| P0 | 67 | 41 | 17 | 1 | 7 | 1 |
| P1 | 22 | 11 | 11 | 0 | 0 | 0 |
| P2 | 5 | 1 | 3 | 1 | 0 | 0 |

**L** means the stated backend responsibility has a local executable check. **P** means part of the backend or combined acceptance remains open. **X** is an external acceptance gate. **F** is a frontend/design responsibility. **D** is a verified specification/governance artifact. Scope, inherited implementation and remote CI status are documented separately in [the inventory](CURRENT_STATE.md).

## Sprint S00

| Task and original title | Backend responsibility | Status | Evidence and limitation | Dependencies |
| --- | --- | --- | --- | --- |
| MZ-00-01 · איחוד דרישות והקפאת היקף גרסת הליבה | Scope and exclusions | D | v0.7 ZIP and Notion agree on the original 94 tasks. Visual approval is a product gate. [Spec](CURRENT_STATE.md) | — |
| MZ-00-02 · מפת ניווט ומצבי מסך מלאים | Navigation and screen states | F | No server mutation or data source unique to this design task. [Spec](CURRENT_STATE.md) | MZ-00-01 |
| MZ-00-03 · חוזי מידע ומודל הדומיין | Versioned domain model | L | OpenAPI, source-list and purchase CAS types, release and quantity contracts. [API](openapi.json) | MZ-00-01 |
| MZ-00-04 · אימות התאמה לתשתית קיימת — שער בלבד | Fit of national and private backends | P | The existing Northflank origin serves checksummed regional retailer releases with isolated Firebase private state. National field acceptance remains open. [Regional evidence](cloud/regional-expansion.md) | MZ-00-03 |
| MZ-00-05 · Open Design — שפה עיצובית ומערכת רכיבים | Design system | F | Open Design tokens and visual alternatives are owned by design. [Spec](CURRENT_STATE.md) | MZ-00-01, MZ-00-02 |
| MZ-00-06 · אב-טיפוס מלא ואינטראקטיבי ב-Open Design | Prototype construction | F | Prototype interactions and frames are a design deliverable. [Spec](CURRENT_STATE.md) | MZ-00-02, MZ-00-03, MZ-00-05 |
| MZ-00-07 · בדיקות שימושיות ואישור אב-טיפוס | Usability and sign-off | F | Observed usability and prototype approval belong to the design owner. [Spec](CURRENT_STATE.md) | MZ-00-06 |
| MZ-00-08 · תכנון מעבר בטוח לפרונט חדש | Migration and rollback boundary | L | Scoped legacy list preview, guarded import and undo, feature flags and versioned routes. [Migration](../legacy-list-migration.md) | MZ-00-03, MZ-00-04, MZ-00-07 |

## Sprint S01

| Task and original title | Backend responsibility | Status | Evidence and limitation | Dependencies |
| --- | --- | --- | --- | --- |
| MZ-01-01 · שלד אפליקציה חדש ועקבי | Application shell | F | Deep links, navigation, RTL and rendering. [Spec](CURRENT_STATE.md) | MZ-00-07, MZ-00-08 |
| MZ-01-02 · בית תלוי מצב הקנייה | State for home | L | Lists index, independent drafts and purchase session summaries expose the current mode and incomplete estimates. [Lists](../../test/source-lists.test.mjs) | MZ-01-01 |
| MZ-01-03 · ניהול רשימות קבועות ועצמאיות | Source lists and templates | L | source-lists tests cover copy, archive/restore, ordering and separation from receipts. [Lists](../../test/source-lists.test.mjs) | MZ-01-01 |
| MZ-01-04 · קנייה פעילה מתוך רשימה אחת או כמה | Independent multi-list drafts | L | compose-draft pins source revisions, keeps line identities and supports multiple contexts. [Lists](../../test/source-lists.test.mjs) | MZ-01-03 |
| MZ-01-05 · הוספה מהירה ידנית ומטקסט חופשי | Add and preserve needs | L | Local parser bounds and raw text survive private list mutations. Conditional, removal and unresolved reference actions are held before checkout. [Intent](../../test/stored-intents.test.mjs) | MZ-01-03 |
| MZ-01-06 · ייבוא רשימות והעברה מ-Sally | Text/Sally import | L | Text, Sally Copy and decoded legacy records have preview, guarded import and undo. Other source formats need representative samples. [Migration](../legacy-list-migration.md) | MZ-01-05 |
| MZ-01-07 · עורך פריטים וכמויות | Edit item, units, undo | P | List and draft CAS validate units and quantities. UI-wide per-field undo requires consumer integration. [Lists](../../test/source-lists.test.mjs) | MZ-01-04 |
| MZ-01-08 · מניעת כפילויות ברשימה | Duplicate suggestions | L | Explicit source-list merge compares identity, quantity basis and private context. It preserves distinct variants. [Lists](../../test/source-lists.test.mjs) | MZ-01-05, MZ-01-07 |
| MZ-01-09 · קטגוריות וסידור רשימה ויזואלית | Category suggestions and private ordering | L | catalog-profile and catalog-images support the department set. Private list rows retain the shopper’s chosen category. [Catalog](../../test/frontend-contract.test.mjs) | MZ-01-07 |
| MZ-01-10 · שמירה מקומית עמידה ו-Undo | Local durability and undo | P | Owner-specific offline persistence and replay plus server CAS. Full device storage-failure and undo matrix needs physical acceptance. [Offline](TEST_AND_VALIDATION_REPORT.md) | MZ-00-03, MZ-01-04 |
| MZ-01-11 · הצטרפות ראשונית ללא הרשמה | Guest entry | L | Hosted read-only retailer search and baskets support guest browsing. The local guest library and explicit guest-to-account import remain available. [Regional evidence](cloud/regional-expansion.md) | MZ-01-01, MZ-01-10 |
| MZ-01-12 · בדיקות ליבת רשימות ומסע ראשון | First-trip regression | P | Local parsing of 30 needs, duplicate isolation, guest persistence and migration. User task time and phone acceptance remain. [Text](../../sdk/shopping-intent.mjs) | MZ-01-02, MZ-01-03, MZ-01-04, MZ-01-05, MZ-01-06, MZ-01-07, MZ-01-08, MZ-01-09, MZ-01-10, MZ-01-11 |

## Sprint S02

| Task and original title | Backend responsibility | Status | Evidence and limitation | Dependencies |
| --- | --- | --- | --- | --- |
| MZ-02-01 · מודל מוצר: צורך, משפחה, SKU והצעה | Intent, family, SKU, offer | L | resolve_intent separates requirements and approval from scoped offers and package candidates. [Catalog](../../test/frontend-contract.test.mjs) | MZ-00-03, MZ-00-04 |
| MZ-02-02 · חיבור קטלוג ומחירים ל-Data Engine | National catalog integration | P | The pinned Node/Python reader serves publisher-verified regional manifests and current Ashkelon grocery data. Broader retailer onboarding and coverage measurement remain open. [Regional evidence](cloud/regional-expansion.md) | MZ-00-04, MZ-02-01 |
| MZ-02-03 · עץ קטגוריות ומאפייני מוצר | Catalog hierarchy and attributes | P | Thirteen category fallbacks and cautious family inference, with reviewed brand, package contents or named declarations for an exact release and SKU. Broader commercial source coverage is unverified. [Attributes](../../test/catalog-attributes-release.mjs) | MZ-02-01, MZ-01-09 |
| MZ-02-04 · מנוע חיפוש בעברית וברקודים | Hebrew search and barcode | L | Real Ashkelon checks cover Hebrew niqqud normalization, reported package identity, exact and ambiguous barcode, and regional search. [Regional evidence](cloud/regional-expansion.md) | MZ-02-01, MZ-02-02, MZ-02-03 |
| MZ-02-05 · תוצאות חיפוש לפי סוג צורך | Four discovery result types | L | SDK derives open, family, consented familiar and eligible exact candidates from a verified discovery response. [Choices](../../test/shopping-choices.test.mjs) | MZ-02-04 |
| MZ-02-06 · מצבי פריט והגדרת אילוצים | Constraints and choice state | L | Manufacturer, package, fat and tuna-medium constraints expose conflicts/unknowns. Dietary proof remains unavailable for the source. [Catalog](../../test/frontend-contract.test.mjs) | MZ-02-01, MZ-01-07 |
| MZ-02-07 · בירורים קצרים ומרוכזים | Batch clarification | L | Group material unresolved reference, quantity, condition or price decisions. Explicit deferral and flexible choice behave differently. [Choices](../../test/shopping-choices.test.mjs) | MZ-02-03, MZ-02-06 |
| MZ-02-08 · הבנת טקסט והקשרים עם fallback | Deterministic text fallback | L | SDK parser covers quantity, loose weight, pack count, conditions, suggestions and removal without calling AI. [Text](../../sdk/shopping-intent.mjs) | MZ-01-05, MZ-02-04, MZ-02-06, MZ-02-07 |
| MZ-02-09 · תמונות מאומתות וייצוגי קטגוריה | Verified image grants | P | Hash/rights checks and category fallbacks tested. Commercial image corpus and per-package permission remain external. [Images](../../test/catalog-images.test.mjs) | MZ-02-01, MZ-02-03 |
| MZ-02-10 · סריקת ברקוד והקלדה ידנית | Barcode lookups | L | Check digit, missing and conflicting packages, qualified exact hits; manual input and camera use the same public lookup. [Feed](INTEGRATION_GUIDE.md) | MZ-02-04, MZ-02-05 |
| MZ-02-11 · מסך מוצר והשוואת מחיר מקומית | Regional product details and offers | L | Product, image, basket and store-scoped history responses preserve release, basis, source time and missing cells. [E2E](../../test/backend-journey.mjs) | MZ-02-02, MZ-02-05, MZ-02-09 |
| MZ-02-12 · בחירת סניפים ואזורים רלוונטיים | Stores and regions | P | Official source registries resolve four Ashkelon supermarket branches and the existing Good Pharm 048 branch. The nationwide physical-store denominator remains open. [Regional evidence](cloud/regional-expansion.md) | MZ-02-02, MZ-01-11 |
| MZ-02-13 · בדיקות חיפוש, קטלוג וזהות מוצר | Identity and search regressions | L | Reviewed compact postings retain the existing discovery contract. Actual-release replay covers exact package witnesses, ambiguous barcode and mixed complete/partial coverage. [Regional evidence](cloud/regional-expansion.md) | MZ-02-01, MZ-02-04, MZ-02-06, MZ-02-07, MZ-02-08, MZ-02-09, MZ-02-10, MZ-02-11, MZ-02-12 |

## Sprint S03

| Task and original title | Backend responsibility | Status | Evidence and limitation | Dependencies |
| --- | --- | --- | --- | --- |
| MZ-03-01 · שכבת הצעות מחיר ואמינות | Offer provenance and freshness | L | Fresh/aging/unknown, source key/clock, retained flag and coverage reach public cell responses. [E2E](../../test/backend-journey.mjs) | MZ-02-01, MZ-02-02 |
| MZ-03-02 · מנוע התאמת חלופות לפי אילוצים | Constraint-respecting alternatives | L | Ranked regional proposals compare equivalent contents, bounds and explicit constraints. Mixed packages and exact approvals have independent oracle and paired-engine tests; missing package evidence withholds comparison. [Alternatives](../../test/catalog-alternatives-release.mjs) | MZ-02-03, MZ-02-06, MZ-03-01 |
| MZ-03-03 · מנוע כמויות ומחיר ליחידת מידה | Amounts and units | L | Whole packages, gram/kg conversion, half-up line cents, per-unit and surplus checks in serving and optimizer suites. [Basket](../../test/basket-plan.test.mjs) | MZ-03-01, MZ-03-02 |
| MZ-03-04 · השוואת סל מלא לפי סניף | Comparable full basket | L | A real six-need basket has full pricing in both Shufersal branches and Carrefour. Partial stores receive no complete total. Both Shufersal branches complete the 30- and 50-need cases. [Regional evidence](cloud/regional-expansion.md) | MZ-03-01, MZ-03-02, MZ-03-03, MZ-02-12 |
| MZ-03-05 · מנוע פיצול סל דטרמיניסטי | Split optimizer | L | Public deterministic shelf planner verified by exhaustive fixture and randomized small cases. [Oracle](../../test/fixtures/mezol-v07-r7.json) | MZ-03-04 |
| MZ-03-06 · שקלול נוחות, עצירות ומרחק | Convenience and travel | P | Stop limits and noncash preferences are verified. Real travel costs require route data and a permitted provider. [Travel](../../test/travel-metrics.test.mjs) | MZ-03-05, MZ-02-12 |
| MZ-03-07 · מבצעים מאומתים בסיסיים בחישוב סל | Basic promotional pricing | P | Observed Shufersal fixed-total promotions are eligible under the existing exact package evaluator. Unknown terms are withheld. Receipt and point-of-sale acceptance remain open. [Regional evidence](cloud/regional-expansion.md) | MZ-03-01, MZ-03-03, MZ-00-04 |
| MZ-03-08 · מסך תוצאות השוואה ונוחות/פיצול | Home comparison data | L | Single-store options, best feasible split, partial coverage and separate estimates reach v1 responses. [E2E](../../test/backend-journey.mjs) | MZ-03-04, MZ-03-05, MZ-03-06, MZ-03-07, MZ-01-02 |
| MZ-03-09 · מסך תוכנית לפי סניף ועריכה ידנית | Edit assignments and locks | L | Store selection, line locks, a revised allocation and release-pinned private confirmation are testable. [Basket](../../test/basket-plan.test.mjs) | MZ-03-08 |
| MZ-03-10 · הצעות חיסכון וחלופות לאישור | Propose substitutions and saving | L | Release-bound proposals expose per-store differences. Whole-basket recomputation after approval demonstrates where a cheaper line produces a dearer basket. [Alternatives](../../test/catalog-alternatives-release.mjs) | MZ-03-02, MZ-03-03, MZ-03-09 |
| MZ-03-11 · גרסאות מחירונים ותוכנית קנייה מאושרת | Immutable confirmation | L | Requote on confirmation, digest-bound selection, base revision and idempotent retry. r7→r8 triggers review. [Purchase](../../test/purchases.test.mjs) | MZ-03-01, MZ-03-09 |
| MZ-03-12 · כללי חיסכון בר-השוואה והסבר | Comparable savings | L | Shelf/net/paid remain distinct. Full-basket comparisons gated by coverage, receipt adjustment gated by quantity equivalence. [Purchase](../../test/purchases.test.mjs) | MZ-03-04, MZ-03-10, MZ-03-11 |
| MZ-03-13 · בדיקות אופטימיזציה והוגנות סל | Reference economics | L | Witnessed 11100/9600/9000 via serving HTTP. Separate exhaustive oracle exercises 729 assignments. [Oracle](../../test/fixtures/mezol-v07-r7.json) | MZ-03-01, MZ-03-02, MZ-03-03, MZ-03-04, MZ-03-05, MZ-03-06, MZ-03-07, MZ-03-09, MZ-03-11, MZ-03-12 |

## Sprint S04

| Task and original title | Backend responsibility | Status | Evidence and limitation | Dependencies |
| --- | --- | --- | --- | --- |
| MZ-04-01 · פתיחת קנייה והמשך לפי מצב | Open and resume shopping | L | Versioned purchase session and independent draft retrieval. An unpriced list can proceed. [Purchase](../../test/purchases.test.mjs) | MZ-01-04, MZ-03-11 |
| MZ-04-02 · מסך קנייה מותאם לתפעול ביד אחת | One-handed screen | F | Input controls, focus, touch targets and interaction layout. [Spec](CURRENT_STATE.md) | MZ-04-01, MZ-02-09 |
| MZ-04-03 · מצבי פריט, איסוף חלקי ו-Undo | Partial collection and undo | P | Pending collection operations and locked receipts. Device/household end-to-end undo acceptance remains. [Shop](TEST_AND_VALIDATION_REPORT.md) | MZ-04-01, MZ-01-10 |
| MZ-04-04 · עדכון כמויות ומשקל בפועל | Actual count and weighed goods | L | Uses gram integers for purchases, supports partial and excess weighed quantities and distinct original demand. [Shop](TEST_AND_VALIDATION_REPORT.md) | MZ-04-03, MZ-03-03 |
| MZ-04-05 · טיפול בפריט חסר | Missing goods and substitutes | P | Alternative constraints, empty/switch outcomes, private transfer/defer/undo and held paid lines are exercised. Field shopping and concurrent shared substitutions require acceptance. [Alternatives](../../test/catalog-alternatives-release.mjs) | MZ-04-03, MZ-03-02, MZ-03-09 |
| MZ-04-06 · סריקה בהקשר הקנייה והוספה ספונטנית | Shopping-context scan and spontaneous additions | L | Barcode ambiguity, confirmed need, repeat suppression and release-bound scan approval have executable checks. Physical camera behavior is a field check. [Choices](../../test/shopping-choices.test.mjs) | MZ-02-10, MZ-04-03, MZ-04-05 |
| MZ-04-07 · מחיר מדף שונה מהתכנון | Observed shelf change | L | Acknowledged shopping observations have their own estimate and never replace a locked receipt. [Shop](TEST_AND_VALIDATION_REPORT.md) | MZ-04-04, MZ-03-11 |
| MZ-04-08 · חישוב מחדש של יתרת קנייה | Unpaid remainder replanning | L | Closed stores are removed, purchased quantities protected; real-sample partial checkout and replay tests. [Purchase](../../test/purchases.test.mjs) | MZ-04-05, MZ-04-07, MZ-03-07, MZ-03-11 |
| MZ-04-09 · מעבר בין סניפים והבא בתור | Store transitions | L | The next open visit can be chosen from the remaining plan. Confirmation prevents reopening a paid stop. [Purchase](../../test/purchases.test.mjs) | MZ-04-08 |
| MZ-04-10 · סיום סניף וקנייה — סכומים בפועל מול אומדן | Paid vs estimated checkout | L | Known payment, missing payment and amount estimated at confirmation have distinct totals. [E2E](../../test/backend-journey.mjs) | MZ-04-03, MZ-04-09, MZ-03-12 |
| MZ-04-11 · סיכום קנייה והעברת פריטים שנותרו | Remainder disposition and history | L | Explicit shared remainders transfer idempotently after receipt review. Prior completed payments stay sealed. [Shopping](../../test/shared-visit-emulator.mjs) | MZ-04-10, MZ-01-03 |
| MZ-04-12 · Offline First לקנייה בפועל | Offline shopping | P | Durable local outbox and owner/revision boundaries. Physical simultaneous offline sessions and interrupted storage need device evidence. [Offline](TEST_AND_VALIDATION_REPORT.md) | MZ-01-10, MZ-02-09, MZ-03-11, MZ-04-03 |
| MZ-04-13 · מחלקות מותאמות לסניף ופעולות מהירות | Store departments | L | Reversible manual branch ordering and private suggestions are executable. Shelf mapping remains external. [Signals](../../sdk/shopping-signals.mjs) | MZ-04-02, MZ-02-12 |
| MZ-04-14 · בדיקות מסעות Shopping Mode | Shopping journey tests | P | Synthetic full HTTP route, source replay and local integration. Physical store, device and receipt checks remain. [E2E](../../test/backend-journey.mjs) | MZ-04-01, MZ-04-02, MZ-04-03, MZ-04-04, MZ-04-05, MZ-04-06, MZ-04-07, MZ-04-08, MZ-04-09, MZ-04-10, MZ-04-11, MZ-04-12, MZ-04-13 |

## Sprint S05

| Task and original title | Backend responsibility | Status | Evidence and limitation | Dependencies |
| --- | --- | --- | --- | --- |
| MZ-05-01 · שילוב UI, Intelligence ו-Data Engine | End-to-end integration | P | Hosted SDK/OpenAPI passed scoped browser end-to-end tests against Render and Firebase with a synthetic catalog. Frontend product wiring is outside this backend work. [Cloud](cloud/README.md) | MZ-01-12, MZ-02-13, MZ-03-13, MZ-04-14 |
| MZ-05-02 · נגישות, RTL והתאמה למכשירים | Accessibility and RTL | F | Screen reader, targets, responsive layouts and visual interaction require the separately developed frontend. [Spec](CURRENT_STATE.md) | MZ-00-05, MZ-01-01, MZ-04-02 |
| MZ-05-03 · מצבי ריק, טעינה ושגיאה אחידים | Machine-readable states | L | Public failures, explicit release reviews and source context; offline SDK marks a cached result and its saved time. [SDK](../../sdk/client.mjs) | MZ-00-02, MZ-01-01, MZ-05-01 |
| MZ-05-04 · פרטיות, אבטחה והפרדת מידע | Privacy and access controls | P | The integration keeps an exact CORS origin, admits credentialless catalog reads and requires verified Firebase QA identities for private routes. Access controls and revision conflicts are tested. [Regional evidence](cloud/regional-expansion.md) | MZ-00-03, MZ-01-10, MZ-05-01 |
| MZ-05-05 · עמידות לשירותים חיצוניים ומכסות | External outage and quotas | L | Bounded requests/timeouts, STOP, recovery, safe unknown values and offline text fallback. [Budget](SECURITY_AND_PRIVACY.md) | MZ-05-01, MZ-04-12 |
| MZ-05-06 · מדידות ביצועים במכשירים אמיתיים | Device performance acceptance | X | Local response/CPU/RSS and burst measured. Run the new frontend on physical target devices with target network conditions. [Performance](INFRASTRUCTURE_AND_COSTS.md) | MZ-05-01, MZ-05-03 |
| MZ-05-07 · E2E משולב, רגרסיה ושער שחרור | Release acceptance | P | Regional release, API and frontend integration have independent CI, plus hosted data and rollback checks. The Good Pharm 970 shadow and field acceptance retain their separate gates. [Regional evidence](cloud/regional-expansion.md) | MZ-05-01, MZ-05-02, MZ-05-03, MZ-05-04, MZ-05-05, MZ-05-06 |

## Sprint S06

| Task and original title | Backend responsibility | Status | Evidence and limitation | Dependencies |
| --- | --- | --- | --- | --- |
| MZ-06-01 · הרשמה ומעבר מאורח לחשבון קבוע | Guest migration and identity | P | Guests can browse live retailer releases before sign-in. Explicit guest import and the existing Firebase authentication are available to the integration cohort. Broader accounts and physical acceptance remain gated. [Regional evidence](cloud/regional-expansion.md) | MZ-01-10, MZ-01-11, MZ-05-04 |
| MZ-06-02 · פרופיל אישי ומרכז הגדרות | Private profile | L | Owner-scoped profile commands and explicit consents. [Account](API_CONTRACTS.md) | MZ-06-01, MZ-02-12 |
| MZ-06-03 · העדפות מוצרים ואילוצים אישיים | Explicit preferences | L | Private hard/flexible preference data, identifiable source and shopper approval. [Account](API_CONTRACTS.md) | MZ-02-06, MZ-06-02 |
| MZ-06-04 · סופרים מועדפים והקשר קנייה אישי | Preferred stores and context | L | Private exclusions, reviewed one-trip exceptions, opt-in and explicit store preferences exercised. [Choices](../../test/shopping-choices.test.mjs) | MZ-02-12, MZ-06-02 |
| MZ-06-05 · ניהול מועדוני לקוחות וזכאות | Loyalty memberships | P | Private memberships, trusted per-store promotion terms and explicit unknown eligibility. Live club/qualifying-basket proof remains. [Promotion](../../lib/checkout-prices.mjs) | MZ-06-02, MZ-03-07 |
| MZ-06-06 · למידה בהסכמה ומשוב על הצעות | Consented learning and feedback | L | Consent gates suggestions, feedback and learning reset. A suggestion cannot set a mandatory constraint silently. [Account](API_CONTRACTS.md) | MZ-06-03, MZ-04-11 |
| MZ-06-07 · מוצרים קבועים והשלמת רשימה חוזרת | Repeat shopping | P | Private history and explicit recurring suggestions. Human time target awaits trials. [Account](API_CONTRACTS.md) | MZ-06-06, MZ-04-11 |
| MZ-06-08 · משק בית והרשאות חברים | Membership and roles | L | Emulator exercises restricted/household grants, invitation generation, revocation, two-party succession, and blocking the last owner from leaving. Physical acceptance tracked in MZ-06-12. [Lifecycle](../../test/account-lifecycle-emulator.mjs) | MZ-06-01, MZ-05-04 |
| MZ-06-09 · סנכרון רשימות ואירועים בין מכשירים | Cross-device changes | P | Separate Firestore records and bounded atomic document blocks supersede the 128 KiB QA fixture. Existing household grants and member concurrency remain covered by the Firebase emulator. [Regional evidence](cloud/regional-expansion.md) | MZ-01-10, MZ-06-01, MZ-06-08 |
| MZ-06-10 · קנייה משותפת וקניות מקבילות | Concurrent collectors | L | Two authenticated collectors reconcile absolute counts, separately assigned visits, immutable operations and sealed payments. Shared outcomes retain their household scope. [Sharing](../../test/shared-visit-emulator.mjs) | MZ-04-03, MZ-04-09, MZ-06-08, MZ-06-09 |
| MZ-06-11 · בקרות פרטיות וייצוא מידע אישי | Privacy export and deletion | L | Explicit export scopes, opt-in/reset, private-data erasure and resumable identity closure work in the emulator. Ownership transfer protects shared records; backup retention and physical validation remain operator gates. [Lifecycle](../../test/account-lifecycle-emulator.mjs) | MZ-06-01, MZ-06-06, MZ-06-08, MZ-06-09 |
| MZ-06-12 · בדיקות חשבון, למידה ושיתוף | Account acceptance | P | Separate QA actors exercise account isolation in the Northflank profile. Membership and destructive recovery remain emulator or field checks. [Regional evidence](cloud/regional-expansion.md) | MZ-06-01, MZ-06-02, MZ-06-03, MZ-06-04, MZ-06-05, MZ-06-06, MZ-06-07, MZ-06-08, MZ-06-09, MZ-06-10, MZ-06-11 |

## Sprint S07

| Task and original title | Backend responsibility | Status | Evidence and limitation | Dependencies |
| --- | --- | --- | --- | --- |
| MZ-07-01 · חיבור תנאי מבצעים מלאים | Ingest complete promotion terms | P | Direct PromoFull records retain provenance, eligibility and unknown conditions. Checkout and broader club or basket terms require source validation. [Regional evidence](cloud/regional-expansion.md) | MZ-00-04, MZ-03-07, MZ-06-05 |
| MZ-07-02 · אופטימיזציה עם מבצעים מורכבים | Complex offers | P | Quantity groups, exact multi-SKU bundles, second packages, fixed thresholds, validity, caps and exclusive combinations tested, including 19,440 oracle assignments. Actual POS campaign evidence remains pending. [Bundles](../../lib/basket-terms.schema.json) | MZ-07-01, MZ-03-05, MZ-06-05 |
| MZ-07-03 · מבצעים במהלך Shopping Mode | Offers after collection changes | P | Partial picks recompute the current open cart, disclose missing qualifying packages, support explicit transfer or continuing without a discount, and preserve sealed payments. Real checkout validation remains. [Bundles](../../lib/basket-terms.schema.json) | MZ-07-02, MZ-04-08 |
| MZ-07-04 · היסטוריית מחיר במסך מוצר | Product price history | L | The Ashkelon release preserves observed, store-scoped PriceFull transitions. Listing additions and removals are represented separately from price updates. [Regional evidence](cloud/regional-expansion.md) | MZ-00-04, MZ-02-11 |
| MZ-07-05 · היסטוריית קניות אישית והחזרה לרשימה | Purchase history and restoration | L | Private completed purchase state and explicitly new restored context; original receipt stays immutable. [Shop](TEST_AND_VALIDATION_REPORT.md) | MZ-04-11, MZ-06-01, MZ-06-09 |
| MZ-07-06 · הצעות מבצעים רלוונטיות והתראות | Relevant notifications | P | Consent-aware in-app offer signals with expiry/dedup. Push permissions, delivery and end-user relevance require independent validation. [Signals](../../sdk/shopping-signals.mjs) | MZ-07-01, MZ-07-04, MZ-06-04, MZ-06-06 |
| MZ-07-07 · קלט קולי ושפה טבעית בתוך הרשימה | Voice/text interpretation boundary | L | Confirmed dictated text uses the same deterministic editable preview as typed input; voice capture is device-owned. [Text](../../sdk/shopping-intent.mjs) | MZ-02-08, MZ-06-03 |
| MZ-07-08 · קנייה מותנית במבצע או בהעדפה | Conditional needs | L | Raw condition persists separately; eligibility evaluates true/false/unknown. A proposal cannot authorize an extra item. [Signals](../../sdk/shopping-signals.mjs) | MZ-02-08, MZ-07-02 |
| MZ-07-09 · הסברים והצעות אישיות מתוך חישוב מאומת | Personalized explanations | P | Computed shelf, stop, promotion and paid numbers remain distinct. Full consumer journeys with personalized explanation need acceptance. [Basket](../../test/basket-plan.test.mjs) | MZ-03-12, MZ-06-06, MZ-07-02, MZ-07-05 |
| MZ-07-10 · בדיקות מבצעים, היסטוריה והתאמה | Intelligence integration tests | P | Actual regional release checks cover promotion eligibility, observed history and missing price cells. Notifications and live checkout still require external acceptance. [Regional evidence](cloud/regional-expansion.md) | MZ-07-01, MZ-07-02, MZ-07-03, MZ-07-04, MZ-07-05, MZ-07-06, MZ-07-07, MZ-07-08, MZ-07-09 |

## Sprint S08

| Task and original title | Backend responsibility | Status | Evidence and limitation | Dependencies |
| --- | --- | --- | --- | --- |
| MZ-08-01 · סדר מחלקות נלמד לפי סניף | Opt-in learned department order | L | Opt-in learned order has review, manual fallback and undo. Field relevance remains open. [Signals](../../sdk/shopping-signals.mjs) | MZ-04-13, MZ-06-06 |
| MZ-08-02 · שקלול מסלול נסיעה מתקדם | Licensed travel and detour | P | Ordered zone/stop observations with evidence/expiry, round-trip cost and time preferences implemented. Real routing source, target accuracy and permissions remain. [Travel](../../test/travel-metrics.test.mjs) | MZ-03-06, MZ-06-04 |
| MZ-08-03 · ייעול חיפוש, תמונות ומנוע הסל בקנה מידה ארצי | Scale efficiency | P | The regional reader verifies immutable region ZIPs on first access and retains bounded indexes and shards. Hosted latency and error measurements cover 6, 30 and 50 needs. National load remains unverified. [Regional evidence](cloud/regional-expansion.md) | MZ-05-06, MZ-07-10 |
| MZ-08-04 · מדדי ערך ושימושיות לאורך זמן | Longitudinal metrics | P | Local opt-in aggregate counters. No longitudinal usage or user-benefit measurements yet. [Metrics](../../sdk/journey-metrics.mjs) | MZ-05-06, MZ-06-07, MZ-07-10 |
| MZ-08-05 · QA משולב ושיפור סופי לפני הרחבה | Final expansion gate | X | Regional Northflank acceptance runs independently of the scheduled shadow. Broader release requires consented field use, checkout verification and release-owner approval. [Regional evidence](cloud/regional-expansion.md) | MZ-06-12, MZ-07-10, MZ-08-01, MZ-08-02, MZ-08-03, MZ-08-04 |
