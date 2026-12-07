"""
scripts/update_metric_history.py

Builds metric_history.json: a short trend (oldest to newest, up to 4 fiscal years) for the
metrics shown as mini-charts on the stock detail tiles.

    python scripts/update_metric_history.py --symbols-from /tmp/fundamentals.json --out /tmp/metric_history.json

Output:
    {"generated_utc": "...", "count": N, "failed": ["SYM", ...],
     "symbols": {"RELIANCE": {"trailingEps": [..], "bookValue": [..], ...}}}

Every series has at least 3 finite points. Each symbol may also carry "_extras": the latest
value of extra metrics (EV/EBITDA, current ratio, cash flows, holdings ...) for the View all list. A metric that cannot be computed for a symbol is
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

    dates = sorted(set(revenue) | set(eps) | set(equity) | set(net_income) | set(shares))
    dates = dates[-MAX_POINTS:]

    def series(fn):
        """Newest unbroken run of values (oldest first). Older gaps are cut off, never filled."""
        values = []
        for d in dates:
            try:
                v = fn(d)
            except (ZeroDivisionError, KeyError, ValueError, TypeError):
                v = None
            values.append(round(float(v), 6) if v is not None and _finite(v) else None)
        tail = []
        for v in reversed(values):
            if v is None:
                break
            tail.append(v)
        tail.reverse()
        return tail if len(tail) >= MIN_POINTS else None

    def eps_for(d):
        if d in eps:
            return eps[d]
        if d in net_income and d in shares and shares[d]:
            return net_income[d] / shares[d]  # reported EPS missing: derive it
        return None

    book = lambda d: equity[d] / shares[d] if shares[d] else None
    price = lambda d: _close_on_or_before(close, _naive(d))

    def pe(d):
        p = price(d)
        e = eps_for(d)
        return p / e if p is not None and e is not None and e > 0 else None

    def pb(d):
        p, b = price(d), book(d)
        return p / b if p is not None and b is not None and b > 0 else None

    def div_yield(d):
        p = price(d)
        if p is None:
            return None
        return _dividends_in_year(dividends, _naive(d)) / p * 100

    candidates = {
        "trailingEps": eps_for,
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


# Latest values (not trends) for the "View all" metrics list. Yahoo units are kept:
# ratios as numbers, margins / growth / holdings as fractions, money in rupees.
EXTRA_INFO_FIELDS = [
    "enterpriseValue", "enterpriseToEbitda", "enterpriseToRevenue", "priceToSalesTrailing12Months",
    "trailingPegRatio", "returnOnAssets", "ebitdaMargins", "grossMargins", "revenueGrowth",
    "earningsGrowth", "currentRatio", "quickRatio", "payoutRatio", "beta", "sharesOutstanding",
    "totalRevenue", "ebitda", "totalDebt", "totalCash", "operatingCashflow", "freeCashflow",
    "heldPercentInsiders", "heldPercentInstitutions", "fiftyTwoWeekChange",
]


def _num(v):
    return float(v) if _finite(v) else None


def build_extras(info) -> dict:
    """Picks the extra metrics from Ticker.info and derives a few ratios. Missing stays missing."""
    if not isinstance(info, dict):
        return {}
    out = {}
    for key in EXTRA_INFO_FIELDS:
        v = _num(info.get(key))
        if v is not None:
            out[key] = round(v, 6)
    ebitda, debt, cash = _num(info.get("ebitda")), _num(info.get("totalDebt")), _num(info.get("totalCash"))
    cap, ocf, fcf = _num(info.get("marketCap")), _num(info.get("operatingCashflow")), _num(info.get("freeCashflow"))
    shares = _num(info.get("sharesOutstanding"))
    if ebitda and ebitda > 0 and debt is not None and cash is not None:
        out["netDebtToEbitda"] = round((debt - cash) / ebitda, 6)
    if cap and ocf and ocf > 0:
        out["priceToCashFlow"] = round(cap / ocf, 6)
    if cap and fcf and fcf > 0:
        out["priceToFreeCashFlow"] = round(cap / fcf, 6)
    if ocf is not None and shares and shares > 0:
        out["cashFlowPerShare"] = round(ocf / shares, 6)
    return out


def fetch_symbol(yf, symbol: str) -> dict:
    """Try the NSE ticker first, then BSE.

    Returns {metric: [series]} plus "_extras": {metric: latest value} when found, or {}.
    """
    for suffix in (".NS", ".BO"):
        t = yf.Ticker(f"{symbol}{suffix}")
        result = {}
        try:
            income = t.income_stmt
            if income is not None and not income.empty:
                balance = t.balance_sheet
                hist = t.history(period="6y", auto_adjust=False)
                close = hist["Close"] if hist is not None and not hist.empty else None
                result = compute_history(income, balance, close, t.dividends)
        except Exception as e:  # one bad ticker must not stop the run
            print(f"  {symbol}{suffix} statements: {e}", file=sys.stderr)
        try:
            extras = build_extras(t.info)
            if extras:
                result["_extras"] = extras
        except Exception as e:
            print(f"  {symbol}{suffix} info: {e}", file=sys.stderr)
        if result:
            return result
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
        print(f"[{i}/{len(symbols)}] {sym}: {len([k for k in hist if k != '_extras'])} trends, "
              f"{len(hist.get('_extras', {}))} extras")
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
