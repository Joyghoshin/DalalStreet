"""
scripts/update_metric_history.py

Builds metric_history.json: a short trend (oldest to newest, up to 4 fiscal years) for the
metrics shown as mini-charts on the stock detail tiles.

    python scripts/update_metric_history.py --symbols-from /tmp/fundamentals.json --out /tmp/metric_history.json

Output:
    {"generated_utc": "...", "count": N, "failed": ["SYM", ...],
     "symbols": {"RELIANCE": {"trailingEps": [..], "bookValue": [..], ...}}}

Every series has at least 3 finite points. A metric that cannot be computed for a symbol is
left out, never filled with a guess. Units match what the overview API sends:
margins and ROE are fractions, debtToEquity is a percent, dividendYield is a percent.
"""
import argparse
import json
import math
import os
import sys
import time
from datetime import datetime, timezone

import pandas as pd

MIN_POINTS = 3
MAX_POINTS = 4


def _finite(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _row(df, names):
    """First matching row of a yfinance statement as {column_date: value}, or {}."""
    if df is None or getattr(df, "empty", True):
        return {}
    for name in names:
        if name in df.index:
            out = {}
            for col in df.columns:
                v = df.at[name, col]
                try:
                    v = float(v)
                except (TypeError, ValueError):
                    continue
                if math.isfinite(v):
                    out[col] = v
            if out:
                return out
    return {}


def _naive(ts):
    """A pandas Timestamp without a timezone."""
    ts = ts.tz_convert(None) if getattr(ts, "tzinfo", None) is not None else ts
    return ts.normalize()


def _close_on_or_before(close, when):
    """Last closing price on or before a date, or None."""
    if close is None or len(close) == 0:
        return None
    idx = close.index
    if getattr(idx, "tz", None) is not None:
        idx = idx.tz_convert(None)
    mask = idx <= when
    if not mask.any():
        return None
    v = float(close.values[mask][-1])
    return v if math.isfinite(v) and v > 0 else None


def _dividends_in_year(dividends, end):
    """Sum of dividends paid in the 365 days up to and including `end`."""
    if dividends is None or len(dividends) == 0:
        return 0.0
    idx = dividends.index
    if getattr(idx, "tz", None) is not None:
        idx = idx.tz_convert(None)
    start = end - pd.DateOffset(years=1)
    mask = (idx > start) & (idx <= end)
    return float(dividends.values[mask].sum())


def compute_history(income, balance, close, dividends) -> dict:
    """Pure function: yfinance annual statements and prices in, metric series out."""
    revenue = _row(income, ["Total Revenue", "Operating Revenue"])
    net_income = _row(income, ["Net Income", "Net Income Common Stockholders"])
    op_income = _row(income, ["Operating Income", "Total Operating Income As Reported"])
    eps = _row(income, ["Diluted EPS", "Basic EPS"])
    equity = _row(balance, ["Stockholders Equity", "Common Stock Equity", "Total Equity Gross Minority Interest"])
    debt = _row(balance, ["Total Debt"])
    shares = _row(balance, ["Ordinary Shares Number", "Share Issued"])

    dates = sorted(set(revenue) | set(eps) | set(equity) | set(net_income))
    dates = dates[-MAX_POINTS:]

    def series(fn):
        values = []
        for d in dates:
            try:
                v = fn(d)
            except (ZeroDivisionError, KeyError, ValueError):
                return None
            if v is None or not _finite(v):
                return None
            values.append(round(float(v), 6))
        return values if len(values) >= MIN_POINTS else None

    book = lambda d: equity[d] / shares[d] if shares[d] else None
    price = lambda d: _close_on_or_before(close, _naive(d))

    def pe(d):
        p = price(d)
        return p / eps[d] if p is not None and eps[d] > 0 else None

    def pb(d):
        p, b = price(d), book(d)
        return p / b if p is not None and b is not None and b > 0 else None

    def div_yield(d):
        p = price(d)
        if p is None:
            return None
        return _dividends_in_year(dividends, _naive(d)) / p * 100

    candidates = {
        "trailingEps": lambda d: eps[d],
        "totalRevenue": lambda d: revenue[d],
        "profitMargins": lambda d: net_income[d] / revenue[d],
        "operatingMargins": lambda d: op_income[d] / revenue[d],
        "returnOnEquity": lambda d: net_income[d] / equity[d] if equity[d] > 0 else None,
        "debtToEquity": lambda d: debt[d] / equity[d] * 100 if equity[d] > 0 else None,
        "bookValue": book,
        "trailingPE": pe,
        "priceToBook": pb,
        "dividendYield": div_yield,
    }
    out = {}
    for key, fn in candidates.items():
        s = series(fn)
        if s is not None:
            out[key] = s
    return out


def fetch_symbol(yf, symbol: str) -> dict:
    """Try the NSE ticker first, then BSE. Returns {} when nothing usable was found."""
    for suffix in (".NS", ".BO"):
        t = yf.Ticker(f"{symbol}{suffix}")
        try:
            income = t.income_stmt
            if income is None or income.empty:
                continue
            balance = t.balance_sheet
            hist = t.history(period="6y", auto_adjust=False)
            close = hist["Close"] if hist is not None and not hist.empty else None
            dividends = t.dividends
            result = compute_history(income, balance, close, dividends)
            if result:
                return result
        except Exception as e:  # one bad ticker must not stop the run
            print(f"  {symbol}{suffix}: {e}", file=sys.stderr)
    return {}


def load_symbols(path: str) -> list:
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    syms = data.get("symbols")
    if not isinstance(syms, dict) or not syms:
        raise SystemExit(f"No symbols found in {path}")
    return sorted(syms.keys())


def main(argv=None, yf_module=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols-from", required=True, help="fundamentals.json whose symbols to use")
    ap.add_argument("--out", required=True)
    ap.add_argument("--sleep", type=float, default=0.4, help="seconds between symbols")
    args = ap.parse_args(argv)

    yf = yf_module
    if yf is None:
        import yfinance as yf  # noqa: WPS433

    symbols = load_symbols(args.symbols_from)
    result, failed = {}, []
    for i, sym in enumerate(symbols, 1):
        hist = fetch_symbol(yf, sym)
        if hist:
            result[sym] = hist
        else:
            failed.append(sym)
        print(f"[{i}/{len(symbols)}] {sym}: {len(hist)} metrics")
        time.sleep(args.sleep)

    if not result:
        print("No symbol produced any history; not writing a file.", file=sys.stderr)
        return 1

    payload = {
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "count": len(result),
        "failed": failed,
        "symbols": result,
    }
    tmp = args.out + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, allow_nan=False, separators=(",", ":"))
    os.replace(tmp, args.out)
    print(f"Wrote {args.out}: {len(result)} symbols, {len(failed)} without history")
    return 0


if __name__ == "__main__":
    sys.exit(main())
