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
from product_identity import compatible

CACHE_BYTES = 6_000_000
CACHE_OBJECTS = 192
CATALOG = re.compile(r"serving/mezol/v1/catalog/(search|barcode|products)/[0-9a-f]{2}\.json\.gz")
REGION_PATH = re.compile(r"(?:serving/mezol/v1/regions|history/mezol/v1)/([^/]+)/")
PRICE_PATH = re.compile(r"serving/mezol/v1/regions/[^/]+/prices/([0-9a-f]{2})\.json\.gz")
PROMO_PATH = re.compile(r"serving/mezol/v1/regions/[^/]+/promotions/([^/]+)(?:/[0-9a-f]{2})?\.json\.gz")


def partition_provenance(manifest):
    """Read W03's optional sidecar without interpreting it as an eligibility claim."""
    if "partition_provenance_v1" not in manifest:
        return None
    value = manifest["partition_provenance_v1"]
    if not isinstance(value, dict):
        raise IntegrityError("Invalid partition provenance object")
    return value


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
        self.partition_provenance_v1 = partition_provenance(self.manifest)

    def identity_rows(self):
        """Offline shadow backfill only. Read original offers, never a joined catalog."""
        for region in sorted(self.manifest["regions"]):
            if not model.REGION.fullmatch(region):
                raise IntegrityError("Invalid source region")
            stores = self._read(model.store_path(region), required=True)["stores"]
            for index in range(self.manifest["buckets"]):
                shard = self._read(model.price_path(region, index))
                for ident, row in (shard or {}).items():
                    product = row["product"]
                    if not model.PRODUCT.fullmatch(ident) or ident != product["id"] or model.bucket(ident) != index:
                        raise IntegrityError("Misbound source product")
                    for store_id, offer in row["stores"].items():
                        if store_id not in stores or product.get("store_id") not in (None, store_id):
                            raise IntegrityError("Misbound source store")
                        yield region, store_id, stores[store_id], product, offer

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
        path = key if isinstance(key, str) else key[-1]
        if isinstance(path, str) and PROMO_PATH.fullmatch(path) and isinstance(value.get("records"), dict):
            value["records"] = PromotionRecords(value["records"], key, self._decoded)
        self._remember(key, value)
        self.parse_ms += (perf_counter() - start) * 1000
        return value

    def _remember(self, key, value):
        previous = self.decoded.pop(key, None)
        if previous is not None:
            self.cached_bytes -= previous[1]
        size = retained_bytes(value) + retained_bytes(key) + 128
        if size <= CACHE_BYTES:
            while self.decoded and (self.cached_bytes + size > CACHE_BYTES or len(self.decoded) >= CACHE_OBJECTS):
                _, (_, removed) = self.decoded.popitem(last=False)
                self.cached_bytes -= removed
            self.decoded[key] = value, size
            self.cached_bytes += size

    def _selected_records(self, path, ids, project=None, *, partition=None):
        found, pending = {}, []
        file = (partition, path) if partition else path
        for ident in dict.fromkeys(ids):
            key = (file, ident)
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
        body = self.reader.read_partition(partition, path) if partition else self.reader.read(path)
        shard = strict_json(inflate(body, 6_000_000)) if body is not None else {}
        for ident in pending:
            value = shard.get(ident)
            if value is not None and project:
                value = project(value)
            self._remember((file, ident), value)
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
        self.markets = {}
        self.store_partitions = {}
        self.source_regions = {}

    def pin(self, sources):
        self.sources = {key: DirectoryReader(meta["directory"]) for key, meta in sorted(sources.items())}
        self.markets, self.store_partitions, self.source_regions = {}, {}, {}
        self.provenance_by_partition = {}
        for key in self.sources:
            meta = sources[key]
            provenance = partition_provenance(meta)
            if provenance is not None:
                self.provenance_by_partition[key] = provenance
            self.markets.setdefault(meta["region"], []).append(key)
            self.source_regions[key] = meta["region"]
            for store in meta["store_ids"]:
                self.store_partitions[store] = key

    def read(self, path):
        return self.manifest if path == MANIFEST else None

    def read_partition(self, key, path):
        return self.sources[key].read(path)


class RegionalEngine(DecodedEngine):
    price_selection = None
    history_selection = None

    def identity_rows(self):
        # Each partition can carry different raw labels for one source ID.
        for source in self.reader.reader.sources.values():
            yield from DecodedEngine(source).identity_rows()

    def pin(self, sources):
        if not isinstance(sources, dict) or any(
            meta["region"] not in self.manifest["regions"] for meta in sources.values()
        ):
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
        partition = self.reader.reader.store_partitions[store_id]
        for ident in ids:
            groups.setdefault(model.promo_bucket(ident), []).append(ident)
        for index, wanted in groups.items():
            path = model.promo_shard_path(region, store_id, index)
            found.update(self._selected_records(path, wanted, promotion_quote_record, partition=partition))
        if len(found) != len(ids):
            raise IntegrityError("Linked promotion is absent")
        return found

    def history(self, ident, regions, **kwargs):
        self.history_selection = {ident} if isinstance(ident, str) else None
        try:
            return super().history(ident, regions, **kwargs)
        finally:
            self.history_selection = None

    def _partition(self, key, path):
        # Optional catalog buckets are sparse in small regional partitions.
        # Cache a confirmed miss only within the immutable pin. Read errors
        # propagate, and required price and store objects never use this path
        # for negative caching.
        cache_key = (key, path)
        value = self._decoded(cache_key, lambda: self.reader.read_partition(key, path), True)
        if value is None and cache_key not in self.decoded and CATALOG.fullmatch(path):
            self._remember(cache_key, None)
        return value

    def _catalog(self, path, kind):
        found = {}
        # Reuse the parsed index for each region and merge only the requested
        # catalog bucket. Never assemble (or retain) a national index.
        for key, region in self.reader.reader.source_regions.items():
            entries = self._partition(key, path)
            if kind == "products":
                for ident, row in (entries or {}).items():
                    if ident in found and not compatible(found[ident], row):
                        raise IntegrityError("Conflicting product metadata")
                    found.setdefault(ident, row)
                continue
            for row in entries or []:
                existing = found.get(row["id"])
                if existing is None:
                    found[row["id"]] = {**row, "listed_regions": [region]} if kind == "search" else row
                elif not compatible(existing, row, posting=True):
                    raise IntegrityError("Conflicting catalog entries")
                elif kind == "search" and region not in existing["listed_regions"]:
                    existing["listed_regions"].append(region)
        return found if kind == "products" else [found[key] for key in sorted(found)]

    def _market_prices(self, keys, path, bucket):
        found = {}
        for key in keys:
            shard = self._partition(key, path) if self.price_selection is None else self._selected_records(
                path, self.price_selection[bucket], partition=key
            )
            for ident, row in (shard or {}).items():
                existing = found.get(ident)
                if existing is None:
                    found[ident] = row
                else:
                    if (not existing["stores"].keys().isdisjoint(row["stores"])
                            or not compatible(existing["product"], row["product"])):
                        raise IntegrityError("Conflicting records for one basket product")
                    found[ident] = {**existing, "stores": existing["stores"] | row["stores"]}
        return found

    def _read(self, path, *, required=False):
        catalog = CATALOG.fullmatch(path)
        if catalog:
            return self._catalog(path, catalog[1])
        market = REGION_PATH.match(path)
        if market:
            reader = self.reader.reader
            keys = reader.markets.get(market[1], [])
            price = PRICE_PATH.fullmatch(path)
            promo = PROMO_PATH.fullmatch(path)
            if price:
                return self._market_prices(keys, path, int(price[1], 16))
            if promo:
                key = reader.store_partitions.get(promo[1])
                found = self._partition(key, path) if key else None
                if found is not None or not required:
                    return found
            elif path == model.store_path(market[1]) and keys:
                found = {"stores": {}, "unresolved_stores": {}}
                for key in keys:
                    shard = self._partition(key, path)
                    if shard is None:
                        raise IntegrityError("Missing partition store directory")
                    for category in found:
                        if not found[category].keys().isdisjoint(shard[category]):
                            raise IntegrityError("A store appears in conflicting partitions")
                        found[category].update(shard[category])
                return found
            elif path.startswith("history/"):
                found = {}
                for key in keys:
                    shard = self._partition(key, path) if self.history_selection is None else self._selected_records(
                        path, self.history_selection, partition=key
                    )
                    for ident, events in (shard or {}).items():
                        found.setdefault(ident, []).extend(events)
                return found
        return super()._read(path, required=required)
