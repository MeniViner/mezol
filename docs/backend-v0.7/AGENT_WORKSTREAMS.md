# Execution ownership

Three implementation subagents and one integration coordinator ran in the same task. Each worker had its own Git worktree and branch. Existing pilot worktrees and scheduled runs were outside all write leases.

| Owner | Input and owned scope | Integration contract |
| --- | --- | --- |
| National worker | National H `db2669b`, collector/coverage, promotions, shadow branches, Python reader and bounded live source sampling. Ashkelon read and tests only. | Regional catalog, offers and observations tied to the public release. All shopper data remains in the application. |
| Economics worker | Technical app `9b6751d`. Basket optimizer, trusted quote, shopping exceptions, immutable paid visits, fair comparisons and canonical fixture. | Agorot/gram integers, pinned release/approval, expected session revision and idempotent commands. |
| Accounts worker | Technical app `9b6751d`. Owner CAS list/profile state, guest transfer, offline storage, Firestore grants and concurrent shopping. | Independent source lists and drafts, isolated account preferences, explicit conflict decisions, no private records in the feed. |
| Coordinator | App integration branch, ZIP/Notion audit, catalog constraints, Hebrew input, SDK, source context, route evidence, benchmarks, HTTP journeys, release/contract documentation and final review. | Paired app/feed revisions under one release sheet, no production mutations. |

Review included the actual changes relative to each owner's starting SHA and fresh runs of the affected suites after integration. Worker-reported live observations and old reports are distinguished from independently replayed evidence in the validation report. [Test and validation report](TEST_AND_VALIDATION_REPORT.md) · [Integration lock](integration-lock.json)
