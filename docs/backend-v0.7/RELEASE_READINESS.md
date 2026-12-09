# MeZol 2.0 v0.7 — engineering handoff

See the [9 December release-blocker verification](closure/README.md) for the current paired candidate. This page records the original handoff.

## תקציר מנהלים

**אפשר להתחיל לחבר את הפרונט החדש לשרת המקומי. ההפצה לציבור עדיין חסומה.** היישום, מנוע המחירים, חישובי הקנייה וההרשאות נבדקים יחד דרך חוזים מוגדרים. האינטגרציה משתמשת בשני ענפים מוצמדים. הקוד עלה לביקורת בשתי טיוטות. [טיוטת היישום](https://github.com/MeniViner/mezol/pull/1) · [טיוטת הנתונים](https://github.com/MeniViner/mezol-retailer-prices/pull/11)

בסל הייחוס, 729 השמות הניבו 486 אפשרויות עם כל המחירים הנדרשים. סל מלא עלה ₪111 בחנות אחת, ₪96 בשתיים ו־₪90 בשלוש. בסל נפרד מגוד פארם התאימו מחירי המדף ותנאי שני מבצעים לקובצי המקור. מחיר המדף היה ₪53.60 והאומדן המותנה היה ₪40. הסכום ששולם בקופה עדיין לא נבדק. [דוח האימות](TEST_AND_VALIDATION_REPORT.md)

כל 94 המשימות ו־270 התלויות מופו. חלק מהמשימות דורשות בדיקות פרונט ומכשירים, מידע מסחרי מאומת, מדידת עומס או תקופת תצפית. בבדיקה של הריצה הקיימת אושרו 0 מתוך 28 תצפיות מתוזמנות. שני מנגנוני התזמון המקומיים היו מושהים. [מטריצת הדרישות](REQUIREMENT_COVERAGE.md) · [החסמים והפעולה הנדרשת לכל אחד](REMAINING_BLOCKERS.md)

## Readiness decision

| Decision | Status | Evidence and dependency |
| --- | --- | --- |
| Backend implementation | **Integrated local candidate.** | One server exposes public catalog/prices and authenticated purchasing/account commands. The paired reader owns releases and source provenance. Confirmed payments remain private and immutable. Advanced operators require actual evidence to activate a claim. |
| New frontend integration | **Ready for local development and acceptance testing.** | Import the same-origin SDK, read `openapi.json`, start the paired repositories, and build the synthetic r7/r8/stale releases. The actual backend serves those fixtures. The real source replay and emulators exercise separate acceptance paths. [Start here](INTEGRATION_GUIDE.md) · [HTTP contract](API_CONTRACTS.md) |
| Shared hosted pilot | **Blocked.** | The current Firebase site serves static assets. A public GET to the candidate contract returned HTTP 404. A deployment owner must authorize and verify a same-origin backend, durable state, budgets and a recovery test. |
| National production | **Blocked.** | Six of 33 bounded direct samples were unusable, the physical-store denominator is unknown, a 64-request burst exceeded admission, and the observation/receipt/physical-device gates are open. [Operational measurements](INFRASTRUCTURE_AND_COSTS.md) |

הבדיקה המשולבת העבירה 180 בדיקות יישום, 203 בדיקות מנוע ארצי ו־13 תתי־בדיקות, שבע בדיקות ניטור ו־19 בדיקות אשקלון. מאמת החוזים בדק 91 חילופי HTTP בפועל. באמולטורי ההרשאות נבדקו העברת בעלות, התנגשות בין מלקטים, מחיקה שנקטעה וחידושה בלי לפגוע ברשימה משותפת. [תנאי הבדיקה והתוצאות](TEST_AND_VALIDATION_REPORT.md)

## Revisions and rollout

| Repository | Starting state | Review target |
| --- | --- | --- |
| `MeniViner/mezol` | Published `pilot` at `950466f`. Technical candidate started at `9b6751d` with fourteen additional local commits. | Application branch `codex/mezol-v07-backend` against `pilot`. Tested implementation `81f7c31014893cfc001db9998f6c1cba7007f9d4`. The handoff commit adds the dated report and final measurements. [Application changes](https://github.com/MeniViner/mezol/pull/1/files) · [Head and checks](https://github.com/MeniViner/mezol/pull/1/checks) |
| `MeniViner/mezol-retailer-prices` | Default `main` at `c128614`, national H at `db2669b`. | Branch `codex/mezol-v07-data` at `1547c4b641e7641fb5e201e4da4af35ee98ac2fe` against H. It incorporates the prior #8, #9 and #10 histories and adds regional serving, safer history and bounded manifest reuse. [National PR](https://github.com/MeniViner/mezol-retailer-prices/pull/11) |
| `MeniViner/mezol-ashkelon-feed` | Default `main` at `c72299e`, H at `f901047`. | Existing read-only H passed 19 tests. The regional service needed no new implementation branch for this candidate. [Existing Ashkelon draft](https://github.com/MeniViner/mezol-ashkelon-feed/pull/4) |

## Coverage of the original task list

| Priority | Total | Locally verified backend share | Partial implementation or acceptance | External gate | Frontend/design | Scope decision |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| P0 | 67 | 37 | 21 | 1 | 7 | 1 |
| P1 | 22 | 10 | 12 | 0 | 0 | 0 |
| P2 | 5 | 0 | 4 | 1 | 0 | 0 |

Each partial row names the missing evidence or behavior. Location, club/checkout eligibility, rights and unconfirmed package attributes affect which options can be quoted. Positive local results cover the stated backend responsibility. Product-level release acceptance includes the new frontend. [Task-by-task matrix](REQUIREMENT_COVERAGE.md)

## Engineering report index

- The dated inventory records existing repositories, branches/PRs, pilot state and inherited capabilities. [Current state](CURRENT_STATE.md)
- The architecture separates public releases, deterministic pricing, private storage and offline operation. [Architecture](BACKEND_ARCHITECTURE.md) · [Data contracts](DATA_CONTRACTS.md)
- Work ownership and review evidence identify the integrated changes and their dependencies. [Workstreams](AGENT_WORKSTREAMS.md) · [Execution sequence](EXECUTION_PLAN.md)
- The acceptance report covers the source samples, synthetic journeys, authorization, failure cases and performance conditions. [Validation](TEST_AND_VALIDATION_REPORT.md) · [Security and privacy](SECURITY_AND_PRIVACY.md) · [Costs and limits](INFRASTRUCTURE_AND_COSTS.md)
- The release owner can use the named gates to plan the hosted trial, physical devices, retailer rights, receipts and prospective observations. [Remaining blockers](REMAINING_BLOCKERS.md)
