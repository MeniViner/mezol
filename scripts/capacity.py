"""Read local counters only. Exit 2 above headroom or when evidence is missing."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
from contextlib import closing

LIMITS = dict(storage_bytes=5_000_000_000, class_a=300_000, class_b=3_000_000, serving_reads=1_000_000)
WINDOW = 32


def projection(usage, planned, limits):
    if set(planned) != set(LIMITS) or set(limits) != set(LIMITS):
        raise ValueError("all four budgets required")
    report = {}
    for key, ceiling in LIMITS.items():
        value, delta, cap = usage.get(key, 0), planned[key], limits[key]
        if any(type(x) is not int or x < 0 for x in (value, delta, cap)) or cap > ceiling:
            raise ValueError("invalid budget")
        peak = value + delta
        state = ("stop" if peak >= cap else "warning" if peak * 10 >= cap * 8
                 else "review" if peak * 10 > cap * 7 else "within")
        report[key] = dict(used=value, additional=delta, cap=cap, projected=peak, state=state)
    return report


def inspect(config, planned, now):
    if config.stat().st_size > 16384:
        raise ValueError("oversize")
    cfg = json.loads(config.read_bytes())
    root = Path(cfg['runtime_dir'])
    ledger = root/'usage.sqlite3'
    if (not root.is_absolute() or cfg.get('backend','local') != 'local' or not ledger.is_file()
            or ledger.is_symlink() or not (root/'objects').is_dir()):
        raise ValueError("expected a local measured namespace")
    with closing(sqlite3.connect(ledger.as_uri()+'?mode=ro', uri=True)) as db:
        used = dict(db.execute("SELECT metric, SUM(amount) FROM usage WHERE day>=? GROUP BY metric",
                               (int(now.timestamp() // 86400) - WINDOW + 1,)))
    size = 0
    for path in (root/'objects').rglob('*'):
        if path.is_symlink():
            raise ValueError("symlink in object store")
        if path.is_file():
            size += path.stat().st_size
    used['storage_bytes'] = size
    result = projection(used, planned, {**LIMITS, **cfg.get('limits',{})})
    stop = (root/'STOP').exists() or (root/'STOP').is_symlink()
    return dict(window_days=WINDOW, measured_at=now.isoformat(), scope='one_local_namespace',
                operator_stop=stop, counters=result, provider_bill_verified=False,
                within_headroom=not stop and all(row['state']=='within' for row in result.values()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config",type=Path)
    for name in LIMITS:
        parser.add_argument('--additional-'+name.replace('_','-'), dest=name, type=int, required=True)
    args = parser.parse_args()
    try:
        result = inspect(args.config, {k:getattr(args,k) for k in LIMITS}, datetime.now(timezone.utc))
    except (OSError, KeyError, AttributeError, ValueError, TypeError, sqlite3.Error):
        result = dict(within_headroom=False, reason="invalid_input_or_missing_counters")
    print(json.dumps(result, sort_keys=True))
    return 0 if result['within_headroom'] else 2


if __name__ == '__main__':
    raise SystemExit(main())
