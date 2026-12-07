"""Refresh the bundled Ashkelon fallback with the same importer as the cloud job."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).with_name('ashkelon-feed')))
from import_prices import publish

if __name__ == '__main__':
    target = Path(__file__).resolve().parents[1] / 'hosting' / 'ashkelon.json.gz'
    raise SystemExit(2 if publish(target) else 0)
