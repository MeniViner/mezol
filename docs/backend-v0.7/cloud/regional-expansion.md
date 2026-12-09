# Regional retailer integration

Northflank serves the Node/Python backend at the existing integration HTTPS origin. A public guest can search the catalog and compare retailer prices. Private list, account and purchase routes require a named Firebase account from the current integration cohort. The deployed candidate reports runtime revision `5238dbc05e732942e6b783e6d31c4928cf159540`. [Health](https://p01--mezol-retailer-api--2h52f6452ygr.code.run/healthz) · [OpenAPI 3.1](https://p01--mezol-retailer-api--2h52f6452ygr.code.run/api/contract/v1/openapi.json) · [Image build](https://github.com/MeniViner/mezol/actions/runs/48314687821)

```mermaid
flowchart LR
  Portals["Official retailer data"] --> Actions["GitHub Actions validation and compilation"]
  Actions --> Gate["Cloudflare Worker and Durable Object release pointer"]
  Gate <--> R2["Private R2 Standard regional bundles"]
  Browser["Frontend guest or signed-in user"] --> API["Northflank Node API with Python serving reader"]
  API --> Gate
  API --> Firebase["Existing me-zol Firebase Auth and Firestore"]
  Shadow["Good Pharm 970 shadow job"] --> Journal["Existing private checkpoint repository"]
```

GitHub Actions stages checksummed regions and commits the pointer after R2 verification. The API polls the manifest every three minutes, pins each request to a release, and opens only the regions selected by the operation. Immutable archive storage and a bounded shard cache preserve rollback. The per-region limit is 24 MB, the release limit is eight regions and 64 MB, and the API uses at most 128 MB of local region archive space. Expired regions fail closed at their original 48-hour freshness boundary. The Worker handles release access and integrity. Shared HTTP caching is disabled for shopper requests. [Regional publisher and provenance](https://github.com/MeniViner/mezol-retailer-prices/pull/13)

## 9 December 2026 acceptance

The measured manifest was `18e0b315a7a07a88d8a15e8b87dd0ab09d1464e981f1f46f577efdaf1e0b6249`. The Ashkelon archive was `7d123e2a8c9802f5230cb52cae72cd19422a9af2d833763f5ade73952970c6c7`, with 20,984,246 bytes and 33,176 current price observations. The archive contains 6,097 parsed promotion records and 936 observed listing or row transitions. Unsupported offer conditions remain ineligible for automatic application. Rollback switched to the previous Good Pharm-only manifest and restored the two-region release through the protected GitHub workflow. [Rollback](https://github.com/MeniViner/mezol-retailer-prices/actions/runs/48314716006) · [Restore](https://github.com/MeniViner/mezol-retailer-prices/actions/runs/48314884837)

| Region | Physical branch | Current prices | PriceFull issued in Israel |
| --- | --- | ---: | --- |
| Ashkelon | Shufersal Deal Barnea 014 | 7,438 | 9 Dec 03:00 |
| Ashkelon | Shufersal Deal Remez 181 | 8,175 | 9 Dec 03:00 |
| Ashkelon | Carrefour Hyper Ashkelon North 004 | 11,921 | 9 Dec 05:10:18 |
| Ashkelon | Shuk HaYir Ashkelon North 005 | 5,642 | 9 Dec 05:04:17 |
| Ness Ziona | Good Pharm 048 | See the separately versioned region | 9 Dec 04:03:10 |

The hosted six-need, two-unit shelf basket was ₪274.80 at both Shufersal branches and ₪260.00 at Carrefour. The 30- and 50-need baskets were complete at both Shufersal branches. The partial stores had null complete totals. Hebrew search returned identical results with and without niqqud. Barcode `05000159567350` matched one 300 g Maltesers package and `07290112494221` returned two candidates. Shufersal's two-package Knoppers offer returned ₪34.00 eligible estimated total for ₪39.80 shelf value. The Shuk HaYir history check surfaced an observed listing addition at ₪15.90.

| Needs | Complete stores | Warm p95 C1 | Warm p95 C4 | First request C4 series |
| --- | ---: | ---: | ---: | ---: |
| 6 | 3 | 77 ms | 196 ms | 7,251 ms |
| 30 | 2 | 131 ms | 300 ms | 3,503 ms |
| 50 | 2 | 227 ms | 766 ms | 2,703 ms |

The 72 measured warm requests succeeded. C4 used 16 requests per case and C1 used eight. The six-need request included all four Ashkelon stores. The two larger latency cases scoped to Shufersal, and separate smoke requests verified partial results across all four branches. The first six-need request spent 5,590 ms on the cold region and 1,294 ms loading or decoding shards. The 30- and 50-need first requests reused the archive and populated previously unseen basket rows. The one-line, two-unit Good Pharm request measured 99 ms p95 through the new guest flow at C4 over 32 requests. The previous restricted authenticated flow measured 1,499 ms p95 for the same operation. Profiling isolated repeated strict shard decode and large catalog/promotion loads. Bounded scoped records and sharded promotion lookups remove repeat decode. A 50-need C4 p95 above 500 ms and cold loads remain performance gates.

Northflank reported 0.056 of 0.1 vCPU and 164 of 256 MB following the hosted load. The original Spark project's billing is disabled. After a Northflank pod replacement, the owner retrieved three saved lists totaling 776,262 bytes of API response data. An unrelated QA account received 404 for each list before and after replacement. Guest private reads returned 401. The hosted contract advertises 12 public catalog operations and 52 bearer-protected private methods. It retains v1 request envelopes, integer agorot, release IDs, null incomplete totals and existing private revision semantics. [Storage and frontend handoff](guest-and-private.md)

## Publication status

Ashkelon was seeded from fresh checksum-verified direct retailer files. The runner's Carrefour TCP connection timed out in successive dispatches. The workflow retains the last verified regional price baseline and can publish healthy Ness Ziona updates separately while surfacing the Ashkelon failure. Direct automated Ashkelon refresh, the first scheduled event, broader regional coverage, point-of-sale and receipt reconciliation, field acceptance and opening private access beyond the isolated cohort remain open. The existing Good Pharm 970 state and schedule are independent. [Publication runs](https://github.com/MeniViner/mezol-retailer-prices/actions/workflows/retailer-cloud-release.yml) · [Shadow runs](https://github.com/MeniViner/mezol-retailer-prices/actions/workflows/shadow-goodpharm.yml)

The frontend candidate uses the versioned SDK in public API mode, pins the integration origin, and obtains private Firebase ID tokens only for supported accounts. The candidate stacks application PRs #1, #2, #3 and #4 and pins the retailer reader incorporating #11 and #12. Firebase Hosting serves its existing production build while the candidate remains in a draft PR. [Frontend candidate](https://github.com/MeniViner/mezol/pull/5)
