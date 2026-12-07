"""Verify the supplied publication, and optionally assemble F's club test data."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

from object_storage.__main__ import repository
from serving.query import Engine, ReleaseReader


def read_bridge():
    spec = importlib.util.spec_from_file_location("mezol_bridge",
        Path(__file__).resolve().parents[1] / "serving" / "bridge.py")
    bridge = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bridge)
    return bridge


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--serving-root", type=Path, required=True)
    parser.add_argument("--storage-config", type=Path, required=True)
    parser.add_argument("--fixture", type=Path)
    args = parser.parse_args()
    engine = Engine(ReleaseReader(repository(args.storage_config, allow_s3=False)))
    docs = args.serving_root / "docs" / "serving"
    request = json.loads((docs / "basket-request.json").read_text())
    expected = json.loads((docs / "basket-result.json").read_text())
    result = engine.execute(request)
    assert result == expected
    bridge = read_bridge()
    compact = bridge.run(engine, {k: v for k, v in request.items() if k not in ("at", "eligibility")},
                         request["at"])
    assert len(compact["lines"]) == len(expected["lines"]) == 20
    cells = 0
    for original, item in zip(expected["lines"], compact["lines"], strict=True):
        assert original["product_id"] == item["product_id"]
        for sid, cell in original["stores"].items():
            for field in ("price_status", "missing_reason", "price_cents", "line_total_cents", "freshness"):
                assert cell.get(field) == item["stores"][sid].get(field)
            cells += 1
    print(f"Verified F sample via D: {len(compact['lines'])} lines, {cells} cells, release {result['release_id']}")
    if args.fixture:
        sys.path.insert(0, str(args.serving_root / "tests"))
        from test_serving import ServingTest, NOW, STORE
        from serving.query import DirectoryReader
        fixture = ServingTest()
        fixture.setUp()
        try:
            fixture.assemble(path=args.fixture)
        finally:
            fixture.doCleanups()
        test_engine = Engine(DirectoryReader(args.fixture))
        current = next(row for row in test_engine.search("חלב תנובה")["products"]
                       if row["quantity_in_package"] == "1")
        line = {"product_id": current["id"], "quantity": 2}
        neutral = bridge.run(test_engine, {"operation": "basket", "lines": [line],
            "regions": ["south"], "store_ids": [STORE]}, NOW)
        promo = neutral["lines"][0]["stores"][STORE]["promotions"][0]
        exact = test_engine.basket([line], ["south"], store_ids=[STORE], at=NOW,
            eligibility={STORE: {"club_ids": ["999"]}})
        assert promo["eligibility"] == "club_quote"
        assert promo["offer_total_cents"] == exact["lines"][0]["stores"][STORE]["promotions"][0]["offer_total_cents"] == 1250
        print(f"Verified F club scenario: {current['id']} / {current['gtin']} / {STORE} / {NOW}")


if __name__ == "__main__":
    main()
