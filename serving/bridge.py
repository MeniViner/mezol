"""Local MeZol adapter for the pinned Workstream F and D packages."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sys
from time import perf_counter

from incremental.model import instant
from incremental.promotions import quote
from object_storage.__main__ import repository
from serving.model import store_path
from serving.query import DirectoryReader, Engine, ReleaseReader


class MeteredReader:
    def __init__(self, reader):
        self.reader = reader
        self.release_id = reader.release_id
        self.bytes = 0
        self.objects = 0

    def read(self, path):
        body = self.reader.read(path)
        if body is not None:
            self.bytes += len(body)
            self.objects += 1
        return body


def directory(engine):
    result = {}
    unresolved = 0
    for region in sorted(engine.manifest["regions"]):
        region_data = engine._read(store_path(region), required=True)
        unresolved += len(region_data["unresolved_stores"])
        for ident, store in region_data["stores"].items():
            result[ident] = {**store, "region": region}
    return engine._response(stores=result, unresolved_count=unresolved,
                            thresholds=engine.manifest["thresholds"])


def candidate(offer, cell, product, line, at):
    terms = offer["terms"]
    cents = offer["offer_total_cents"]
    status = offer["eligibility"]
    # Ask C for a hypothetical quote with exactly this offer's club. No shopper
    # eligibility leaves the browser. A basket minimum is deliberately unquoted.
    rule = terms.get("rule")
    if status == "membership_required" and rule and not rule["minimum_basket_cents"]:
        scope = ()
        proposed = quote(
            {"value": terms, "scope": scope},
            {"scope": scope, "value": {
                "price_cents": cell["price_cents"], "allows_discount": cell["allows_discount"],
                "product": {"retailer_item_code": cell["retailer_item_code"],
                            "item_type": cell["item_type"], "weighted": product["weighted"]},
            }},
            at=at, quantity=int(line["quantity"]), club_ids=(terms["club_id"],),
        )
        cents = proposed.offer_total_cents
        status = "club_quote" if proposed.status == "eligible" else proposed.status
    if rule and rule["minimum_basket_cents"] and status in ("membership_required", "basket_requirement"):
        status = "basket_requirement"
    reasons = offer.get("reason_codes", [])
    if status == "basket_requirement":
        reasons = list(dict.fromkeys([*reasons, "qualifying_subtotal_unverified"]))
    elif status == "club_quote":
        reasons = ["club_membership_checked_locally"]
    elif status != "eligible" and not reasons:
        reasons = [status]
    return {"id": terms["promotion_id"], "club_id": terms["club_id"], "eligibility": status,
            "offer_total_cents": cents, "reason_codes": reasons, "stacking": "exclusive",
            "starts_at": terms["starts_at"], "ends_at": terms["ends_at"],
            "description": terms.get("description"), "source_timestamp": offer["source_timestamp"],
            "minimum_basket_cents": rule["minimum_basket_cents"] if rule else None}


def shopper_basket(response, *, shelf_only=False):
    # Keep the v1 price fields the UI uses, avoiding repeat copies of raw XML
    # trees and metadata that are already available via the directory.
    rows = []
    if shelf_only:
        fields = ("price_status", "price_cents", "line_total_cents", "freshness", "quantity_status")
    else:
        fields = ("price_status", "missing_reason", "price_cents", "line_total_cents",
                  "freshness", "comparable_unit_price", "promotion_status", "promotion_freshness", "quantity_status",
                  "source_timestamp", "observed_at", "provenance")
    for line in response["lines"]:
        stores = {}
        for key, cell in line["stores"].items():
            stores[key] = {name: cell[name] for name in fields if name in cell}
            source_store = response["stores"][key]
            audit = source_store.get("audit") or {}
            stores[key]["source"] = {
                "store_id": key, "source_key": source_store.get("source_key"),
                "kind": source_store.get("data_kind"), "retained": audit.get("retained"),
                "provenance": audit.get("provenance"),
                "observed_at": cell.get("observed_at") or audit.get("observed_at"),
                "published_at": (cell.get("freshness") or {}).get("source_timestamp"),
            }
            if not shelf_only:
                stores[key]["promotions"] = [
                    candidate(promo, cell, line["product"], line, response["at"])
                    for promo in cell["promotions"]
                ]
        rows.append({key: line[key] for key in ("product_id", "quantity", "unit")} | {"stores": stores})
    return {key: response[key] for key in ("schema_version", "release_id", "generated_at", "at", "currency")} | {"lines": rows}


def shopper_history(response):
    events = []
    for event in response["events"]:
        before, after = event["before"], event["after"]
        events.append({
            "store_id": event["store_id"], "observed_at": event["observed_at"],
            "effective_at": event.get("effective_at"),
            "identity_transition": event.get("identity_transition"),
            "before_cents": before["price_cents"] if before else None,
            "after_cents": after["price_cents"] if after else None,
            "same_basis": bool(before and after and before["product"] == after["product"]),
        })
    return {key: response[key] for key in ("schema_version", "release_id", "generated_at",
                                          "history_input_loaded", "has_more")} | {
        key: response.get(key) for key in ("history_coverage", "stores", "unresolved_stores")
    } | {"events": events}


def run(engine, request, at=None):
    fields = {
        "directory": set(),
        "regions": {"limit", "cursor"},
        "stores": {"regions", "text", "limit", "cursor"},
        "product": {"ident", "regions"},
        "search": {"text", "limit", "regions", "cursor"},
        "barcode": {"code", "limit", "regions", "store_ids", "cursor"},
        "basket": {"lines", "regions", "store_ids"},
        "basket_for_plan": {"release_id", "lines", "regions", "store_ids"},
        "basket_for_checkout": {"release_id", "lines", "regions", "store_ids"},
        "history": {"ident", "regions", "store_ids", "limit", "since", "until", "cursor"},
    }
    operation = request.get("operation")
    if not isinstance(operation, str) or operation not in fields or request.keys() - (fields[operation] | {"operation"}):
        raise ValueError("Unsupported request")
    if operation == "directory":
        return directory(engine)
    shelf_only = operation == "basket_for_plan"
    if operation in ("basket_for_plan", "basket_for_checkout"):
        # Compare before resolving store IDs. A store from a superseded
        # publication may no longer exist. This Engine owns one pinned reader.
        if not isinstance(request.get("release_id"), str) or not re.fullmatch(r"[0-9a-f]{64}", request["release_id"]):
            raise ValueError("Expected an approved release")
        if request["release_id"] != engine.reader.release_id:
            return engine._response(state="review_release")
        request = {key: request[key] for key in ("lines", "regions", "store_ids")}
        if request["lines"] == []:
            # Every need is still unresolved. Verify the requested store scope
            # against this publication without inventing a placeholder product.
            engine._regions(request["regions"], request["store_ids"])
            clock = instant(at or datetime.now(timezone.utc).isoformat())
            if clock < engine.manifest["generated_at"]:
                raise ValueError("Plan time precedes this serving snapshot")
            return engine._response(at=clock, currency="ILS", lines=[])
        request["operation"] = operation = "basket"
    if operation == "basket":
        if at:
            request = {**request, "at": at}
        return {**shopper_basket(engine.execute(request), shelf_only=shelf_only),
                "shelf_fresh_hours": engine.manifest["thresholds"]["fresh_hours"]}
    if operation == "history":
        history = engine.execute(request)
        return {**shopper_history(history), "next_cursor": history.get("next_cursor"),
                "product_id": history.get("product_id")}
    return engine.execute(request)


def main():
    parser = argparse.ArgumentParser()
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--directory", type=Path)
    source.add_argument("--storage-config", type=Path)
    parser.add_argument("--at")
    parser.add_argument("--release-id")
    args = parser.parse_args()
    if args.release_id and (not args.directory or not re.fullmatch(r"[a-f0-9]{64}", args.release_id)):
        parser.error("A verified release ID requires an immutable directory")
    repo = repository(args.storage_config, allow_s3=False) if args.storage_config else None
    open_current = repo.serving_cursor() if repo and hasattr(repo, "serving_cursor") else (repo.open_release if repo else None)
    reader = engine = None
    for row in sys.stdin:
        began = perf_counter()
        start = (reader.bytes, reader.objects) if reader else (0, 0)
        try:
            request = json.loads(row)
            # Pin one verified immutable release per request. The manifest and
            # cached price shards always belong to that same publication.
            try:
                release = open_current() if open_current else None
                if engine is None or release is not None and release.id != reader.release_id:
                    if repo:
                        reader = ReleaseReader(repo, release)
                    else:
                        reader = DirectoryReader(args.directory)
                        reader.release_id = args.release_id
                    new_reader = MeteredReader(reader)
                    engine = Engine(new_reader)
                    reader = new_reader
            except Exception as error:
                # A missing/broken publication is a service failure regardless
                # of the validation exception raised by its reader or manifest.
                raise RuntimeError("Release unavailable") from error
            start = reader.bytes, reader.objects
            response = {"status": 200, "data": run(engine, request, args.at)}
        except (ValueError, KeyError, TypeError, AttributeError):
            response = {"status": 400}
        except Exception:
            response = {"status": 503}
        response["metrics"] = {
            "ms": round((perf_counter() - began) * 1000, 2),
            "bytes": reader.bytes - start[0] if reader else 0,
            "objects": reader.objects - start[1] if reader else 0,
        }
        print(json.dumps(response, ensure_ascii=False, separators=(",", ":")), flush=True)


if __name__ == "__main__":
    main()
