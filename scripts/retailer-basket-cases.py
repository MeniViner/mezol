"""Select complete real-data basket cases from an already verified regional ZIP."""
import argparse
import gzip
from itertools import combinations
import json
import re
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile


def packaged_prices(bundle, region):
    segment = f'serving/mezol/v1/regions/{region}/prices/'
    eligible = {}
    with ZipFile(bundle) as archive:
        for name in sorted(archive.namelist()):
            if not name.startswith(segment) or not name.endswith('.json.gz'):
                continue
            if archive.getinfo(name).compress_type != ZIP_STORED:
                raise ValueError('Expected a stored regional price shard')
            with gzip.GzipFile(fileobj=archive.open(name)) as stream:
                payload = stream.read(6_000_001)
                if len(payload) > 6_000_000:
                    raise ValueError('Price shard exceeds the serving decode limit')
                for product, row in json.loads(payload).items():
                    if row['product']['weighted']:
                        continue
                    for store, offer in row['stores'].items():
                        if offer['price_basis'] == 'package' and type(offer['price_cents']) is int and offer['price_cents'] > 0:
                            eligible.setdefault(store, set()).add(product)
    return eligible


def select(eligible):
    pairs = []
    for left, right in combinations(sorted(eligible), 2):
        # Verified canonical IDs use the chain GLN as the fourth component.
        if not all(re.fullmatch(r'mezol:store:v1:[0-9]{13}:[0-9]+:[0-9]+', store) for store in (left, right)):
            raise ValueError('Invalid canonical store identity')
        separate_chains = left.split(':')[3] != right.split(':')[3]
        intersection = eligible[left] & eligible[right]
        pairs.append((separate_chains, len(intersection), left, right, intersection))

    cases = {}
    for size in (6, 30, 50):
        qualified = [candidate for candidate in pairs if candidate[1] >= size and (size != 6 or candidate[0])]
        if not qualified:
            raise ValueError(f'No exact complete basket for {size} products across eligible stores')
        _, _, left, right, intersection = max(qualified, key=lambda item: item[:4])
        # Deterministic sample across the eligible variant identifiers.
        items = sorted(intersection)
        chosen = [items[index * len(items) // size] for index in range(size)]
        cases[str(size)] = {
            'stores': [left, right], 'expectedComplete': 2,
            'lines': [{'product_id': ident, 'quantity': '2'} for ident in chosen],
        }
    return cases


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('region')
    args = parser.parse_args()
    if not re.fullmatch('[a-z][a-z0-9-]{0,39}', args.region) or args.archive.stat().st_size > 24_000_000:
        parser.error('Expected a bounded regional archive')
    print(json.dumps({'region': args.region, 'baskets': select(packaged_prices(args.archive, args.region))}))
