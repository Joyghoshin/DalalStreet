"""
scripts/update_segments.py

Builds segments.json: revenue and profit by business segment, per financial year, for the Revenue Mix
section of the stock page. Source: BharatStock API (GET /v1/stocks/{ticker}/financials?period_type=annual),
which returns `segment_revenue` and `segment_results` as lists of {"segment", "value"} in rupees.

    BHARAT_API_KEY=... python scripts/update_segments.py --symbols-from /tmp/fundamentals.json \
        --out /tmp/segments.json [--previous /tmp/previous_segments.json] [--max-calls 60]

Output:
    {"generated_utc": "...", "count": N, "symbols": {"SWIGGY": {"fetched": "2026-12-11", "unit": "Cr",
        "years": [{"label": "FY26", "end": "2026-03-31",
                   "segments": [{"name": "Food Delivery", "revenue": 7839.0, "result": 1041.0}, ...]}]}}}

* Values are converted from rupees to crore (1 Cr = 10,000,000). "result" is the segment result (profit) as filed,
  or null when the company did not report one for that segment.
* Inter-segment eliminations and totals are dropped, so the figures are the segments themselves.
* A stock is fetched at most once every 90 days (its `fetched` date is kept, also for stocks with no segments), and a
  run spends at most --max-calls calls. Stocks never fetched before go first, then the oldest.
* If the key is missing, refused or out of credits the run stops calling and keeps the previous data.
"""
import argparse
import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timezone

BASE = os.getenv("BHARATSTOCK_BASE", "https://bharatstockapi.com")
CACHE_DAYS = 90
MAX_YEARS = 4
MAX_SEGMENTS = 12
CRORE = 10_000_000.0
SKIP_NAME = re.compile(r"inter[\s\-]*segment|eliminat|^less\b|^total\b|reconcil", re.I)


class ApiDead(Exception):
    """The key was refused or the credits ran out: stop calling for this run."""


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def fy_label(end: str):
    """'2026-03-31' -> 'FY26'; a non-March year end -> 'Sep 26'."""
    try:
        d = date.fromisoformat(end[:10])
    except Exception:
        return None
    if d.month == 3:
        return f"FY{d.year % 100:02d}"
    return f"{d.strftime('%b')} {d.year % 100:02d}"


def _items(raw):
    out = {}
    if isinstance(raw, list):
        for it in raw:
            if isinstance(it, dict) and isinstance(it.get("segment"), str):
                name = it["segment"].strip()
                v = _num(it.get("value"))
                if name and v is not None and name not in out:
                    out[name] = v
    return out


def build_year(rec):
    """One annual record -> {"label","end","segments"} or None."""
    if not isinstance(rec, dict):
        return None
    end = rec.get("period_end_date")
    label = fy_label(end) if isinstance(end, str) else None
    rev, res = _items(rec.get("segment_revenue")), _items(rec.get("segment_results"))
    if label is None or not rev:
        return None
    segs = []
    for name, v in rev.items():
        if SKIP_NAME.search(name) or v <= 0:
            continue
        r = res.get(name)
        segs.append({"name": name[:60], "revenue": round(v / CRORE, 2),
                     "result": None if r is None else round(r / CRORE, 2)})
    segs.sort(key=lambda s: -s["revenue"])
    segs = segs[:MAX_SEGMENTS]
    return {"label": label, "end": end[:10], "segments": segs} if segs else None


def build_entry(resp, today):
    """The API response -> an entry. Always an entry (years may be empty) so a miss is cached too."""
    data = resp.get("data") if isinstance(resp, dict) else None
    years, seen = [], set()
    for rec in data if isinstance(data, list) else []:
        y = build_year(rec)
        if y and y["label"] not in seen:
            seen.add(y["label"])
            years.append(y)
    years.sort(key=lambda y: y["end"], reverse=True)
    return {"fetched": today.isoformat(), "unit": "Cr", "years": years[:MAX_YEARS]}


def is_fresh(entry, today):
    try:
        return (today - date.fromisoformat(entry["fetched"])).days < CACHE_DAYS
    except Exception:
        return False


def http_get(key, symbol):
    if not BASE.startswith("https://"):
        raise ApiDead("base URL must be https")
    url = f"{BASE}/v1/stocks/{urllib.parse.quote(symbol, safe='')}/financials?period_type=annual"
    req = urllib.request.Request(url, headers={"X-API-Key": key, "User-Agent": "DalalStreet/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read(5_000_000).decode("utf-8")), True
    except urllib.error.HTTPError as e:
        if e.code in (401, 402, 403, 429):
            raise ApiDead(f"HTTP {e.code}")
        return None, e.code == 404  # 404 = the API does not know this stock: remember that
    except Exception:
        return None, False  # network trouble: try again next run


def load_json(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def main(argv=None, getter=None, today=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols-from", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--previous")
    ap.add_argument("--max-calls", type=int, default=60)
    ap.add_argument("--sleep", type=float, default=0.3)
    args = ap.parse_args(argv)

    today = today or datetime.now(timezone.utc).date()
    snap = load_json(args.symbols_from)
    syms = snap.get("symbols") if isinstance(snap, dict) else None
    if not isinstance(syms, dict) or not syms:
        raise SystemExit(f"No symbols found in {args.symbols_from}")
    prev = load_json(args.previous) if args.previous else None
    prev_syms = prev.get("symbols") if isinstance(prev, dict) and isinstance(prev.get("symbols"), dict) else {}

    key = os.getenv("BHARAT_API_KEY", "").strip()
    get = getter or (lambda s: http_get(key, s))
    result = {s: e for s, e in prev_syms.items() if s in syms and isinstance(e, dict)}

    todo = [s for s in sorted(syms) if not (s in result and is_fresh(result[s], today))]
    todo.sort(key=lambda s: (s in result, result.get(s, {}).get("fetched", ""), s))
    calls = updated = 0
    if not key and getter is None:
        print("No BHARAT_API_KEY: keeping the previous segment data.")
        todo = []
    for sym in todo:
        if calls >= args.max_calls:
            break
        calls += 1
        try:
            resp, definitive = get(sym)
        except ApiDead as e:
            print(f"BharatStock API stopped the run ({e}); keeping the previous data for the rest.")
            break
        if resp is not None:
            result[sym] = build_entry(resp, today)
            updated += 1
        elif definitive:
            result[sym] = {"fetched": today.isoformat(), "unit": "Cr", "years": []}
            updated += 1
        print(f"[{calls}] {sym}: {len(result[sym]['years']) if sym in result else 'error'}")
        time.sleep(args.sleep if getter is None else 0)

    if not result:
        print("No segment data at all; not writing a file.", file=sys.stderr)
        return 1
    with_data = sum(1 for e in result.values() if e.get("years"))
    payload = {"generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
               "count": with_data, "symbols": result}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"), allow_nan=False)
    print(f"Wrote {len(result)} symbols ({with_data} with segments), {updated} refreshed with {calls} calls")
    return 0


if __name__ == "__main__":
    sys.exit(main())
