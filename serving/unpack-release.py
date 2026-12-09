"""Extract a verified archive into a new private directory."""
import argparse
from pathlib import Path
import re
import shutil
from zipfile import ZIP_STORED, ZipFile


def unpack(archive, target, max_bytes=16_000_000):
    if max_bytes not in (16_000_000, 24_000_000) or archive.stat().st_size > max_bytes:
        raise ValueError("Release archive exceeds transport limit")
    seen = set()
    size = 0
    with ZipFile(archive) as source:
        for entry in source.infolist():
            name = entry.filename
            parts = name.split('/')
            if (name != 'retailer-release.json' and (len(parts) < 2 or parts[0] not in {'serving', 'history'})):
                raise ValueError('Unexpected release path')
            if (name in seen or any(part in {'.', '..'} or not re.fullmatch(r'[a-zA-Z0-9_%:.-]+', part)
                                   for part in parts) or entry.compress_type != ZIP_STORED or
                    entry.file_size != entry.compress_size):
                raise ValueError('Invalid release member')
            seen.add(name)
            size += entry.file_size
            if len(seen) > 8192 or size > max_bytes:
                raise ValueError('Release archive exceeds limits')
            output = target / name
            output.parent.mkdir(parents=True, exist_ok=True)
            with source.open(entry) as stream, output.open('xb') as file:
                shutil.copyfileobj(stream, file)
    if 'serving/mezol/v1/manifest.json' not in seen or 'retailer-release.json' not in seen:
        raise ValueError('Release archive is incomplete')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("--max-bytes", type=int, default=16_000_000, choices=(16_000_000, 24_000_000))
    args = parser.parse_args()
    unpack(args.archive, args.target, args.max_bytes)
