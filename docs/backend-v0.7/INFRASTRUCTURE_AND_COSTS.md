# Infrastructure, capacity and cost

The candidate can serve the new frontend locally with a Node process, a pinned Python reader and a verified regional release. The first deployment decision is where to run that pair and its durable private store. The local tests reached the public API's 2,000-cell limit. They also rejected most of a 64-request burst. Production capacity, a paid bill and a physical-device service level remain unverified.

## Observed national workload on 9 December 2026

| Boundary | Measurement | Interpretation |
| --- | --- | --- |
| Published national feed | 2,279 unique store keys, 343,528,926 bytes of compressed branch files plus 682,791 bytes of indexes. Those indexes declared 14,226,556 records. | These are measurements of the legacy published representation. The size and object count of a nationally normalized historical serving release remain unknown. |
| Directory and acquisition | 2,255 of 2,455 directory entries matched a published key or verified alias (91.85%). One bounded PriceFull sample per configured source accepted 27 of 33 sources, 141,283 rows over 102 requests and 13,575,863 bytes. | The directory, configured sources and official retailer roster have different denominators. Unique physical branches across Israel remain unverified. |
| Change rate | Across about 27 hours 1,870 of 2,278 common normalized branch hashes changed (82.1%), one key appeared. | Branch hashes include timestamps, metadata and source references. A shelf-price change rate for the country cannot be derived from these hashes. |
| Good Pharm, branch 970 | Fresh acquisition of 3,255 price rows used 2 requests and 486,907 bytes. Local indexing took 0.709 s. The release contained 764 logical objects totaling 3,583,551 bytes. Independent XML agreed on two packages at ₪20. | One store and snapshot. Source parity confirms the quoted shelf price, while paid price and stock remain unknown. |
| Good Pharm, branch 48 | 22 files across two source dates, 26 requests, 2,530,339 bytes and 30.2 s. Local publication uploaded 4,170,347 bytes. Observed 190 price events, including 108 first observations, 79 removals and 3 metadata changes, and 51 promotion events. | Zero same-identity shelf-price changes were observed in this two-day sample. A repeat produced 22 HTTP 304s, 1,342,087 transferred bytes including listings, zero uploads and zero new events. |

The default national workflow schedules two daily opportunities at 05:37 and 09:46 Israel time. A completed scheduled legacy run took 9 min 23 s end to end, 37 successful jobs and 42 min 30 s summed job time. Its Pages artifact was 343,439,194 bytes with one-day retention. Sixty comparable runs in 30 days would use 2,550 runner minutes before per-job rounding and upload 20.61 GB of Pages artifacts over the month. The integration branch has commented schedules. The Good Pharm pilot has its separate release gate. [Measured workflow](https://github.com/MeniViner/mezol-retailer-prices/actions/runs/48146444668) · [Production schedule at the measured revision](https://github.com/MeniViner/mezol-retailer-prices/blob/c128614d34e2b805ddf183d46f5eb056b11d2d3d/.github/workflows/retailers.yml) · [National registry](https://meniviner.github.io/mezol-ashkelon-feed/national-directory.json)

## Measured serving paths

Apple M5 with 24 GiB RAM, Darwin 27.2 arm64, Node 26.7.0 and Python 3.12.13. Each HTTP run started a new Node server, subprocess and private scratch directory. Measurements include localhost HTTP, body parsing, the release check, Python work and gzip/JSON handling. They use the operating system's existing filesystem cache and one local namespace. Mobile networks, CDN, managed Redis and object storage were outside this test.

| Measurement | Retailer snapshot replay, one line × one store | Synthetic release, 50 lines × 40 stores |
| --- | ---: | ---: |
| Cold first request | 177.62 ms | 117.43 ms |
| 80 sequential requests, warm median / p95 | 8.24 / 17.42 ms | 39.35 / 49.93 ms |
| JSON request / gzipped HTTP body | 184 / 645 B | 4,654 / 47,640 B |
| Data shards read by first basket | 2 objects / 2,231 B | 44 objects / 86,704 B |
| Warm responses with zero additional shard reads | 80 of 80 | 80 of 80 |
| Concurrent burst, HTTP 200 / 503 | 9 / 55 | 8 / 56 |
| First request after overload | 200 | 200 |
| Node / reader resident set after the run | 69,456 / 34,208 KiB | 228,656 / 54,048 KiB |
| Node / reader accumulated CPU time | 0.16 / 0.68 s | 0.96 / 2.51 s |

The replay used branch 970 release `471dd901b35e27a4d30b667af62a6362072f6df1e0c7c3d40d4ce3ffda3021fc`, a local replica of 758 logical objects / 2,446,727 bytes. At the explicit evaluation time 2026-12-08 00:30 UTC its source price was 22.444 h old. Two packages cost 2,000 agorot. The newer branch-970 acquisition in the national table generated a separate release. Regional search on that newer release took 21.147 ms cold and 2.866 ms warm median over seven Python reader trials. A region-scoped barcode took 15.011 / 0.161 ms. These figures exclude HTTP.

The wider test generated 500 synthetic SKUs and 40 stores with 18,823 priced cells. Local assembly and publication took 1.696 s wall / 1.659 s CPU, yielding 494 logical objects / 540,176 bytes. It checked every quoted cell against its generating formula, including 118 missing prices, two distinct search pages and a scoped barcode. The HTTP sequence incurred 225 object GET attempts and delivered 6,350,919 origin bytes, including control records. A separate 50-line × 12-store, three-stop planning calculation ran a median of 3.66 ms and p95 4.96 ms across 30 warm runs. [Width workload](../../scripts/benchmark-regional-width.py) · [HTTP measurement](../../scripts/measure-serving.mjs) · [Planning measurement](../../test/benchmark-shopping-v07.mjs)

The adapter verifies the current pointer and release manifest on every request. For the narrow legacy replay those two records occupy 104,523 bytes together, even when every product shard is warm. `Server-Timing` covers shards read for the dispatched operation. The namespace ledger covers all object GETs and bytes. Warm browser, CDN, reader and OS cache hit rates are distinct. Browser catalog fallback only serves an explicitly pinned version. The dynamic endpoint returns `no-store`. [Serving bridge](../../serving/bridge.py) · [Release reader](https://github.com/MeniViner/mezol-retailer-prices/blob/2a22d9b91ab94f580ecb622777b7d85aa1112b75/object_storage/releases.py)

## Thirty-day scenarios

Every row assumes the same set of daily active users returns for 30 days. Currency is USD before taxes. Prices were checked on 9 December 2026. Existing account usage can consume any free allowance. No deployment, invoiced traffic or target region was available.

**Public origin.** Two modeled publications per day, 16 retained versions, 344,211,717 bytes and 2,313 objects per initial legacy-sized release. Assign 83% changed blobs per publication as a stress assumption. The existing conservative forecast yields a 4,671,390,263-byte peak, 117,604 Class A attempts and 277,620 operational Class B attempts in 30 days. Each shopper requests one narrow basket per day. Two control reads always reach storage. Three more reads occur on a cold reader. The range uses 20% through 100% cold reads. The 20% rate is an assumption. [Forecast implementation](https://github.com/MeniViner/mezol-retailer-prices/blob/2a22d9b91ab94f580ecb622777b7d85aa1112b75/object_storage/forecast.py)

**Application and household.** Assume six Node requests per daily user including the public basket, one vCPU and 0.5 GiB per instance, 0.1–0.3 billed instance seconds per request, no overlapping requests or minimum instances. Model eight Firestore document reads and three writes per user/day. Assume ten billable private Redis commands per user/day and one region, a 32 KiB private record and an 8 KiB Firestore footprint per distinct user. These private workloads are scenarios. A shared checkout can change multiple documents and rules can incur extra reads. The account ledger and Firestore household are separate stores. [Cloud Run unit prices, Iowa](https://cloud.google.com/run/pricing) · [Firestore Standard prices, Iowa](https://cloud.google.com/firestore/pricing) · [Redis rates](https://upstash.com/pricing/redis)

| Daily users | R2 GETs/month, including publication | R2 Standard | Cloud Run requests / compute range | Firestore reads / writes per day · operations charge | Redis commands/month · PAYG command charge |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 285,420–292,620 | $0 | 18,000 · $0 | 800 / 300 · $0 | 30,000 · $0.06 |
| 1,000 | 355,620–427,620 | $0 | 180,000 · $0 | 8,000 / 3,000 · $0 | 300,000 · $0.60 |
| 10,000 | 1,057,620–1,777,620 | $0 | 1.8M · $0–8.64 | 80,000 / 30,000 · $0.54 | 3M · $6.00 |
| 100,000 | 8,077,620–15,277,620 | $0–2.16 | 18M · $46.63–137.53 | 800,000 / 300,000 · $14.31 | 30M · $60.00 |

- R2 Standard includes 10 GB-month, 1M Class A and 10M Class B per month. Extra A/B requests cost $4.50/$0.36 per million respectively with provider unit rounding. Egress is free. Storage is $0.015/GB-month for December 2026 pay-as-you-go. The announced $0.0185 rate starts 1 January 2027 for new subscriptions and 15 March for existing ones. The national normalized release and its retention must be measured before these figures can support a budget. [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/)
- Cloud Run request billing in the illustrative Iowa region includes 180,000 vCPU-seconds, 360,000 GiB-seconds and 2M requests/month, with excess rates of $0.000024/vCPU-s, $0.0000025/GiB-s and $0.40/M requests. Startup, workload overlap, the actual location, logging, builds, image storage, egress and backing storage can change the bill. Confirm data residency and latency before selecting a region. [Cloud Run pricing](https://cloud.google.com/run/pricing)
- Firestore Standard gives one database per project a daily allowance of 50,000 reads and 20,000 writes and deletes each, with 1 GiB storage and 10 GiB monthly outbound. The estimates use $0.03/100k excess reads and $0.09/100k excess writes in Iowa. At 100k daily users, just 1 KiB returned per document read would deliver 22.89 GiB/month. Transfer, indexes, growing history, authentication products, backup, restore and PITR add separate exposure. [Firestore quotas](https://firebase.google.com/docs/firestore/quotas) · [Firestore pricing](https://cloud.google.com/firestore/pricing)
- Upstash's separate free Redis plan allows 250 MB, 500,000 commands/month and 10 GB transfer. PAYG charges from the first billable command and $0.25/GB of total stored data per replica. At 10k and 100k users the assumed private data occupies about 328 MB and 3.28 GB before metadata. Additional PAYG bandwidth over 200 GB/month costs $0.03/GB. A private compare-and-set can send both previous and new ledger documents. Measure bytes as well as command counts before using a managed instance. [Upstash Redis pricing](https://upstash.com/pricing/redis)
- At 100k users, one compressed response/day gives 1.935 GB/month for the measured narrow basket or 142.92 GB/month for the wide basket, before headers, retries, images, search or private APIs. Firebase Hosting documents 10 GB free transfer/month and $0.15 per excess GB on Blaze. On that tariff the wide responses alone would be about $19.94 in excess transfer if billed through Hosting. R2's free egress applies to R2 itself. [Hosting transfer pricing](https://firebase.google.com/docs/hosting/usage-quotas-pricing)

## Deployment choices and admission

1. **Keep the current pilot local.** Keep the public collector and publisher separate from the Node process. Retain the legacy Pages feed and run the new engine against a verified replica with separate quota state. Pages fits existing static artifacts, has a 1 GB published-site ceiling, a soft 100 GB/month transfer limit and excludes use as free hosting for commercial SaaS or transaction sites. Standard GitHub-hosted runners in public repositories are free. Larger runners and artifact/cache retention have separate billing rules. [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) · [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
2. **For an authorized small pilot,** use one persistent Node/Python host, an atomic verified release snapshot, TLS at the same origin, one file-store writer on a durable private volume, separate encrypted backups and the existing Firebase household rules. This path reuses the locally exercised interfaces. Verify restore, guarded rollback and measured headroom on that host before admitting shoppers. [Backup and recovery](SECURITY_AND_PRIVACY.md)
3. **For a scaled deployment,** price a stateless container behind an approved same-origin route, with the existing transactional Redis-compatible adapter for private sessions, existing Firestore for households, and a shared verified public release. Firebase Hosting can rewrite to Cloud Run on a billing-enabled project. Cloud Run's writable filesystem is ephemeral. The current Python bridge accepts a local namespace or release directory. The national publisher has an opt-in S3-compatible backend. A managed origin requires an authenticated release-replication or verified reader integration and cross-instance shared budgets. Configure timeouts, maximum instances, app/edge quotas, least privilege and recovery before deployment. [Hosting integration](https://firebase.google.com/docs/hosting/cloud-run) · [Container filesystem](https://docs.cloud.google.com/run/docs/container-contract) · [National storage operator guide](https://github.com/MeniViner/mezol-retailer-prices/blob/2a22d9b91ab94f580ecb622777b7d85aa1112b75/docs/object-storage.md)

**Operational capacity is smaller than provider free tiers.** D's ceilings per shadow namespace are 5,000,000,000 stored bytes, 300,000 A attempts, 3M B attempts and 1M serving GETs in a rolling window of up to 32 UTC days. The model's 4.67 GB stress peak consumes 93.4% of that storage ceiling. At 10k daily users the narrow-basket model needs 832,000–1,600,000 serving reads in 32 days. At 100k it exceeds the serving cap even with warmed readers. Forecast operations for the full request mix, include pointer, manifest, failed attempts and restore traffic, and keep raw public storage credentials off clients. Review at 70% projected use, monitor the 80% warning and stop admission at the hard cap. Provider budgets and telemetry cover other clients, buckets and account billing separately. [Quota implementation](https://github.com/MeniViner/mezol-retailer-prices/blob/2a22d9b91ab94f580ecb622777b7d85aa1112b75/object_storage/budget.py)

The national candidate caps a collection run at 8,300 requests, 1.5 GB transfer and 52 minutes. It has per-source/per-host pacing and bounded retries. The API accepts 12,000-byte public bodies, up to eight regions, 50 lines, 64 stores and 2,000 cells. Its reader queues eight calls and resets on a seven-second deadline. The API defaults to 240 requests per connected peer in a one-minute window per process. Preserve the trusted transport-peer model when installing a reverse proxy. Correlate 429/503 counts, p95, object/response bytes, ledger usage and source-age distributions through operator-only aggregate monitoring. Upstream rate limits must apply across instances. In an incident freeze publications, preserve the known-good release, restart the application with `MEZOL_SERVING_STOP=1` to pause reader-backed requests, or use the namespace's `STOP` file for immediate object admission shutdown. Clear an incident stop only after validating state, quota and recovered service. [Collector limits](https://github.com/MeniViner/mezol-retailer-prices/blob/2a22d9b91ab94f580ecb622777b7d85aa1112b75/docs/reliability.md) · [API admission](../../lib/request-budget.mjs)

**Release acceptance.** Measure the actual normalized countrywide artifact and 14 days of churn. Exercise the selected host at the intended pilot mix, cold starts and concurrency. The proposed backend gate is basket p95 below 500 ms with fewer than 1% failures under that representative load, projected usage at most 70% of assigned capacity and an independently timed rollback under five minutes. Repeat on two physical devices with realistic network and cache conditions for the separate 100 ms local-feedback and three-second loaded-basket product targets. Validate provider invoices/counters, backup recovery, permissions, source rights and per-store receipt parity. The 64-request burst in this report falls outside the error target. [Release gates](REMAINING_BLOCKERS.md)

## Reproduce locally

Set `MEZOL_SERVING_ROOT` to the national checkout at the revision in the integration lock and `MEZOL_SERVING_PYTHON` to its Python 3.12+ environment. Run from the application checkout. The width command creates and removes its inputs, release and private data under the system temporary directory. The planning command uses memory only.

```sh
PYTHONPATH="$MEZOL_SERVING_ROOT" "$MEZOL_SERVING_PYTHON" scripts/benchmark-regional-width.py
node test/benchmark-shopping-v07.mjs
```

For the narrow replay, supply a dedicated replica of the preserved release and this request in `basket.json`. The runner updates that replica's local usage ledger. To obtain a new live-source snapshot use the bounded probe on the pinned national repository and record its new identifiers and clock. [Paired revisions](integration-lock.json) · [National live-source probe](https://github.com/MeniViner/mezol-retailer-prices/blob/2a22d9b91ab94f580ecb622777b7d85aa1112b75/tests/live_chain_probe.py)

```json
{"operation":"basket","regions":["h-live"],"store_ids":["mezol:store:v1:7290058197699:0:970"],"lines":[{"product_id":"1a139c0bb23eb055719616a2beeaec80","unit":"package","quantity":2}]}
```

```sh
MEZOL_SERVING_STORAGE=/absolute/path/to/isolated-replica/storage.json \
MEZOL_SERVING_AT=2026-12-08T00:30:00Z MEZOL_SERVING_DATA_KIND=retailer_snapshot \
node scripts/measure-serving.mjs basket.json
```
