"""Build the Jerusalem pilot catalog from the retailer's latest full files."""
import argparse
from datetime import datetime
import gzip
import json
import math
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen
import xml.etree.ElementTree as ET
import sys

sys.path.insert(0, str(Path(__file__).with_name('ashkelon-feed')))
from shufersal_source import CHAIN, TZ, latest_file
from import_prices import weighted_quote

BRANCHES = {2: ('שופרסל שלי', 'אגרון', 'אגרון 1'), 5: ('שופרסל שלי', 'קריית יובל', 'אורוגאי 3'), 45: ('שופרסל דיל', 'תלפיות', 'פייר קניג 35')}
DEST = Path(__file__).resolve().parents[1] / 'hosting' / 'shufersal.json'


def add_weights(rows, root, store):
    for item in root.iter('Item'):
        parsed = weighted_quote(item)
        if not parsed:
            continue
        code, (title, qty, unit, maker, cents, date) = parsed
        key = CHAIN + '-' + code
        row = rows.setdefault(key, [key, title, qty, unit, maker, []])
        row[-1].append([str(store), cents, date] + ([title] if title != row[1] else []))


def collect():
    products, prices, stores, weights = {}, {}, [], {}
    for store, (chain, name, street) in BRANCHES.items():
        filename, url = latest_file(store)
        stamp = datetime.strptime(filename[-18:-3], '%Y%m%d-%H%M%S').replace(tzinfo=TZ)
        with urlopen(url, timeout=60) as response:
            root = ET.fromstring(gzip.decompress(response.read()))
        if root.findtext('ChainID') != CHAIN or int(root.findtext('StoreID')) != store:
            raise ValueError(f'Unexpected identity in {filename}')
        add_weights(weights, root, store)
        count = 0
        for item in root.iter('Item'):
            def field(key):
                return (item.findtext(key) or '').strip()
            code, title = field('ItemCode'), field('ItemName')
            if field('bIsWeighted') != '0' or not code.isdigit() or not title:
                continue
            price = float(field('ItemPrice'))
            if not math.isfinite(price) or price <= 0:
                continue
            quantity = float(field('Quantity') or 0)
            products.setdefault(code, dict(barcode=code, name=title, quantity=quantity, unit=field('UnitQty'), manufacturer=field('ManufactureName')))
            prices.setdefault(code, []).append(dict(storeId=store, price=price, date=field('PriceUpdateTime')[:10]))
            count += 1
        if count < 1000:
            raise ValueError(f'Incomplete full file for store {store}: {count} items')
        stores.append(dict(id=store, chain=chain, parent='שופרסל', name=name, address=street + ', ירושלים',
                           verifiedAt=stamp.isoformat(), file=filename))
    return dict(capturedOn=datetime.now(TZ).date().isoformat(), city='ירושלים', stores=stores,
                products=list(products.values()), prices=prices, weights=list(weights.values()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=DEST)
    target = parser.parse_args().output
    catalog = collect()
    if target.exists():
        previous = {s['id']: s['verifiedAt'] for s in json.loads(target.read_text())['stores']}
        if any(s['verifiedAt'] < previous.get(s['id'], '') for s in catalog['stores']):
            raise ValueError('Source file older than the current catalog')
    with NamedTemporaryFile('w', encoding='utf-8', dir=target.parent, delete=False) as output:
        json.dump(catalog, output, ensure_ascii=False, allow_nan=False, separators=(',', ':'))
    Path(output.name).replace(target)
    print(f"{len(catalog['products']):,} packaged products in {len(catalog['stores'])} stores")


if __name__ == '__main__':
    main()
