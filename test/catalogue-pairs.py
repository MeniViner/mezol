"""Score exact trade-item identification on a local Ashkelon release, never infer substitutions."""
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import zipfile

sys.path.append(str(Path(__file__).resolve().parents[1] / "serving"))
from backfill_identity import backfill, evaluate_pairs, summary
from retailer_reader import DecodedEngine

# Manufacturer barcode and mass, read separately from price files. This
# small development sample is not a blind estimate of national accuracy.
SHUFERSAL = '7290027600007:2:14'
RAMI = '7290058140886:1:56'
OSHER = '7290103152017:1:22'
PRODUCTS = [
    # https://soglowek.co.il/מוצר/קבנוס-ונקניק-שלם/קבנוס/קבנוס-מעודן-135-גרם/
    ('7290012227912', 'מעודן', 135, RAMI),
    # https://soglowek.co.il/מוצר/קבנוס-ונקניק-שלם/קבנוס/קבנוס-פפרוני-135-גרם/
    ('7290109581101', 'פפרוני', 135, RAMI),
    # https://soglowek.co.il/מוצר/נקניק-ארוז/דק-דק-דק/פסטרמה-בדבש-120-גרם-דק-דק-דק/
    ('7290012227974', 'בדבש', 120, OSHER),
    # https://soglowek.co.il/מוצר/טבע/שניצל-וחטיפים-מן-הצומח/נאגטס-מן-הצומח-1-קג-בדצ/
    ('7290109580470', 'נאגטס', 1000, RAMI),
]


class Archive:
    release_id = None

    def __init__(self, archive):
        self.archive = archive

    def read(self, path):
        if path not in self.archive.NameToInfo:
            return None
        if self.archive.getinfo(path).file_size > 16_000_000:
            raise ValueError("Oversized serving object")
        return self.archive.read(path)


def records(root, manifest):
    for key, meta in manifest['regions'].items():
        path = root / (key + '.zip')
        if path.resolve().parent != root or path.stat().st_size != meta['bytes']:
            raise ValueError('Partition path or size mismatch')
        with path.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != meta['sha256']:
                raise ValueError('Partition digest mismatch')
            stream.seek(0)
            with zipfile.ZipFile(stream) as archive:
                yield from DecodedEngine(Archive(archive)).identity_rows()


def score(root):
    manifest = (root / 'manifest.json').read_bytes()
    release = hashlib.sha256(manifest).hexdigest()
    db = sqlite3.connect(':memory:')
    backfill(db, release, records(root, json.loads(manifest)))

    def find(store, item):
        code, token, grams, _ = item
        # Select by raw retailer code, independently of the resolved GTIN,
        # alias decision, suggested groups or generated canonical identifier.
        saved = db.execute('SELECT store_id, source_id, raw_product FROM aliases_v1 '
                           'WHERE release_id=? AND store_id=? AND retailer_sku=?',
                           (release, 'mezol:store:v1:' + store, code)).fetchone()
        if not saved:
            raise ValueError('Missing label target ' + code)
        raw = json.loads(saved[2])
        valid_sizes = {(str(grams), 'גרם')}
        if grams == 1000:
            valid_sizes.update({('1', 'ק"ג'), ('1', 'קילוגרם')})
        if (raw['manufacturer'] != 'זוגלובק' or token not in raw['name']
                or (raw['quantity'], raw['quantity_unit']) not in valid_sizes):
            raise ValueError('Trade label changed ' + code + ' ' + str(raw['quantity_unit']))
        return saved[:2]

    labels = [dict(release_id=release, left=find(SHUFERSAL, a), right=find(b[3], b),
                   equivalent=a[0] == b[0]) for a in PRODUCTS for b in PRODUCTS]
    print(release, evaluate_pairs(db, release, labels))
    print(summary(db, release))
    db.close()


if __name__ == '__main__':
    score(Path(sys.argv[1]).resolve())
