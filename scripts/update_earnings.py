"""
scripts/update_earnings.py

Builds earnings.json for the Earnings History section: for every result day, the quarter, revenue, profit,
revenue growth and how the share price moved around the announcement.

    python scripts/update_earnings.py --symbols-from /tmp/fundamentals.json --financials /tmp/financials.json \
        --out /tmp/earnings.json [--previous /tmp/previous_earnings.json] [--max-stocks 70]

Sources
* Result dates: Yahoo's earnings calendar (only dates that have a reported EPS, i.e. results that happened).
  Yahoo can be a day or two off the exchange filing, and the section says so.
* Close before / after: daily closes (6 years). Before = last close before the result date; after = close of the
  next trading day after it, so a result released during or after market hours is covered either way.
* Revenue, profit, growth: financials.json (quarterly income statement, Indian-rupee reporters only; crore rupees).
  Only about 8 quarters exist there, so older result days show "–" for those columns but keep the price move.

Output:
    {"generated_utc": "...", "count": N, "symbols": {"COFORGE": {"fetched": "2026-12-12", "rows": [
        {"end": "2026-09-30", "date": "2026-10-23", "revenue": 6171.0, "pat": 588.0, "rev_yoy": 53.6,
         "before": 1908.8, "after": 2045.0, "move": 7.1}, ...]}}}   (newest first)

Each stock is fetched at most once every 7 days (a run does --max-stocks of them, missing ones first); stocks not
fetched this run keep their rows and only get revenue/profit refreshed from financials.json. Any Yahoo failure keeps
the previous data; five failures in a row stop the run (rate limit).
"""
import argparse
import bisect
import json
import math
import sys
import time
from datetime import date, datetime, timedelta, timezone

CACHE_DAYS = 7
MAX_ROWS = 40
MAX_LAG_DAYS = 100      # a result date more than this long after the quarter end is not that quarter's result
MIN_LAG_DAYS = 7        # results never come within a week of the quarter end
MAX_GAP_DAYS = 7        # closes must exist within a week on both sides of the result date
STOP_AFTER_FAILURES = 5


def _fin(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def quarter_end_for(d: date):
    """Latest calendar quarter end that is at least MIN_LAG_DAYS before d, or None if the date is too late for it."""
    y = d.year
    ends = [date(y - 1, 12, 31), date(y, 3, 31), date(y, 6, 30), date(y, 9, 30), date(y, 12, 31)]
    cands = [e for e in ends if (d - e).days >= MIN_LAG_DAYS]
    if not cands:
        return None
    e = cands[-1]
    return e if (d - e).days <= MAX_LAG_DAYS else None


def pick_result_dates(dates, today: date):
    """{quarter end: result date}: one date per quarter (the earliest plausible one), none in the future."""
    out = {}
    for d in sorted(dates):
        if d > today:
            continue
        e = quarter_end_for(d)
        if e is not None and e not in out:
            out[e] = d
    return out


def price_move(dates_sorted, closes, d: date):
    """(close before, close after, move %) around result date d, or None."""
    i = bisect.bisect_left(dates_sorted, d)           # first close on/after d
    if i == 0:
        return None
    before_day, before = dates_sorted[i - 1], closes[i - 1]
    j = bisect.bisect_right(dates_sorted, d)          # first close strictly after d
    if j >= len(dates_sorted):
        return None
    after_day, after = dates_sorted[j], closes[j]
    if (d - before_day).days > MAX_GAP_DAYS or (after_day - d).days > MAX_GAP_DAYS or before <= 0:
        return None
    return round(before, 2), round(after, 2), round((after / before - 1) * 100, 1)


def fin_lookup(fin):
    """({quarter end: revenue}, {quarter end: profit}) in crore rupees, or ({}, {}) when not an INR reporter."""
    try:
        if not isinstance(fin, dict) or fin.get("currency") != "INR":
            return {}, {}
        inc = fin["quarterly"]["income"]
        ends = [date.fromisoformat(p["end"]) for p in inc["periods"]]
        rows = {r["id"]: r["values"] for r in inc["rows"]}
    except Exception:
        return {}, {}

    def series(*ids):
        for i in ids:
            vals = rows.get(i)
            if isinstance(vals, list) and len(vals) == len(ends):
                return {e: _fin(v) for e, v in zip(ends, vals)}
        return {}
    return series("revenue"), series("pat", "netprofit")


def _near(series, target: date, slack=12):
    for e, v in series.items():
        if abs((e - target).days) <= slack and v is not None:
            return v
    return None


def join_fin(row, revenue, profit):
    end = date.fromisoformat(row["end"])
    rev, pat = _near(revenue, end, 5), _near(profit, end, 5)
    prior = _near(revenue, _year_ago(end), 12)
    row["revenue"] = None if rev is None else round(rev, 1)
    row["pat"] = None if pat is None else round(pat, 1)
    row["rev_yoy"] = round((rev / prior - 1) * 100, 1) if rev is not None and prior and prior > 0 else None
    return row


def _year_ago(d: date):
    try:
        return d.replace(year=d.year - 1)
    except ValueError:
        return d.replace(year=d.year - 1, day=28)


def build_rows(result_dates, dates_sorted, closes, fin, today: date):
    revenue, profit = fin_lookup(fin)
    rows = []
    for end, d in sorted(pick_result_dates(result_dates, today).items(), reverse=True):
        mv = price_move(dates_sorted, closes, d)
        row = {"end": end.isoformat(), "date": d.isoformat(), "before": None, "after": None, "move": None}
        if mv:
            row["before"], row["after"], row["move"] = mv
        join_fin(row, revenue, profit)
        rows.append(row)
    return rows[:MAX_ROWS]


def refresh_rows(rows, fin):
    revenue, profit = fin_lookup(fin)
    out = []
    for r in rows:
        try:
            out.append(join_fin(dict(r), revenue, profit))
        except Exception:
            out.append(r)
    return out


def yahoo_fetch(symbol: str):
    """(result dates, close dates, closes) or None. Tries the NSE ticker, then BSE."""
    import yfinance as yf
    last = None
    for suffix in (".NS", ".BO"):
        try:
            t = yf.Ticker(f"{symbol}{suffix}")
            hist = t.history(period="6y", auto_adjust=False)
            if hist is None or hist.empty:
                continue
            idx = [ts.date() for ts in hist.index]
            closes = [float(c) for c in hist["Close"]]
            ed = t.get_earnings_dates(limit=40)
            dates = []
            if ed is not None and not ed.empty and "Reported EPS" in ed.columns:
                for ts, v in zip(ed.index, ed["Reported EPS"]):
                    if v == v and v is not None:          # not NaN: the result is out
                        dates.append(ts.date())           # date in the exchange's own time zone as Yahoo gives it
            return dates, idx, closes
        except Exception as e:
            last = e
    if last is not None:
        raise last
    return None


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


def main(argv=None, fetcher=None, today=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols-from", required=True)
    ap.add_argument("--financials")
    ap.add_argument("--out", required=True)
    ap.add_argument("--previous")
    ap.add_argument("--max-stocks", type=int, default=70)
    ap.add_argument("--sleep", type=float, default=1.0)
    ap.add_argument("--log", help="write a short diagnostics file (first errors, counts) here")
    args = ap.parse_args(argv)

    today = today or datetime.now(timezone.utc).date()
    snap = load_json(args.symbols_from)
    syms = snap.get("symbols") if isinstance(snap, dict) else None
    if not isinstance(syms, dict) or not syms:
        raise SystemExit(f"No symbols found in {args.symbols_from}")
    fins = (load_json(args.financials) or {}).get("symbols", {}) if args.financials else {}
    prev = load_json(args.previous) if args.previous else None
    prev_syms = prev.get("symbols") if isinstance(prev, dict) and isinstance(prev.get("symbols"), dict) else {}
    fetch = fetcher or yahoo_fetch

    result = {s: e for s, e in prev_syms.items() if s in syms and isinstance(e, dict) and isinstance(e.get("rows"), list)}
    todo = [s for s in sorted(syms) if not (s in result and is_fresh(result[s], today))]
    todo.sort(key=lambda s: (s in result, result.get(s, {}).get("fetched", ""), s))

    done = failures = 0
    errors = []
    for sym in todo[: max(args.max_stocks, 0)]:
        try:
            got = fetch(sym)
        except Exception as e:
            failures += 1
            print(f"{sym}: Yahoo error ({type(e).__name__}: {str(e)[:200]})")
            if len(errors) < 12:
                errors.append(f"{sym}: {type(e).__name__}: {str(e)[:400]}")
            if failures >= STOP_AFTER_FAILURES:
                print("Too many failures in a row: stopping (rate limit?); keeping previous data for the rest.")
                break
            continue
        failures = 0
        if got is None:
            rows = []
        else:
            dates, day_list, closes = got
            order = sorted(range(len(day_list)), key=lambda i: day_list[i])
            rows = build_rows(dates, [day_list[i] for i in order], [closes[i] for i in order], fins.get(sym), today)
        result[sym] = {"fetched": today.isoformat(), "rows": rows}
        done += 1
        print(f"{sym}: {len(rows)} result days")
        if fetcher is None:
            time.sleep(args.sleep)

    for sym, entry in result.items():             # stocks not fetched today still get fresh revenue / profit
        if entry.get("fetched") != today.isoformat():
            entry["rows"] = refresh_rows(entry["rows"], fins.get(sym))

    if args.log:
        with open(args.log, "w", encoding="utf-8") as f:
            f.write(f"run {today.isoformat()}: tried {min(len(todo), max(args.max_stocks, 0))}, fetched {done}, "
                    f"previous symbols {len(prev_syms)}, result symbols {len(result)}\n")
            f.write("\n".join(errors) + ("\n" if errors else ""))
    if not result:
        print("No earnings data at all; not writing a file.", file=sys.stderr)
        return 1
    with_rows = sum(1 for e in result.values() if e["rows"])
    payload = {"generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
               "count": with_rows, "symbols": result}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"), allow_nan=False)
    print(f"Wrote {len(result)} symbols ({with_rows} with rows); {done} fetched this run")
    return 0


if __name__ == "__main__":
    sys.exit(main())
