"""Build a local, append-only shadow index from verified v1 serving directories.

No network, pointer mutation, guest state, or shopper-facing lookup. Supply all
partitions of one immutable release together. A repeated release fails closed.
"""
import argparse
from contextlib import closing
from itertools import chain, groupby
import json
from pathlib import Path
import re
import sqlite3
import sys

from serving.model import PRODUCT
from serving.query import DirectoryReader, IntegrityError

sys.path.append(str(Path(__file__).resolve().parent))
from product_identity import description_evidence, digest, identity_facts, witness_description
from retailer_reader import DecodedEngine


SCHEMA = """
CREATE TABLE IF NOT EXISTS releases_v1 (
    release_id TEXT PRIMARY KEY, schema_version INTEGER NOT NULL CHECK(schema_version = 1)
);
CREATE TABLE IF NOT EXISTS conflicts_v1 (
    release_id TEXT NOT NULL, gtin TEXT NOT NULL, reasons TEXT NOT NULL, offers INTEGER NOT NULL,
    PRIMARY KEY (release_id, gtin)
);
CREATE TABLE IF NOT EXISTS witnesses_v1 (
    release_id TEXT NOT NULL, gtin TEXT NOT NULL, witness_store TEXT NOT NULL, store_id TEXT NOT NULL,
    source_id TEXT NOT NULL, PRIMARY KEY(release_id, gtin, store_id)
);
CREATE TABLE IF NOT EXISTS stores_v1 (
    release_id TEXT NOT NULL, store_id TEXT NOT NULL, region TEXT NOT NULL,
    retailer_gln TEXT NOT NULL, raw_store TEXT NOT NULL,
    PRIMARY KEY (release_id, store_id)
);
CREATE TABLE IF NOT EXISTS aliases_v1 (
    release_id TEXT NOT NULL, store_id TEXT NOT NULL, source_id TEXT NOT NULL,
    retailer_sku TEXT NOT NULL, gtin TEXT, review_key TEXT, canonical_id TEXT,
    decision TEXT NOT NULL, facts TEXT NOT NULL, raw_product TEXT NOT NULL, raw_offer TEXT NOT NULL,
    PRIMARY KEY (release_id, store_id, source_id),
    UNIQUE (release_id, store_id, retailer_sku)
);
CREATE INDEX IF NOT EXISTS by_barcode_v1 ON aliases_v1(release_id, gtin);
CREATE INDEX IF NOT EXISTS by_identity_v1 ON aliases_v1(release_id, canonical_id);
"""
STORE = re.compile(r"mezol:store:v1:([0-9]{13}):[0-9]{1,6}:[0-9]{1,6}")


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False)


def resolve_group(db, release_id, gtin, rows):
    # Check *all* known evidence before assigning any alias. An unknown maker
    # must never connect two contradictory manufacturers by transitivity.
    known = {}
    conflicts = set()
    count = 0
    for _, encoded, decision, raw in rows:
        count += 1
        if decision == "matched":
            family, restrictions = description_evidence(json.loads(raw))
            if family and known.setdefault("description_family", family) != family:
                conflicts.add("description_family")
            if known.setdefault("description_restrictions", restrictions) != restrictions:
                conflicts.add("description_restrictions")
        if decision == "conflict":
            conflicts.add("printed_size")
        for field, value in json.loads(encoded).items():
            if value is not None and known.setdefault(field, value) != value:
                conflicts.add(field)
    if conflicts:
        db.execute("INSERT INTO conflicts_v1 VALUES (?, ?, ?, ?)",
                   (release_id, gtin, ",".join(sorted(conflicts)), count))
        db.execute("UPDATE aliases_v1 SET decision='conflict', review_key=NULL WHERE release_id=? AND gtin=?",
                   (release_id, gtin))
    elif known.get("net_content") is not None:
        if count > 1:
            link_witnesses(db, release_id, gtin)
        # The prefix deliberately cannot be used as a product ID by v1 clients.
        canonical_id = "shadow:v1:" + digest([gtin, known["net_content"], known["pack_count"]])
        db.execute("""UPDATE aliases_v1 SET canonical_id=?
                      WHERE release_id=? AND gtin=? AND decision='matched'""",
                   (canonical_id, release_id, gtin))


def link_witnesses(db, release_id, gtin):
    # This independent projection is reversible without touching the raw aliases.
    # In particular, unknown counts stay unknown and cannot authorize price joins.
    rows = db.execute("""SELECT store_id, source_id, retailer_sku, decision, raw_product, facts
                         FROM aliases_v1 INDEXED BY by_barcode_v1 WHERE release_id=? AND gtin=? ORDER BY store_id""",
                      (release_id, gtin))
    by_description = {}
    for store, source, sku, decision, raw, facts in rows:
        if decision not in ("matched", "unknown_count"):
            continue
        signature = witness_description(json.loads(raw), sku, json.loads(facts))
        if signature:
            by_description.setdefault(signature, []).append((store, source, decision))
    for group in by_description.values():
        for store, source, decision in group:
            if decision != "unknown_count":
                continue
            witness = next((other for other, _, status in group if status == "matched"
                            and STORE.fullmatch(other)[1] != STORE.fullmatch(store)[1]), None)
            if witness:
                db.execute("INSERT INTO witnesses_v1 VALUES (?, ?, ?, ?, ?)",
                           (release_id, gtin, witness, store, source))


def summary(db, release_id):
    # Count raw count coverage before conflict isolation. A quarantined
    # record may ALSO lack a pack count, so decision counts cannot tell
    # which retailers can supply evidence for exact price comparisons.
    coverage = {gln: {"offers": total, "reported_counts": reported,
                      "single_packs": singles} for gln, total, reported, singles in db.execute("""
        SELECT retailer_gln, COUNT(*), COUNT(json_extract(facts,'$.pack_count')),
               SUM(CASE WHEN json_extract(facts,'$.pack_count')=1 THEN 1 ELSE 0 END)
        FROM aliases_v1 JOIN stores_v1 USING (release_id, store_id)
        WHERE release_id=? GROUP BY retailer_gln""", (release_id,))}
    conflicts = dict(db.execute("""SELECT reasons, SUM(offers) FROM conflicts_v1
                                   WHERE release_id=? GROUP BY reasons""", (release_id,)))
    groups, offers = db.execute("""SELECT COUNT(DISTINCT gtin),COUNT(*) FROM witnesses_v1
                                   WHERE release_id=?""", (release_id,)).fetchone()
    exact = db.execute("""SELECT COUNT(*) FROM (
        SELECT canonical_id FROM aliases_v1 JOIN stores_v1 USING (release_id, store_id)
        WHERE release_id=? AND canonical_id IS NOT NULL GROUP BY canonical_id
        HAVING COUNT(DISTINCT retailer_gln)>1)""", (release_id,)).fetchone()[0]
    # Count inter-retailer offer pairs without materializing a quadratic self-join.
    pairs, codes = db.execute("""WITH sizes AS (
        SELECT gtin, retailer_gln, COUNT(*) AS n FROM aliases_v1
        JOIN stores_v1 USING (release_id, store_id)
        WHERE release_id=? AND decision='conflict' GROUP BY gtin, retailer_gln
    ) SELECT COALESCE(SUM(pairs), 0), COUNT(*) FROM (
        SELECT (SUM(n)*SUM(n)-SUM(n*n))/2 AS pairs FROM sizes GROUP BY gtin HAVING COUNT(*)>1
    )""", (release_id,)).fetchone()
    return {"count_coverage": coverage, "conflicting_cross_retailer_pairs": pairs, "conflicting_cross_retailer_gtins": codes,
            "conflict_offers": conflicts, "exact_cross_retailer_groups": exact,
            "review_groups": groups, "review_offers": offers}


def backfill(db, release_id, rows):
    """Consume identity_rows() from a decoded reader or a set of pinned readers."""
    if not re.fullmatch("[0-9a-f]{64}", release_id):
        raise ValueError("Expected immutable release ID")
    db.executescript(SCHEMA)
    with db:
        db.execute("INSERT INTO releases_v1 VALUES (?, 1)", (release_id,))
        stores = {}
        for region, store_id, store, product, offer in rows:
            scope = STORE.fullmatch(store_id)
            sku = offer["retailer_item_code"]
            if (not scope or not PRODUCT.fullmatch(product["id"]) or store.get("id", store_id) != store_id
                    or store.get("gln") not in (None, scope[1])
                    or product.get("retailer_gln") not in (None, scope[1])
                    or product.get("store_id") not in (None, store_id)
                    or not isinstance(sku, str) or not re.fullmatch("[0-9]{1,40}", sku)
                    or product.get("local_code") not in (None, sku)):
                raise IntegrityError("Inconsistent retailer alias scope")
            if store_id not in stores:
                stores[store_id] = region, store
                db.execute("INSERT INTO stores_v1 VALUES (?, ?, ?, ?, ?)",
                           (release_id, store_id, region, scope[1], encode(store)))
            elif stores[store_id] != (region, store):
                raise IntegrityError("Inconsistent store metadata")
            facts = identity_facts(product, offer)
            decision, review_key = facts.pop("decision"), facts.pop("review_key")
            db.execute("INSERT INTO aliases_v1 VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)",
                       (release_id, store_id, product["id"], sku, facts["gtin"], review_key,
                        decision, encode(facts), encode(product), encode(offer)))
        if not stores:
            raise IntegrityError("No source offers")
        # Use the barcode index rather than assembling a national catalog in RAM.
        groups = db.execute("""SELECT gtin, facts, decision, raw_product FROM aliases_v1
                               WHERE release_id=? AND gtin IS NOT NULL ORDER BY gtin""", (release_id,))
        for gtin, group in groupby(groups, key=lambda row: row[0]):
            resolve_group(db, release_id, gtin, group)
        return dict(db.execute("""SELECT decision, COUNT(*) FROM aliases_v1
                                  WHERE release_id=? GROUP BY decision""", (release_id,)))


def evaluate_pairs(db, release_id, labels):
    """Score independently labeled pairs bound to one immutable release and both source IDs."""
    seen = set()
    tp = fp = fn = tn = 0
    for label in labels:
        if label["release_id"] != release_id or type(label["equivalent"]) is not bool:
            raise ValueError("Unbound comparison")
        pair = tuple(sorted((tuple(label["left"]), tuple(label["right"]))))
        if pair in seen or any(len(key) != 2 for key in pair):
            raise ValueError("Invalid or duplicate comparison")
        seen.add(pair)
        matches = [db.execute("""SELECT retailer_gln, canonical_id FROM aliases_v1
                   JOIN stores_v1 USING (release_id, store_id)
                   WHERE release_id=? AND store_id=? AND source_id=?""",
                   (release_id, *key)).fetchone() for key in pair]
        left, right = matches
        if not left or not right or left[0] == right[0]:
            raise ValueError("Expected two known retailers")
        predicted = left[1] is not None and left[1] == right[1]
        if label["equivalent"]:
            tp += predicted
            fn += not predicted
        else:
            fp += predicted
            tn += not predicted
    return {"tp": tp, "fp": fp, "fn": fn, "tn": tn,
            "precision": tp / (tp + fp) if tp + fp else None,
            "recall": tp / (tp + fn) if tp + fn else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release-id", required=True)
    parser.add_argument("--database", required=True, type=Path)
    parser.add_argument("directory", type=Path, nargs="+")
    parser.add_argument("--labels", type=Path, help="JSON array of independent cross-retailer pair labels")
    args = parser.parse_args()
    readers = (DecodedEngine(DirectoryReader(path)) for path in args.directory)
    with closing(sqlite3.connect(args.database)) as db:
        rows = chain.from_iterable(reader.identity_rows() for reader in readers)
        counts = backfill(db, args.release_id, rows)
        metrics = evaluate_pairs(db, args.release_id, json.loads(args.labels.read_text())) if args.labels else None
        print(encode({"metrics": metrics, "release_id": args.release_id, "mode": "shadow", "counts": counts, **summary(db, args.release_id)}))


if __name__ == "__main__":
    main()
