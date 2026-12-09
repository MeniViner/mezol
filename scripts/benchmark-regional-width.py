"""Profile a fixed 40-store synthetic publication on the local v0.7 HTTP path.

Set PYTHONPATH to the paired national repository. The benchmark generates test
prices from a fixed integer formula, validates all 2,000 requested cells and
removes the synthetic inputs, objects and private HTTP store when it exits.
"""
from contextlib import redirect_stdout
import json
import os
from pathlib import Path
import runpy
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import perf_counter, process_time

from object_storage.__main__ import repository
import serving
from serving.query import Engine, ReleaseReader

SCRIPTS = Path(__file__).resolve().parent
AS_OF = "2026-12-08T08:00:00Z"
REGION = "load-fixture"
STORE_COUNT = 40
PRODUCT_COUNT = 500


def price(product, store):
    if (product * 3 + store) % 17 == 0:
        return None
    return 100 + (product * 13 + store * 7) % 4000


def fixture():
    stores = [f"scope-{n:02}" for n in range(STORE_COUNT)]
    lines = [
        {
            "id": f"test-{n}",
            "name": f"מוצר בדיקה {n:03}",
            "unit": "package",
            "unitCentsByStore": {store: price(n, i) for i, store in enumerate(stores)},
        }
        for n in range(PRODUCT_COUNT)
    ]
    return {
        "stores": stores, "lines": lines, "region": REGION, "asOf": AS_OF,
        "sourceAt": "2026-12-08T06:00:00Z", "generatedAt": "2026-12-08T06:45:00Z",
    }


def verify(engine, ids):
    requested = list(range(0, PRODUCT_COUNT, 10))
    lines = [{"product_id": ids["products"][f"test-{n}"]["product_id"], "quantity": 1 + n % 3}
             for n in requested]
    stores = list(ids["stores"].values())
    query = {"operation": "basket", "regions": [REGION], "lines": lines, "store_ids": stores}
    result = engine.execute({**query, "at": AS_OF})
    assert result["release_id"] == ids["release_id"]
    assert len(result["lines"]) == len(requested)
    missing = 0
    for n, line, actual in zip(requested, lines, result["lines"], strict=True):
        assert actual["product_id"] == line["product_id"] and set(actual["stores"]) == set(stores)
        for store, key in enumerate(stores):
            cents = price(n, store)
            expected = None if cents is None else cents * line["quantity"]
            assert actual["stores"][key]["line_total_cents"] == expected
            missing += expected is None
    search = engine.search("מוצר בדיקה", regions=[REGION], limit=20)
    next_page = engine.search("מוצר בדיקה", regions=[REGION], limit=20, cursor=search["next_cursor"])
    assert len({row["id"] for row in search["products"] + next_page["products"]}) == 40
    ref = ids["products"]["test-0"]
    barcode = engine.execute({"operation": "barcode", "code": ref["gtin"], "regions": [REGION],
                              "store_ids": [stores[1]]})
    assert barcode["products"][0]["id"] == ref["product_id"]
    return query, missing


def main():
    source = fixture()
    assemble = runpy.run_path(str(SCRIPTS / "build-backend-fixture.py"))["assemble"]
    with TemporaryDirectory(prefix="mezol-serving-width-") as scratch:
        root = Path(scratch) / "release"
        start, cpu = perf_counter(), process_time()
        with redirect_stdout(sys.stderr):
            assemble(source, root, "r7")
        wall, cpu = perf_counter() - start, process_time() - cpu
        config = root / "storage.json"
        repo = repository(config, allow_s3=False)
        release = repo.open_release()
        ids = json.loads((root / "fixture.json").read_text())
        query, missing = verify(Engine(ReleaseReader(repo, release)), ids)
        request = root / "basket.json"
        request.write_text(json.dumps(query), encoding="utf-8")
        env = dict(os.environ, MEZOL_SERVING_ROOT=str(Path(serving.__file__).resolve().parents[1]),
                   MEZOL_SERVING_PYTHON=sys.executable, MEZOL_SERVING_STORAGE=str(config),
                   MEZOL_SERVING_AT=AS_OF, MEZOL_SERVING_DATA_KIND="synthetic_fixture")
        before = repo.store.budget.usage()
        command = ["node", str(SCRIPTS / "measure-serving.mjs"), str(request)]
        with subprocess.Popen(command, env=env, text=True, stdout=subprocess.PIPE, start_new_session=True) as proc:
            try:
                measured, _ = proc.communicate(timeout=180)
            except (KeyboardInterrupt, subprocess.TimeoutExpired):
                os.killpg(proc.pid, signal.SIGTERM)
                raise
            if proc.returncode:
                raise subprocess.CalledProcessError(proc.returncode, command)
        after = repo.store.budget.usage()
        cells = sum(v is not None for row in source["lines"] for v in row["unitCentsByStore"].values())
        print(json.dumps({
            "kind": "synthetic_fixture", "stores": STORE_COUNT, "products": PRODUCT_COUNT, "priced": cells,
            "basket_cells": len(query["lines"]) * STORE_COUNT, "unpriced_basket_cells": missing,
            "build_and_local_publish_s": round(wall, 3), "build_and_local_publish_cpu_s": round(cpu, 3),
            "logical_objects": len(release.objects), "logical_bytes": sum(o.size for o in release.objects.values()),
            "http_origin_usage": {k: after.get(k, 0) - before.get(k, 0) for k in ("class_b", "serving_bytes")},
            "http": json.loads(measured),
        }, indent=2))


if __name__ == "__main__":
    main()
