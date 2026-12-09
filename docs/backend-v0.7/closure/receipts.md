# Promotion and receipt acceptance

**9 December 2026. Real checkout remains unverified and blocks release.** On a disposable replica of Good Pharm 048 I checked the SHA-256 digests of two captured price files and the promotion file against their content-addressed names, then read the XML quantities, amounts, membership and stacking flags. The paired reader resolved both GTINs at this store. The new checker reproduced the following figures at the fixed replay clock shown below. No cash-register claim follows from these figures.

| Test | Listed | Conditional estimate | Paid |
| --- | ---: | ---: | --- |
| Two packs of each SKU under campaigns 27569 and 27603 | ₪53.60 | ₪40.00 | Unknown |
| One pack of the first SKU, below campaign 27569's two-pack minimum | ₪8.90 | ₪8.90 | Unknown |

The XML shows ₪8.90 and ₪17.90 per pack, ₪10 and ₪30 for the corresponding pairs, club 0 and no stacking. The reader reports store-scoped identities. Physical branch and package verification remain necessary. The historical replay used the existing capture. It contributes zero scheduled slots.

## Reproduce the source check

Use the [paired interpreter and checkout](../INTEGRATION_GUIDE.md). Set `MEZOL_RECEIPT_REPLICA` to an absolute local D storage JSON for a **disposable copy** of the verified publication, with its own quota ledger. This CLI reads locally. The engine updates only that replica's usage ledger. Keep the pilot and live service configurations separate. The replica configuration must explicitly set `backend` to `local`, `runtime_dir` to its own absolute directory containing `objects/`, and `namespace` to the copied publication's namespace. The historical example uses `promotion-pilot`.

Save this example privately as `pair.json` for the named capture. A different release requires its own store, GTIN mapping, clock, campaign and product IDs.

```json
{
  "schema_version": 1, "currency": "ILS", "mode": "feed_only",
  "release_id": "42072b04ce080603997cdd51af5772c29e60a38c6535a0f78fd1bd374a0dd3c9",
  "store_id": "mezol:store:v1:7290058197699:0:48", "region": "goodpharm-shadow", "campaign_id": "27569",
  "cases": [
    {"at":"2026-12-09T00:40:00Z", "clubs":[], "lines":[
      {"gtin":"7290108352894","product_id":"4cc3aad662c5311a3a354dc8d3c2e011","unit":"package","quantity":2},
      {"gtin":"7290005424700","product_id":"bdcf2ceaeff81815470075d1393ca743","unit":"package","quantity":2}
    ]},
    {"at":"2026-12-09T00:40:00Z", "clubs":[], "lines":[
      {"gtin":"7290108352894","product_id":"4cc3aad662c5311a3a354dc8d3c2e011","unit":"package","quantity":1}
    ]}
  ]
}
```

```sh
node scripts/check-receipts.mjs --feed-only < pair.json
node --test test/receipt-check.test.mjs
```

## Field procedure for the owner

1. Arrange two consented, itemized transactions at the same verified branch under one fresh release and campaign. Check the packaging, GTIN and validity at the register. Obtain one qualifying purchase and a control that misses the quantity, qualifying spend or documented club eligibility. Record actual times in UTC. Use a current capture taken before checkout. Never substitute the example clock.
2. Retain privately only the approved redacted evidence. Remove names, addresses, card and membership numbers, transaction identifiers, QR codes and unrelated metadata. For each distinct redacted document, run `shasum -a 256 "$file"` and store the bytes as `<digest>.redacted` in a private directory outside the repository and website. Maximum 2 MB per document. Keep proof of consent under owner control.
3. Prepare a new JSON using the structure above with `mode` set to `consented_pair`. Each case must have `consent`, `whole_receipt` and `branch_and_packages_checked` set to true, its `redacted_sha256`, actual `paid_cents`, `basket_discount_cents` (zero if none), and `basket_promotion_id` (null if none). In each line add `net_cents` after line promotions and before any basket deduction, plus the actual `promotion_id` or null. Use one row per exact GTIN, integer packages and integer ILS agorot. Only record known club program identifiers as `{"id":"program-code","eligible":false}` or true. Never enter card numbers. A winning exclusive basket offer uses regular line amounts and a single basket deduction.
4. Use a complete receipt of 1–50 supported packaged SKUs. Unknown terms, weighed goods, deposits, hidden fees, duplicate SKUs, ambiguous scans or an incomplete basket require manual review. Keep release blocked for those cases. Do not drop lines to obtain a match.
5. With access restricted to the reviewer, run the following command. Compare every transcribed value with the corresponding redacted document before accepting a match. A digest establishes file integrity. It cannot prove consent or validate a transcription.

```sh
MEZOL_RECEIPT_PROOFS="$private_directory" node scripts/check-receipts.mjs --field < "$private_directory/receipts.json"
```

Exit 0 means `feed_replay_only` in source mode or `matched_pending_manual_review` in field mode. Exit 1 reports a discrepancy, including differences that cancel out in the grand total. Exit 2 blocks incomplete or unverified evidence. Output excludes customer, club, store and product identifiers. Do not publish individual receipt outputs. Neither mode authorizes release.

## Reviewed rules and the open cart

For release-specific rules set `MEZOL_BASKET_TERMS_FILE` to the absolute [terms file](../../../lib/basket-terms.schema.json). Each `operator_verified` rule now requires its reviewed source bytes at `<proof_sha256>.proof` beside the file. Each must be a regular file up to 1 MB, with at most 4 MB of distinct proofs. Validate source permission, interpretation, branch, qualifying SKUs and dates before mounting. A missing or altered proof withdraws the rule from confirmation, open estimates and checkout. Existing confirmations and closed payments remain immutable.

Freshness limits cap line and threshold discounts even when the campaign runs longer. Complete discounted estimates expose `promotionExplanation` in Hebrew with the listed subtotal, conditional discount and membership dependency. An incomplete basket, observed shelf override or retained source suppresses this explanation. Repricing across real retailers, club participation and consumer acceptance still require field checks.
