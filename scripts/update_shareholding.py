"""
scripts/update_shareholding.py

Builds shareholding.json for the Ownership section: the share of each holder group by quarter. Source:
indianapi.in, GET /stock?name=<company>, whose response carries a "shareholding" list:

    [{"displayName": "Promoter" | "FII" | "MF" | "Other",
      "categories": [{"holdingDate": "2026-09-30", "percentage": "8.86"}, ...]}, ...]

    INDIANAPI_KEY=... python scripts/update_shareholding.py --symbols-from /tmp/fundamentals.json \
        --out /tmp/shareholding.json [--previous /tmp/previous_shareholding.json] [--max-calls 25]

Output:
    {"generated_utc": "...", "count": N, "symbols": {"SWIGGY": {"fetched": "2026-12-12", "source": "indianapi",
        "labels": {"dii": "MF / Insurance"},
        "quarters": [{"end": "2026-09-30", "promoters": 0.0, "fii": 8.86, "dii": 29.0, "public": 62.14}],
        "holders": []}}}

* The API's "MF" group is mutual funds and insurers only; other domestic institutions sit in "Other". So the
  column is labelled "MF / Insurance", not "MF + DII". The API gives no named holders, so "holders" is empty.
* A company with no promoters (the API returns an empty list) gets 0.0 when the other groups add up to about 100.
* Each stock is fetched at most once every 90 days (misses too), a run spends at most --max-calls credits, and a
  refused key or an out-of-credits answer stops the run and keeps the previous data.
* indianapi matches by name and may return a different company, so the answer is checked against the company's
  name and dropped if it does not fit.
"""
import argparse
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timezone

BASE = os.getenv("INDIANAPI_BASE", "https://stock.indianapi.in")
CACHE_DAYS = 90
MAX_QUARTERS = 24
GROUP_OF = {"promoter": "promoters", "fii": "fii", "mf": "dii", "other": "public"}
LABELS = {"dii": "MF / Insurance"}
IGNORE = {"limited", "ltd", "the", "of", "and", "&", "india", "indian", "company", "corporation", "corp"}


class ApiDead(Exception):
    """The key was refused or the credits ran out: stop calling for this run."""


def _pct(v):
    try:
        n = float(v)
    except (TypeError, ValueError):
        return None
    return round(n, 2) if math.isfinite(n) and 0 <= n <= 100 else None


def _day(v):
    try:
        return date.fromisoformat(str(v)[:10]).isoformat()
    except ValueError:
        return None


def convert(resp):
    """The /stock response -> a list of quarters (newest first), or [] when it has no usable shareholding."""
    groups = resp.get("shareholding") if isinstance(resp, dict) else None
    if not isinstance(groups, list):
        return []
    by_date, seen_groups = {}, set()
    for g in groups:
        if not isinstance(g, dict):
            continue
        key = GROUP_OF.get(str(g.get("displayName", "")).strip().lower())
        if key is None:
            continue
        seen_groups.add(key)
        for c in g.get("categories") if isinstance(g.get("categories"), list) else []:
            if not isinstance(c, dict):
                continue
            end, pct = _day(c.get("holdingDate")), _pct(c.get("percentage"))
            if end and pct is not None:
                by_date.setdefault(end, {})[key] = pct
    quarters = []
    for end, vals in by_date.items():
        row = {"end": end, "promoters": vals.get("promoters"), "fii": vals.get("fii"),
               "dii": vals.get("dii"), "public": vals.get("public")}
        # a company without promoters has an empty Promoter list: the other three then add up to ~100
        others = [row["fii"], row["dii"], row["public"]]
        if row["promoters"] is None and None not in others and sum(others) >= 99:
            row["promoters"] = 0.0
        if sum(v is not None for v in (row["promoters"], row["fii"], row["dii"], row["public"])) >= 3:
            quarters.append(row)
    quarters.sort(key=lambda q: q["end"], reverse=True)
    return quarters[:MAX_QUARTERS]


def _words(name):
    return [w for w in "".join(c if c.isalnum() else " " for c in str(name).lower()).split() if w not in IGNORE]


def looks_like(resp, long_name, symbol):
    """False when the response is clearly another company. Without a name in either side we accept it."""
    if not isinstance(resp, dict):
        return False
    got = resp.get("companyName") or resp.get("name") or resp.get("company_name")
    if not isinstance(got, str) or not got.strip() or not isinstance(long_name, str) or not long_name.strip():
        return True
    mine, theirs = _words(long_name), " ".join(_words(got))
    if not mine:
        return True
    return mine[0] in theirs or symbol.lower() in theirs.replace(" ", "")


def company_names(symbol, long_name):
    out = []
    if isinstance(long_name, str) and long_name.strip():
        words = [w for w in long_name.replace(".", " ").split() if w.lower() not in ("limited", "ltd", "the")]
        if words:
            out.append(" ".join(words))
    if symbol not in out:
        out.append(symbol)
    return out


def http_get(key, name):
    if not BASE.startswith("https://"):
        raise ApiDead("base URL must be https")
    url = f"{BASE}/stock?{urllib.parse.urlencode({'name': name})}"
    req = urllib.request.Request(url, headers={"X-Api-Key": key, "User-Agent": "DalalStreet/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return json.loads(r.read(8_000_000).decode("utf-8")), True
    except urllib.error.HTTPError as e:
        if e.code in (401, 402, 403, 429):
            raise ApiDead(f"HTTP {e.code}")
        return None, e.code == 404
    except Exception:
        return None, False


def is_fresh(entry, today):
    try:
        return (today - date.fromisoformat(entry["fetched"])).days < CACHE_DAYS
    except Exception:
        return False


def load_json(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def fetch_symbol(symbol, long_name, get, budget):
    """(entry or None, calls used). None = temporary failure, try again next run."""
    calls = 0
    for name in company_names(symbol, long_name):
        if calls >= budget:
            break
        calls += 1
        resp, definitive = get(name)
        if resp is None:
            if definitive:
                continue
            return None, calls
        if not looks_like(resp, long_name, symbol):
            continue
        q = convert(resp)
        if q:
            return {"quarters": q, "holders": [], "source": "indianapi", "labels": dict(LABELS)}, calls
    return {"quarters": [], "holders": [], "source": "indianapi", "labels": dict(LABELS)}, calls


def main(argv=None, getter=None, today=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols-from", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--previous")
    ap.add_argument("--max-calls", type=int, default=25)
    ap.add_argument("--sleep", type=float, default=0.4)
    args = ap.parse_args(argv)

    today = today or datetime.now(timezone.utc).date()
    snap = load_json(args.symbols_from)
    syms = snap.get("symbols") if isinstance(snap, dict) else None
    if not isinstance(syms, dict) or not syms:
        raise SystemExit(f"No symbols found in {args.symbols_from}")
    prev = load_json(args.previous) if args.previous else None
    prev_syms = prev.get("symbols") if isinstance(prev, dict) and isinstance(prev.get("symbols"), dict) else {}

    key = os.getenv("INDIANAPI_KEY", "").strip()
    get = getter or (lambda n: http_get(key, n))
    result = {s: e for s, e in prev_syms.items() if s in syms and isinstance(e, dict)}
    todo = [s for s in sorted(syms) if not (s in result and is_fresh(result[s], today))]
    todo.sort(key=lambda s: (s in result, result.get(s, {}).get("fetched", ""), s))
    if not key and getter is None:
        print("No INDIANAPI_KEY: keeping the previous shareholding data.")
        todo = []

    left, refreshed, spent = args.max_calls, 0, 0
    for sym in todo:
        if left < 1:
            break
        info = syms.get(sym)
        try:
            entry, used = fetch_symbol(sym, info.get("longName") if isinstance(info, dict) else None, get, left)
        except ApiDead as e:
            print(f"indianapi stopped the run ({e}); keeping the previous data for the rest.")
            break
        left -= used
        spent += used
        if entry is not None:
            entry["fetched"] = today.isoformat()
            result[sym] = entry
            refreshed += 1
        print(f"{sym}: {len(entry['quarters']) if entry else 'error'} quarters ({used} calls)")
        if getter is None:
            time.sleep(args.sleep)

    if not result:
        print("No shareholding data at all; not writing a file.", file=sys.stderr)
        return 1
    with_data = sum(1 for e in result.values() if e.get("quarters"))
    payload = {"generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
               "count": with_data, "symbols": result}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"), allow_nan=False)
    print(f"Wrote {len(result)} symbols ({with_data} with data); {refreshed} refreshed with {spent} calls")
    return 0


if __name__ == "__main__":
    sys.exit(main())
