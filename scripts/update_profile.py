"""
scripts/update_profile.py

Builds profile.json for the About Business section: the company description, location, employees, website and
the people list, from Yahoo's company profile (yfinance .info).

    python scripts/update_profile.py --symbols-from /tmp/fundamentals.json --out /tmp/profile.json \
        [--previous /tmp/previous_profile.json] [--max-stocks 80] [--log /tmp/profile.log]

Output:
    {"generated_utc": "...", "count": N, "symbols": {"COFORGE": {"fetched": "2026-12-13",
        "summary": "...", "sector": "Technology", "industry": "Information Technology Services",
        "city": "Gautam Buddha Nagar", "state": "", "country": "India", "website": "https://www.coforge.com",
        "employees": 26932,
        "people": [{"name": "Sudhir Singh", "title": "CEO & Executive Director", "age": 53}, ...]}}}

A company profile hardly changes, so each stock is fetched at most every 30 days; a run does --max-stocks of them
(stocks without a profile first). A failed fetch keeps the previous profile; 8 failures in a row stop the run.
"""
import argparse
import json
import re
import sys
import time
import urllib.parse
from datetime import date, datetime, timezone

CACHE_DAYS = 30
MAX_PEOPLE = 15
STOP_AFTER_FAILURES = 8
HONORIFICS = re.compile(r"^(mr|mrs|ms|miss|dr|prof|shri|smt|sh|er|ca|cs)\.?\s+", re.I)


def _s(v, limit):
    return re.sub(r"\s+", " ", v).strip()[:limit] if isinstance(v, str) else ""


def _int(v):
    return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and 0 < v < 10_000_000 else None


def clean_name(name):
    n = _s(name, 80)
    while True:                       # "Mr. Sudhir  Singh", "Dr. Ms. X"
        m = HONORIFICS.match(n)
        if not m:
            return n
        n = n[m.end():]


def _site(v):
    if isinstance(v, str):
        p = urllib.parse.urlparse(v.strip())
        if p.scheme in ("http", "https") and p.netloc and "." in p.netloc:
            return f"https://{p.netloc}"[:100]
    return ""


def from_info(info):
    """A profile entry from yfinance's info dict, or None when it has nothing worth showing."""
    if not isinstance(info, dict):
        return None
    people, seen = [], set()
    for o in info.get("companyOfficers") if isinstance(info.get("companyOfficers"), list) else []:
        if not isinstance(o, dict):
            continue
        name, title = clean_name(o.get("name")), _s(o.get("title"), 90)
        if not name or not title or name.lower() in seen:
            continue
        seen.add(name.lower())
        age = _int(o.get("age"))
        people.append({"name": name, "title": title, **({"age": age} if age and 18 <= age <= 100 else {})})
    entry = {"summary": _s(info.get("longBusinessSummary"), 1500), "sector": _s(info.get("sector"), 60),
             "industry": _s(info.get("industry"), 80), "city": _s(info.get("city"), 60), "state": _s(info.get("state"), 60),
             "country": _s(info.get("country"), 60), "website": _site(info.get("website")),
             "employees": _int(info.get("fullTimeEmployees")), "people": people[:MAX_PEOPLE]}
    return entry if (entry["summary"] or entry["people"] or entry["sector"]) else None


def yahoo_info(symbol):
    import yfinance as yf
    last = None
    for suffix in (".NS", ".BO"):
        try:
            info = yf.Ticker(f"{symbol}{suffix}").info
            if isinstance(info, dict) and (info.get("longBusinessSummary") or info.get("companyOfficers") or info.get("sector")):
                return info
        except Exception as e:
            last = e
    if last is not None:
        raise last
    return {}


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


def main(argv=None, getter=None, today=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols-from", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--previous")
    ap.add_argument("--max-stocks", type=int, default=80)
    ap.add_argument("--sleep", type=float, default=1.5)
    ap.add_argument("--log")
    args = ap.parse_args(argv)

    today = today or datetime.now(timezone.utc).date()
    snap = load_json(args.symbols_from)
    syms = snap.get("symbols") if isinstance(snap, dict) else None
    if not isinstance(syms, dict) or not syms:
        raise SystemExit(f"No symbols found in {args.symbols_from}")
    prev = load_json(args.previous) if args.previous else None
    prev_syms = prev.get("symbols") if isinstance(prev, dict) and isinstance(prev.get("symbols"), dict) else {}
    get = getter or yahoo_info
    result = {s: e for s, e in prev_syms.items() if s in syms and isinstance(e, dict)}
    todo = sorted((s for s in syms if not (s in result and is_fresh(result[s], today))),
                  key=lambda s: (s in result, result.get(s, {}).get("fetched", ""), s))

    done = streak = fails = 0
    errors = []
    for sym in todo[: max(args.max_stocks, 0)]:
        try:
            entry = from_info(get(sym))
            streak = 0
        except Exception as e:
            streak += 1
            fails += 1
            if len(errors) < 12:
                errors.append(f"{sym}: {type(e).__name__}: {str(e)[:200]}")
            print(f"{sym}: Yahoo error ({type(e).__name__})")
            if streak >= STOP_AFTER_FAILURES:
                print("Too many failures in a row: stopping; keeping previous data for the rest.")
                break
            continue
        result[sym] = {"fetched": today.isoformat(), **(entry or {"summary": "", "people": []})}
        done += 1
        print(f"{sym}: {'profile' if entry else 'no profile'}")
        if getter is None:
            time.sleep(args.sleep)

    if args.log:
        with open(args.log, "w", encoding="utf-8") as f:
            f.write(f"run {today.isoformat()}: fetched {done}, failures {fails}, previous {len(prev_syms)}, result {len(result)}\n"
                    + "\n".join(errors) + ("\n" if errors else ""))
    if not result:
        print("No profiles at all; not writing a file.", file=sys.stderr)
        return 1
    with_data = sum(1 for e in result.values() if e.get("summary") or e.get("people"))
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "count": with_data, "symbols": result},
                  f, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    print(f"Wrote {len(result)} symbols ({with_data} with data); {done} fetched")
    return 0


if __name__ == "__main__":
    sys.exit(main())
