"""Request-scoped release readers for verified, immutable retailer files."""
from collections import OrderedDict
import json
from pathlib import Path
import re
from sys import getsizeof
from time import perf_counter

from audit import strict_json
from serving import model
from serving.model import MANIFEST, inflate
from serving.query import MAX_LINES, DirectoryReader, Engine, IntegrityError

CACHE_BYTES = 6_000_000
CACHE_OBJECTS = 192
CATALOG = re.compile(r"serving/mezol/v1/catalog/(search|barcode|products)/[0-9a-f]{2}\.json\.gz")
REGION_PATH = re.compile(r"(?:serving/mezol/v1/regions|history/mezol/v1)/([^/]+)/")
PRICE_PATH = re.compile(r"serving/mezol/v1/regions/[^/]+/prices/([0-9a-f]{2})\.json\.gz")


def retained_bytes(root):
    # Account for container overhead, keys, and values in the decoded graph.
    # Reused Python objects are conservatively counted each time they appear.
    size = 0
    nodes = [root]
    while nodes and size <= CACHE_BYTES:
        current = nodes.pop()
        size += getsizeof(current)
        if isinstance(current, dict):
            for key, item in current.items():
                nodes.append(key)
                nodes.append(item)
        elif isinstance(current, (list, tuple)):
            nodes.extend(current)
        elif isinstance(current, PromotionRecords):
            nodes.append(current.encoded)
    return size


def promotion_quote_record(record):
    # F and the adapter quote with normalized terms. Raw XML trees and the
    # source item groups remain in the archive for provenance and never enter
    # this basket response. A single unsupported offer can list many items.
    value = record["value"]
    keys = ("promotion_id", "description", "starts_at", "ends_at", "club_id", "rule", "unsupported_reasons")
    return {key: record[key] for key in ("scope", "source_timestamp", "provenance")} | {
        "value": {key: value[key] for key in keys}
    }


class PromotionRecords:
    """Store a compact record index and decode only the promotions a basket uses."""

    def __init__(self, rows, cache_key, decoder):
        self.key = cache_key
        self.decode = decoder
        self.encoded = {key: json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode()
                        for key, row in rows.items()}

    def __getitem__(self, key):
        return self.decode((self.key, key), lambda: self.encoded[key], False)


class DecodedEngine(Engine):
    def __init__(self, reader):
        self.decoded = OrderedDict()
        self.cached_bytes = 0
        self.parse_ms = 0
        # Keep a single cache for this immutable released data. Retaining the
        # inflated JSON alongside its object graph would use memory twice.
        super().__init__(reader, cache_bytes=0, cache_objects=0)

    def _decoded(self, key, read, compressed):
        if key in self.decoded:
            self.decoded.move_to_end(key)
            return self.decoded[key][0]
        start = perf_counter()
        body = read()
        if body is None:
            return None
        plain = inflate(body, 6_000_000) if compressed else body
        value = strict_json(plain)
        if isinstance(key, str) and "/promotions/" in key and isinstance(value.get("records"), dict):
            value["records"] = PromotionRecords(value["records"], key, self._decoded)
        self._remember(key, value)
        self.parse_ms += (perf_counter() - start) * 1000
        return value

    def _remember(self, key, value):
        size = retained_bytes(value) + retained_bytes(key) + 128
        if size <= CACHE_BYTES:
            while self.decoded and (self.cached_bytes + size > CACHE_BYTES or len(self.decoded) >= CACHE_OBJECTS):
                _, (_, removed) = self.decoded.popitem(last=False)
                self.cached_bytes -= removed
            self.decoded[key] = value, size
            self.cached_bytes += size

    def _selected_records(self, path, ids, project=None):
        found, pending = {}, []
        for ident in ids:
            key = (path, ident)
            if key in self.decoded:
                self.decoded.move_to_end(key)
                value = self.decoded[key][0]
                if value is not None:
                    found[ident] = value
            else:
                pending.append(ident)
        if not pending:
            return found
        start = perf_counter()
        body = self.reader.read(path)
        shard = strict_json(inflate(body, 6_000_000)) if body is not None else {}
        for ident in pending:
            value = shard.get(ident)
            if value is not None and project:
                value = project(value)
            self._remember((path, ident), value)
            if value is not None:
                found[ident] = value
        self.parse_ms += (perf_counter() - start) * 1000
        return found

    def _read(self, path, *, required=False):
        value = self._decoded(path, lambda: self.reader.read(path), path.endswith(".gz"))
        if value is None and required:
            raise IntegrityError(f"Required serving object is absent: {path}")
        return value


class RegionalReader:
    def __init__(self, manifest, release_id):
        self.manifest = Path(manifest).read_bytes()
        self.release_id = release_id
        self.sources = {}

    def pin(self, sources):
        self.sources = {region: DirectoryReader(meta["directory"]) for region, meta in sorted(sources.items())}

    def read(self, path):
        if path == MANIFEST:
            return self.manifest
        region = REGION_PATH.match(path)
        source = self.sources.get(region[1]) if region else None
        return source.read(path) if source else None

    def read_catalog(self, region, path):
        return self.sources[region].read(path)


class RegionalEngine(DecodedEngine):
    price_selection = None

    def pin(self, sources):
        if not isinstance(sources, dict) or not sources.keys() <= self.manifest["regions"].keys():
            raise ValueError("Expected scoped regional release paths")
        # The bridge is single-threaded. These pinned directories cannot be
        # evicted until the request's JSON has returned to Node.
        self.reader.reader.pin(sources)
        self.manifest["history_input_loaded"] = any(meta["history"] for meta in sources.values())
        self.manifest["search_index"] = "regional-compact-v2" if any(
            meta.get("index") == "regional-compact-v2" for meta in sources.values()
        ) else "regional-edges-v1"

    def basket(self, lines, regions, **kwargs):
        # F still validates and evaluates the basket. It only uses the
        # requested price rows, so unrelated decoded rows can be discarded.
        self.price_selection = {}
        if isinstance(lines, list) and len(lines) <= MAX_LINES:
            for line in lines:
                ident = line.get("product_id") if isinstance(line, dict) else None
                if isinstance(ident, str) and model.PRODUCT.fullmatch(ident):
                    self.price_selection.setdefault(model.bucket(ident), set()).add(ident)
        try:
            return super().basket(lines, regions, **kwargs)
        finally:
            self.price_selection = None

    def _promotion_records(self, region, store_id, store, ids, **kwargs):
        if store.get("promotion_index") != "store-bucket-v1":
            return super()._promotion_records(region, store_id, store, ids, **kwargs)
        groups, found = {}, {}
        for ident in ids:
            groups.setdefault(model.promo_bucket(ident), []).append(ident)
        for index, wanted in groups.items():
            path = model.promo_shard_path(region, store_id, index)
            found.update(self._selected_records(path, wanted, promotion_quote_record))
        if len(found) != len(ids):
            raise IntegrityError("Linked promotion is absent")
        return found

    def _read(self, path, *, required=False):
        price = PRICE_PATH.fullmatch(path)
        if price and self.price_selection is not None:
            return self._selected_records(path, self.price_selection[int(price[1], 16)])
        kind = CATALOG.fullmatch(path)
        if not kind:
            return super()._read(path, required=required)
        found = {}
        # Reuse the parsed index for each region and merge only the requested
        # catalog bucket. Never assemble (or retain) a national index.
        for region in self.reader.reader.sources:
            entries = self._decoded((region, path), lambda: self.reader.read_catalog(region, path), True)
            if kind[1] == "products":
                for ident, row in (entries or {}).items():
                    found.setdefault(ident, row)
                continue
            for row in entries or []:
                existing = found.get(row["id"])
                if existing is None:
                    found[row["id"]] = {**row, "listed_regions": [region]} if kind[1] == "search" else row
                elif kind[1] == "search":
                    existing["listed_regions"].append(region)
        return found if kind[1] == "products" else [found[key] for key in sorted(found)]
