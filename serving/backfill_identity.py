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
from product_identity import digest, identity_facts
from retailer_reader import DecodedEngine


SCHEMA = """
CREATE TABLE IF NOT EXISTS releases_v1 (
    release_id TEXT PRIMARY KEY, schema_version INTEGER NOT NULL CHECK(schema_version = 1)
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
    conflict = False
    for _, encoded, decision in rows:
        if decision == "conflict":
            conflict = True
        for field, value in json.loads(encoded).items():
            if value is not None and known.setdefault(field, value) != value:
                conflict = True
    if conflict:
        db.execute("UPDATE aliases_v1 SET decision='conflict', review_key=NULL WHERE release_id=? AND gtin=?",
                   (release_id, gtin))
    elif known.get("net_content") is not None:
        # The prefix deliberately cannot be used as a product ID by v1 clients.
        canonical_id = "shadow:v1:" + digest([gtin, known["net_content"], known["pack_count"]])
        db.execute("""UPDATE aliases_v1 SET canonical_id=?
                      WHERE release_id=? AND gtin=? AND decision='matched'""",
                   (canonical_id, release_id, gtin))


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
        groups = db.execute("""SELECT gtin, facts, decision FROM aliases_v1
                               WHERE release_id=? AND gtin IS NOT NULL ORDER BY gtin""", (release_id,))
        for gtin, group in groupby(groups, key=lambda row: row[0]):
            resolve_group(db, release_id, gtin, group)
        return dict(db.execute("""SELECT decision, COUNT(*) FROM aliases_v1
                                  WHERE release_id=? GROUP BY decision""", (release_id,)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release-id", required=True)
    parser.add_argument("--database", required=True, type=Path)
    parser.add_argument("directory", type=Path, nargs="+")
    args = parser.parse_args()
    readers = (DecodedEngine(DirectoryReader(path)) for path in args.directory)
    with closing(sqlite3.connect(args.database)) as db:
        rows = chain.from_iterable(reader.identity_rows() for reader in readers)
        counts = backfill(db, args.release_id, rows)
        print(encode({"release_id": args.release_id, "mode": "shadow", "counts": counts}))


if __name__ == "__main__":
    main()
