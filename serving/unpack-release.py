"""Extract a verified archive into a new private directory."""
import argparse
import os
from pathlib import Path
import re
import shutil
from zipfile import ZIP_STORED, ZipFile


MEMBER_PATH = re.compile(r"[a-zA-Z0-9_%:.-]+(?:/[a-zA-Z0-9_%:.-]+)*")


def unpack(archive, target, max_bytes=16_000_000):
    if max_bytes not in (16_000_000, 24_000_000) or archive.stat().st_size > max_bytes:
        raise ValueError("Release archive exceeds transport limit")
    seen = set()
    size = 0
    with ZipFile(archive) as source:
        entries = source.infolist()
        if len(entries) > 8192:
            raise ValueError('Release archive exceeds limits')
        for entry in entries:
            name = entry.filename
            if name != 'retailer-release.json' and not name.startswith(('serving/', 'history/')):
                raise ValueError('Unexpected release path')
            if (name != entry.orig_filename or name in seen or not MEMBER_PATH.fullmatch(name) or
                    any(part in {'.', '..'} for part in name.split('/')) or entry.compress_type != ZIP_STORED or
                    entry.file_size != entry.compress_size):
                raise ValueError('Invalid release member')
            seen.add(name)
            size += entry.file_size
            if size > max_bytes:
                raise ValueError('Release archive exceeds limits')
        if not {'serving/mezol/v1/manifest.json', 'retailer-release.json'} <= seen:
            raise ValueError('Release archive is incomplete')

        # Most files share the same shard directories. Create each parent once
        # after validating the central directory and before copying member data.
        os.makedirs(target, exist_ok=True)
        parents = {''}
        for entry in entries:
            name = entry.filename
            parent = name.rpartition('/')[0]
            if parent not in parents:
                os.makedirs(os.path.join(target, parent), exist_ok=True)
                parents.add(parent)
            with source.open(entry) as stream, open(os.path.join(target, name), 'xb') as file:
                shutil.copyfileobj(stream, file)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("--max-bytes", type=int, default=16_000_000, choices=(16_000_000, 24_000_000))
    args = parser.parse_args()
    unpack(args.archive, args.target, args.max_bytes)
