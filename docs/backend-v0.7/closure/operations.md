# Isolated API staging and release checks

## Start the disposable API

From the application checkout, use the [paired reader setup](../INTEGRATION_GUIDE.md). The reader must have the exact revision in [the integration lock](../integration-lock.json) and a clean checkout. Use Node 22, Python 3.12 with the paired reader requirements and OpenSSL with `-addext`. A dedicated local machine on an approved private network is sufficient for this rehearsal.

```sh
umask 077
STAGE="$(mktemp -d)/isolated"
node scripts/stage.mjs init "$STAGE" 8443
node scripts/stage.mjs check "$STAGE"
node scripts/stage.mjs serve "$STAGE"
```

In a second shell with the same `STAGE` value:

```sh
curl --fail --cacert "$STAGE/ca.pem" --cert "$STAGE/phone-a.pem" \
  --key "$STAGE/phone-a.key" https://127.0.0.1:8443/api/contract/v1/openapi.json
```

Loopback is the default. After the host owner approves access from two phones, pass the host's private IPv4 as the last `init` argument in a fresh directory. Limit inbound access to the test network and devices. Use the exact HTTPS origin in the [account procedure](access.md). Transfer the CA certificate and a separate password-protected identity to each test device through an approved channel. For example, on the host:

```sh
openssl pkcs12 -export -inkey "$STAGE/phone-a.key" -in "$STAGE/phone-a.pem" \
  -certfile "$STAGE/ca.pem" -out "$STAGE/phone-a.p12"
```

Repeat for phone B using its own identity. The server key stays on the host. Test access with a valid certificate, with none, and with the wrong origin. The certificates expire after seven days. Remove them and retire the runtime after acceptance. The stage serves the API, SDK and synthetic price replicas. Keep the browser client on that same origin when the frontend is ready. Stage defaults to two reader processes, 240 API requests per minute per client IP and one private writer.

## Rehearse capacity and recovery

```sh
node --test test/stage-acceptance.mjs
PYTHONPATH="$MEZOL_SERVING_ROOT" MEZOL_READER_COUNT=2 \
  "$MEZOL_SERVING_PYTHON" scripts/benchmark-regional-width.py
"$MEZOL_SERVING_PYTHON" scripts/capacity.py "$STAGE/r7/storage.json" \
  --additional-storage-bytes 16000000 --additional-class-a 0 \
  --additional-class-b 60000 --additional-serving-reads 60000
```

The last command illustrates a projected additional 16 MB and 60,000 reads. Substitute the measured increments for the selected cohort and publication churn. The rehearsal's local ledger used 11,784 bytes, 24 Class A, 24 Class B and two serving reads. The local 32-day ceilings are 5 GB, 300,000 Class A, 3 million Class B and 1 million serving reads. Review projected use above 70%, warn at 80% and stop at 100%. The previous 4.67 GB stress projection would reach 93.4% of the storage limit. The private JSON store has a separate 16 MiB payload cap, 512 bytes reserved for erasure markers and needs space for an atomic temporary write and separately held backups.

To rehearse read failure on the disposable runtime, create `"$STAGE/r7/objects/STOP"`, check HTTP 503 with `Retry-After: 1`, then remove the rehearsal flag and confirm the same release serves again. Stop the process with Ctrl-C, select `r8` with `node scripts/stage.mjs select "$STAGE" r8`, start the API, check the new price, then stop, select `r7` and check the original price. An existing writer lock blocks selection. In an unclean shutdown, independently confirm the old process has exited and inspect the runtime before removing its stale lock. Use the [encrypted backup and privacy-index procedure](../SECURITY_AND_PRIVACY.md) to restore to a fresh offline directory. Verify newer erasures, write revisions and immutable payments before any cutover.

## Decisions before hosted acceptance

The current Firebase Hosting site returned HTTP 404 for the candidate contract. The production deployment gate defaults closed. Use the private host first. For an eventual hosted candidate, the owner must approve the exact project, origin, access policy, single-writer disk or tested managed store, recovery owner, retention and spending limit. Keep Google Identity and Firestore permissions scoped to the designated test project, with named test accounts and a cleanup owner. Verify provider counters and charges in that account before enabling any paid product. Apply the same acceptance checks to the target under representative cold, warm and failure traffic and test restoration there. Target basket p95 is under 500 ms with fewer than 1% failed requests, projected use at most 70%, and measured rollback under five minutes. Physical device feedback and end-to-end timing have separate acceptance criteria. Keep public publication gated until the data, account, receipt and observation evidence in the [release report](README.md) passes.
