"""Build a LOCAL synthetic r7/r8 publication with the pinned national data engine.

PYTHONPATH must point to the national integration checkout. Output is created
in a new directory supplied by the caller. No external connections are used.
"""
import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from incremental.model import gtin, instant
from object_storage.__main__ import release_files, repository
from serving.build import build
from serving.model import identify
from serving.sources import Sources

DEFAULT = Path(__file__).resolve().parents[1] / "test/fixtures/mezol-v07-r7.json"


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def check_digit(prefix):
    total = sum(int(char) * (3 if pos % 2 == 0 else 1) for pos, char in enumerate(reversed(prefix)))
    return prefix + str((-total) % 10)


def assemble(fixture, root, variant):
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    source, gln = "fixture:demo", check_digit("990000000000")
    when = instant(fixture["sourceAt"])
    built = instant(fixture["generatedAt"])
    registry, health, mapped, products = {}, {}, {}, {}
    pack_info = {"milk": ("1", "ליטר", "1"), "eggs": ("12", "יחידות", "1"),
                 "cleaner": ("750", "מיליליטר", "1"), "paper": ("12", "יחידות", "1")}
    with TemporaryDirectory(dir=root) as work:
        work = Path(work)
        for n, store in enumerate(fixture["stores"], 1):
            key = f"{source}|1|{n}"
            store_id = f"mezol:store:v1:{gln}:1:{n}"
            mapped[store] = store_id
            registry[key] = {"name": store, "city": "עיר דוגמה", "gln": gln, "identity_status": "resolved",
                             "canonical_id": store_id, "metadata_source": "synthetic_fixture", "physical_status": "unknown"}
            health[key] = {"canonical_id": store_id, "identity_status": "resolved", "source_timestamp": when,
                           "observed_at": when, "availability": "verified", "provenance": "synthetic_fixture", "retained": False}
            records = []
            scope = [source, gln, "1", str(n)]
            for index, line in enumerate(fixture["lines"], 1):
                cents = line["unitCentsByStore"][store]
                if cents is None:
                    continue
                price_time = when
                if store == "demo-a" and line["id"] == "chicken":
                    if variant == "r8":
                        cents = 3100
                    elif variant == "stale":
                        price_time = "2026-12-04T06:00:00.000000+00:00"
                weighted = line["unit"] == "g"
                code = check_digit(f"99000001{index:04d}") if not weighted else str(9000 + index)
                qty, unit, pack = pack_info.get(line["id"], ("1", "קילוגרם", "1"))
                product = {"retailer_item_code": code, "gtin": gtin(code, "1", weighted), "item_type": "1",
                           "name": line["name"], "manufacturer": "דוגמה", "weighted": weighted, "quantity": qty,
                           "quantity_unit": unit, "quantity_in_package": pack, "quantity_in_package_raw": None}
                ident, _, _ = identify(product, scope, "incremental", store_id)
                if line["id"] in products and products[line["id"]]["product_id"] != ident:
                    raise ValueError("Configured fixture line unexpectedly has different store identities")
                products[line["id"]] = {"product_id": ident, "gtin": product["gtin"], "name": line["name"]}
                records.append({"version": 1, "family": "price", "scope": scope, "key": code, "expired": False,
                                "effective_at": price_time, "observed_at": when, "source_timestamp": price_time,
                                "provenance": {"published_at": price_time, "source": "synthetic_fixture"},
                                "value": {"currency": "ILS", "price_cents": cents, "allows_discount": True,
                                          "unit_price_cents": None, "product": product}})
            save(work / "inc/fixture-demo" / f"1-{n}.json", {"schema": 1, "scope": scope, "records": records,
                  "price_baseline_at": when, "promotion_baseline_at": when})
        save(work / "audit/identity-registry.json", {"schema_version": "1.0.0", "generated_at": built,
             "stores": registry, "aliases": {}})
        save(work / "audit/health.json", {"schema_version": "1.0.0", "generated_at": built,
             "thresholds": {"fresh_hours": 24, "stale_hours": 48, "future_tolerance_minutes": 15}, "stores": health})
        build(Sources(work / "audit", incremental=work / "inc"), {fixture["region"]: list(registry)},
              work / "release", as_of=built)
        config = root / "storage.json"
        save(config, {"namespace": "frontend-fixture", "runtime_dir": str(root / "objects"), "backend": "local"})
        repo = repository(config, allow_s3=False)
        repo.publish(release_files(work / "release"), apply=True, expected_current="")
        release_id = repo.open_release().id
    save(root / "fixture.json", {"kind": "synthetic_fixture", "variant": variant, "release_id": release_id,
         "region": fixture["region"], "at": fixture["asOf"], "stores": mapped, "products": products})
    print(f"Synthetic {variant} release {release_id} in {root}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--fixture", type=Path, default=DEFAULT)
    parser.add_argument("--variant", choices=("r7", "r8", "stale"), default="r7")
    args = parser.parse_args()
    assemble(json.loads(args.fixture.read_text(encoding="utf-8")), args.output.resolve(), args.variant)
