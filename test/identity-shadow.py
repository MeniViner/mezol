"""Run with the pinned national reader on PYTHONPATH, as in serving/bridge.py."""
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
import unittest

from serving import model
from serving.query import DirectoryReader, IntegrityError

sys.path.append(str(Path(__file__).resolve().parents[1] / "serving"))
from backfill_identity import backfill, evaluate_pairs, summary
from bridge import MeteredReader
from product_identity import compatible, identity_facts
from retailer_reader import DecodedEngine, RegionalEngine, RegionalReader


RELEASE = "a" * 64
CODE = "07290004131074"
REGION = "fixture"


def row(n, **fields):
    gln = f"99000000000{n:02}"
    store_id = f"mezol:store:v1:{gln}:1:{n}"
    product = dict(id=f"{n:032x}", name="חלב 3%", gtin=CODE, manufacturer="מחלבה",
                   quantity="1", quantity_unit="ליטר", quantity_in_package="1",
                   quantity_in_package_raw=None, weighted=False, identity_confidence="gtin_package_reported")
    product.update(fields)
    store = {"id": store_id, "gln": gln, "source_key": f"demo|1|{n}"}
    offer = {"retailer_item_code": "000456", "item_type": "1", "price_cents": 590,
             "provenance": {"published_at": "2026-12-08T06:00:00Z"}}
    return REGION, store_id, store, product, offer


def write_partition(folder, source, **extra):
    region, store_id, store, product, offer = source
    ident = product["id"]
    manifest = {"schema_version": 1, "buckets": 256, "currency": "ILS", "regions": {region: {}},
                "generated_at": "2026-12-08T07:00:00Z", **extra}
    path = folder / model.MANIFEST
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(manifest))
    for key, value in (
        (model.store_path(region), {"stores": {store_id: store}, "unresolved_stores": {}}),
        (model.catalog_path("barcode", model.bucket(product["gtin"])), [product]),
        (model.price_path(region, model.bucket(ident)), {ident: {"product": product, "stores": {store_id: offer}}}),
    ):
        (folder / key).parent.mkdir(parents=True, exist_ok=True)
        (folder / key).write_bytes(model.packed(value))
    return {"directory": folder, "region": region, "store_ids": [store_id], "history": False}


class IdentityTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row

    def aliases(self, release=RELEASE):
        return self.db.execute("SELECT * FROM aliases_v1 WHERE release_id=? ORDER BY store_id", (release,)).fetchall()

    def test_sparse_catalog_misses_are_bounded_and_release_local(self):
        with TemporaryDirectory() as work:
            root = Path(work)
            a = write_partition(root / "a", row(1))
            reader = RegionalReader(root / "a" / model.MANIFEST, RELEASE)
            engine = RegionalEngine(MeteredReader(reader))
            engine.pin({"a": a})
            calls = []
            def missing(key, path):
                calls.append(path)
                if len(calls) == 1:
                    raise OSError("transient")
                return None
            reader.read_partition = missing
            path = model.catalog_path("search", 255)
            with self.assertRaises(OSError):
                engine._partition("a", path)
            for _ in range(1000):
                self.assertIsNone(engine._partition("a", path))
            self.assertEqual(len(calls), 2)
            for i in range(256):
                engine._partition("a", model.catalog_path("search", i))
            self.assertLessEqual(len(engine.decoded), 192)
            self.assertEqual(engine.cached_bytes, sum(v[1] for v in engine.decoded.values()))
            self.assertLessEqual(engine.cached_bytes, 6_000_000)

    def test_description_veto_and_release_bound_pair_metrics(self):
        for i, name in enumerate(("חלב 3% ללא לקטוז", "חמאה 3%")):
            records = [row(1), row(2, name=name)]
            self.assertFalse(compatible(records[0][3], {**records[0][3], "name": name}))
            self.assertEqual(backfill(self.db, str(i)*64, records), {"conflict": 2})
            self.assertEqual(summary(self.db, str(i)*64)["conflicting_cross_retailer_pairs"], 1)
        records = [row(1), row(2), row(3, quantity_in_package=None), row(4, gtin=None)]
        backfill(self.db, RELEASE, records)
        keys = [[record[1], record[3]["id"]] for record in records]
        pairs = [dict(left=keys[0], right=keys[i], equivalent=i != 3, release_id=RELEASE)
                 for i in range(1, 4)]
        self.assertEqual(evaluate_pairs(self.db, RELEASE, pairs),
                         dict(tp=1, fp=0, tn=1, fn=1, precision=1, recall=0.5))
        self.assertIsNone(evaluate_pairs(self.db, RELEASE, pairs[2:])["recall"])
        self.assertIsNone(evaluate_pairs(self.db, RELEASE, pairs[1:])["precision"])
        with self.assertRaises(ValueError):
            evaluate_pairs(self.db, "f"*64, pairs)
        with self.assertRaises(ValueError):
            evaluate_pairs(self.db, RELEASE, pairs + [dict(pairs[0], left=keys[1], right=keys[0])])

    def test_audited_barcode_shape_is_reviewable_without_filling_missing_fields(self):
        records = [row(1, quantity_unit="לא ידוע", quantity_in_package_raw="לא ידוע", quantity_in_package=None),
                   row(2, quantity_in_package="0"), row(3, quantity_in_package="0"),
                   row(4, name="חלב בקרטון", manufacturer="הפריט בפיקוח", quantity="1000",
                       quantity_unit="מיליליטר", quantity_in_package=None)]
        for _, store_id, _, product, offer in records:
            product.update(store_id=store_id, local_code=CODE[1:], identity_confidence="store_scoped")
            offer["retailer_item_code"] = CODE[1:]
        self.assertEqual(backfill(self.db, RELEASE, records), {"unknown_size": 1, "unknown_count": 3})
        aliases = self.aliases()
        self.assertEqual([a["gtin"] for a in aliases], [CODE] * 4)
        self.assertIsNone(aliases[0]["review_key"])
        self.assertEqual(len({a["review_key"] for a in aliases[1:]}), 1)
        self.assertTrue(all(a["canonical_id"] is None for a in aliases))
        facts = json.loads(aliases[3]["facts"])
        self.assertEqual(facts["package_size"], {"unit": "ml", "quantity": "1000"})
        for field in ("manufacturer", "brand", "pack_count", "net_content"):
            self.assertIsNone(facts[field])
        self.assertEqual(json.loads(aliases[3]["raw_product"]), records[3][3])
        self.assertEqual(json.loads(aliases[3]["raw_offer"]), records[3][4])
        # A corrected release supplies independent pack evidence. Only the
        # three rows with both size and count can now share an identity.
        for _, _, _, product, _ in records[1:]:
            product.update(quantity_in_package="1", identity_confidence="gtin_package_reported",
                           store_id=None, local_code=None)
        later = "c" * 64
        self.assertEqual(backfill(self.db, later, records), {"unknown_size": 1, "matched": 3})
        self.assertEqual(len({a["canonical_id"] for a in self.aliases(later)[1:]}), 1)
        self.assertTrue(all(a["canonical_id"] is None for a in self.aliases()))

    def test_store_aliases_survive_release_change_and_failed_replay(self):
        first = row(1, brand="מותג א")
        second = row(2, name="שם שונה", gtin=CODE[1:], manufacturer='מחלבה בע"מ',
                     quantity="1000", quantity_unit="מ״ל", brand="מותג א")
        self.assertEqual(backfill(self.db, RELEASE, [second, first]), {"matched": 2})
        left, right = self.aliases()
        self.assertTrue(left["canonical_id"].startswith("shadow:v1:"))
        self.assertEqual(left["canonical_id"], right["canonical_id"])
        self.assertEqual(left["retailer_sku"], "000456")
        self.assertNotEqual(left["store_id"], right["store_id"])
        self.assertEqual(json.loads(left["facts"])["brand"], "מותג א")
        later = "b" * 64
        revised = row(1, id="f" * 32, quantity="1.5")
        with self.assertRaises(sqlite3.IntegrityError):
            backfill(self.db, later, [revised, revised])
        self.assertEqual(self.aliases(later), [])
        backfill(self.db, later, [revised])
        self.assertNotEqual(self.aliases(later)[0]["canonical_id"], left["canonical_id"])
        with self.assertRaises(sqlite3.IntegrityError):
            backfill(self.db, RELEASE, [revised])
        self.assertEqual(self.aliases(), [left, right])

    def test_witness_is_review_only_and_release_scoped(self):
        first = row(1, name="חלב טרי 1 ליטר")
        other = row(2, name="חלב טרי 1000 מל", quantity_in_package=None,
                    quantity_in_package_raw="לא ידוע", identity_confidence="store_scoped")
        for record in (first, other):
            record[4]["retailer_item_code"] = CODE[1:]
        backfill(self.db, RELEASE, [other, first])
        self.assertEqual(summary(self.db, RELEASE)["review_groups"], 1)
        self.assertEqual(summary(self.db, RELEASE)["exact_cross_retailer_groups"], 0)
        self.assertIsNone(self.aliases()[1]["canonical_id"])
        for index, changes in enumerate([{"name": "חלב אחר"}, {"manufacturer": "מתחרה"},
                                         {"name": "מארז חלב טרי"}, {"quantity": "2"},
                                         {"quantity_in_package_raw": "6 יחידות"}]):
            later = str(index) * 64
            revised = (*other[:3], {**other[3], **changes}, other[4])
            backfill(self.db, later, [first, revised])
            self.assertEqual(summary(self.db, later)["review_groups"], 0)
            if "manufacturer" in changes:
                self.assertEqual(summary(self.db, later)["conflict_offers"], {"manufacturer": 2})
        self.assertEqual(summary(self.db, RELEASE)["review_groups"], 1)

    def test_conflicts_are_order_independent_and_unknowns_cannot_bridge_them(self):
        for i, conflict in enumerate([{"quantity_in_package": "6"}, {"quantity": "0.4"},
                                      {"manufacturer": "אחר"}, {"brand": "שונה"},
                                      {"name": "חלב 1%"}, {"attributes": {"fat": 1}}]):
            with self.subTest(field=conflict):
                records = [row(1, brand="מותג", attributes={"fat": 3}),
                           row(2, manufacturer=None, name="חלב"), row(3, **conflict)]
                self.assertFalse(compatible(records[0][3], {**records[0][3], **conflict}))
                for j, order in enumerate((records, reversed(records))):
                    release = f"{i * 2 + j:064x}"
                    self.assertEqual(backfill(self.db, release, order), {"conflict": 3})
                    self.assertTrue(all(a["canonical_id"] is None for a in self.aliases(release)))

    def test_same_title_is_insufficient_and_local_codes_never_become_gtins(self):
        other = "07290000311715"
        records = [row(1), row(2, gtin=other), row(3, gtin=None), row(4, weighted=True),
                   row(5, weighted=None), row(6, gtin=CODE[:-1] + "5"), row(7, gtin="02000000000008"),
                   row(8), row(9, gtin=None)]
        records[7][4]["item_type"] = "0"
        records[8][4]["retailer_item_code"] = CODE
        self.assertEqual(backfill(self.db, RELEASE, records), {"matched": 2, "scoped": 7})
        first, second, *rest = self.aliases()
        self.assertNotEqual(first["canonical_id"], second["canonical_id"])
        self.assertTrue(all(a["canonical_id"] is None and a["gtin"] is None for a in rest))
        with self.assertRaises(IntegrityError):
            backfill(self.db, "e" * 64, [row(1, retailer_gln="9900000000099")])

    def test_source_bound_catalog_and_unreported_count_conflict(self):
        records = [row(1, brand="מותג", attributes={"fat": "3%"}, manufacturer='מחלבה בע"מ.'),
                   row(2, quantity_in_package=None, quantity_in_package_raw="לא ידוע",
                       name="חלב3%500מ״ל.", identity_confidence="store_scoped")]
        self.assertEqual(backfill(self.db, RELEASE, records), {"conflict": 2})
        report = summary(self.db, RELEASE)
        self.assertEqual(report["conflict_offers"], {"printed_size": 2})
        for alias, (_, store, source, product, offer) in zip(self.aliases(), records):
            self.assertEqual(alias["gtin"], CODE)
            self.assertEqual(alias["store_id"], store)
            self.assertEqual(alias["retailer_sku"], offer["retailer_item_code"])
            self.assertEqual(json.loads(alias["raw_offer"])["provenance"], offer["provenance"])
            self.assertIsNone(alias["canonical_id"])
            facts = json.loads(alias["facts"])
            self.assertEqual(facts["manufacturer"], "מחלבה")
            self.assertEqual(facts["brand"], product.get("brand"))
            self.assertEqual(facts["attributes"], product.get("attributes"))
            self.assertEqual(facts["package_size"], {"quantity": "1000", "unit": "ml"})
            self.assertEqual(report["count_coverage"][source["gln"]]["reported_counts"],
                             int(product["quantity_in_package"] is not None))

    def test_printed_pack_conflict_blocks_legacy_join(self):
        product = row(1)[3]
        for title in ("חלב 3% (500 מ״ל)", "חלב 3% רביעייה", "חלב 3% 4 איקס 250"):
            other = {**product, "name": title}
            self.assertFalse(compatible(product, other))
            self.assertFalse(compatible(other, product))
            self.assertIsNone(identity_facts(other, row(1)[4])["net_content"])

    def test_units_and_counts_do_not_invent_net_content(self):
        self.assertEqual(identity_facts(*row(1, quantity="0.4", quantity_unit='ק"ג')[3:])["net_content"],
                         {"quantity": "400", "unit": "g"})
        for fields in ({"quantity_in_package": "4"}, {"quantity_in_package": "6"},
                       {"quantity_in_package": "2.5"}, {"quantity_in_package_raw": "לא ידוע"},
                       {"quantity_unit": "??"}, {"quantity": "1e3"}, {"quantity": False},
                       {"name": "מארז 4x250"}, {"quantity_unit": "יחידות", "quantity": "1.5"}):
            self.assertIsNone(identity_facts(*row(1, **fields)[3:])["net_content"])
        self.assertEqual(identity_facts(*row(1, name="חלב 2 ליטר")[3:])["decision"], "conflict")
        self.assertEqual(identity_facts(*row(1, identity_confidence="store_scoped")[3:])["decision"],
                         "needs_verification")

    def test_pinned_reader_backfill_is_separate_from_the_live_barcode_and_store_scope(self):
        with TemporaryDirectory() as work:
            root = Path(work)
            sidecar = {"status": "retained", "source_timestamp": "2026-12-07T01:00:00Z"}
            a = write_partition(root / "a", row(1))
            b = write_partition(root / "b", row(2, name="חלב 3% בקרטון"), partition_provenance_v1=sidecar)
            self.assertIsNone(DecodedEngine(DirectoryReader(a["directory"])).partition_provenance_v1)
            self.assertEqual(DecodedEngine(DirectoryReader(b["directory"])).partition_provenance_v1, sidecar)
            reader = RegionalReader(root / "a" / model.MANIFEST, RELEASE)
            engine = RegionalEngine(MeteredReader(reader))
            engine.pin({"a": a, "b": dict(b, partition_provenance_v1=sidecar)})
            self.assertEqual(reader.provenance_by_partition, {"b": sidecar})
            before = engine.lookup_barcode(CODE, regions=[REGION])
            self.assertEqual(before["lookup_state"], "ambiguous")
            self.assertEqual(backfill(self.db, RELEASE, engine.identity_rows()), {"matched": 2})
            self.assertEqual(len({r["canonical_id"] for r in self.aliases()}), 1)
            self.assertEqual(before, engine.lookup_barcode(CODE, regions=[REGION]))
            self.assertEqual(len(engine.lookup_barcode(CODE, regions=[REGION], store_ids=a["store_ids"])["products"]), 1)
            engine.pin({"a": a})
            self.assertEqual(reader.provenance_by_partition, {})
            self.assertEqual(len(engine.lookup_barcode(CODE)["products"]), 1)
            with self.assertRaises(IntegrityError):
                engine.pin({"a": dict(a, partition_provenance_v1=[])})

    def test_conflicting_packs_under_one_legacy_id_are_rejected_in_both_indexes(self):
        with TemporaryDirectory() as work:
            root = Path(work)
            ident = "e" * 32
            a = write_partition(root / "a", row(1, id=ident, quantity_in_package="4"))
            b = write_partition(root / "b", row(2, id=ident, quantity_in_package="6"))
            engine = RegionalEngine(MeteredReader(RegionalReader(root / "a" / model.MANIFEST, RELEASE)))
            engine.pin({"a": a, "b": b})
            with self.assertRaises(IntegrityError):
                engine.lookup_barcode(CODE)
            with self.assertRaises(IntegrityError):
                engine.product(ident, [REGION])


if __name__ == "__main__":
    unittest.main()
