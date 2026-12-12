"""
scripts/update_metric_history.py

Builds metric_history.json: a short trend (oldest to newest, up to 4 fiscal years) for the
metrics shown as mini-charts on the stock detail tiles.

    python scripts/update_metric_history.py --symbols-from /tmp/fundamentals.json --out /tmp/metric_history.json

Output:
    {"generated_utc": "...", "count": N, "failed": ["SYM", ...],
     "symbols": {"RELIANCE": {"trailingEps": [..], "bookValue": [..], ...}}}

Every series has at least 3 finite points. Each symbol may also carry "_factors" (five 1-10 scores with 12 monthly values), "_valuation" (month-end P/E, P/B and P/S for up to 60 months) and "_extras": the latest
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


# Some companies (Infosys, HCL Tech ...) report in dollars while the share price is in rupees.
# Anything that divides a price by a statement figure, or shows a statement amount as rupees, would
# then be wrong, so those figures are left out for such a company. Ratios of two statement figures
# (margins, ROE, debt to equity) do not depend on the currency and are kept.
MIXED_CURRENCY_SERIES = {"trailingEps", "bookValue", "trailingPE", "priceToBook", "totalRevenue"}
MIXED_CURRENCY_EXTRAS = {
    "totalRevenue", "ebitda", "totalDebt", "totalCash", "operatingCashflow", "freeCashflow",
    "cashFlowPerShare", "priceToCashFlow", "priceToFreeCashFlow", "enterpriseToEbitda",
    "enterpriseToRevenue", "priceToSalesTrailing12Months",
}


def currency_mismatch(info) -> bool:
    """True when the statements are in a different currency from the share price."""
    if not isinstance(info, dict):
        return False
    fin, cur = info.get("financialCurrency"), info.get("currency")
    return isinstance(fin, str) and isinstance(cur, str) and fin.strip().upper() != cur.strip().upper()


def compute_history(income, balance, close, dividends, mixed_currency=False) -> dict:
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
        if mixed_currency and key in MIXED_CURRENCY_SERIES:
            continue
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


def build_extras(info, mixed_currency=False) -> dict:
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
    if mixed_currency:
        for key in MIXED_CURRENCY_EXTRAS:
            out.pop(key, None)
    return out


# ---------------------------------------------------------------------------------------------
# Factor scores (Quality, Valuation, Momentum, Growth, Low risk)
#
# Each factor is a 1-10 score: how this stock ranks against the other stocks in the same run
# (the symbols tracked by the app), not against its own sector. Ten means top tenth.
# A factor averages the percentile ranks of its components. The 12 monthly values use that
# month's prices, and the latest annual report that had been out for 90 days by then.
# Educational only: these are not recommendations.
# ---------------------------------------------------------------------------------------------
FACTOR_MONTHS = 12
MIN_UNIVERSE = 20  # fewer stocks than this and a percentile means nothing
REPORT_LAG_DAYS = 90
MOMENTUM_MONTHS = 6
VOL_WINDOW_DAYS = 126
FACTOR_COMPONENTS = {
    "quality": ["roe", "margin"],
    "valuation": ["earnings_yield", "book_yield"],
    "momentum": ["momentum"],
    "growth": ["revenue_growth", "eps_growth"],
    "lowrisk": ["calm"],  # negated volatility, so higher is better like every other component
}


def _price_series(close):
    """Closing prices as a clean, timezone-free series, or None."""
    if close is None or len(close) == 0:
        return None
    px = close.dropna()
    px = px[px > 0]
    if len(px) == 0:
        return None
    if getattr(px.index, "tz", None) is not None:
        px = px.copy()
        px.index = px.index.tz_convert(None)
    return px


def compute_monthly_inputs(income, balance, close, mixed_currency=False):
    """Raw inputs for the last 12 month-ends.

    Returns {"labels": ["2026-01", ...], "rows": [{...}, ...]} oldest first, or None when there
    is not enough price history (about 18 months are needed).
    """
    px = _price_series(close)
    if px is None or len(px) < 300:
        return None
    last = px.index[-1]
    last_period = last.to_period("M")

    revenue = _row(income, ["Total Revenue", "Operating Revenue"])
    net_income = _row(income, ["Net Income", "Net Income Common Stockholders"])
    eps = _row(income, ["Diluted EPS", "Basic EPS"])
    equity = _row(balance, ["Stockholders Equity", "Common Stock Equity", "Total Equity Gross Minority Interest"])
    shares = _row(balance, ["Ordinary Shares Number", "Share Issued"])

    fy_dates = sorted(set(revenue) | set(eps) | set(net_income) | set(equity))
    fundamentals = {}
    for i, d in enumerate(fy_dates):
        e = eps.get(d)
        if e is None and d in net_income and shares.get(d):
            e = net_income[d] / shares[d]
        book = equity[d] / shares[d] if d in equity and shares.get(d) else None
        if mixed_currency:
            book = None  # a rupee price over a dollar book value says nothing
        roe = net_income[d] / equity[d] if d in net_income and equity.get(d, 0) > 0 else None
        margin = net_income[d] / revenue[d] if d in net_income and revenue.get(d, 0) > 0 else None
        prev = fy_dates[i - 1] if i > 0 else None
        rev_g = (revenue[d] / revenue[prev] - 1) if prev is not None and d in revenue and revenue.get(prev, 0) > 0 else None
        prev_eps = eps.get(prev) if prev is not None else None
        eps_g = (e / prev_eps - 1) if e is not None and prev_eps is not None and prev_eps > 0 else None
        fundamentals[d] = {"eps": e, "book": book, "roe": roe, "margin": margin, "rev_g": rev_g, "eps_g": eps_g}

    returns = px.pct_change().dropna()
    labels, rows = [], []
    for k in range(FACTOR_MONTHS - 1, -1, -1):
        p = last_period - k
        end = min(p.end_time.normalize(), last)
        labels.append(str(p))
        price = _close_on_or_before(px, end)
        past = _close_on_or_before(px, end - pd.DateOffset(months=MOMENTUM_MONTHS))
        window = returns[returns.index <= end].tail(VOL_WINDOW_DAYS)
        vol = float(window.std() * math.sqrt(252)) if len(window) >= 60 else None

        usable = [d for d in fy_dates if _naive(d) + pd.Timedelta(days=REPORT_LAG_DAYS) <= end]
        f = fundamentals[usable[-1]] if usable else {}
        row = {
            "momentum": (price / past - 1) if price and past else None,
            "calm": -vol if vol is not None and math.isfinite(vol) else None,
            "earnings_yield": f["eps"] / price if price and f.get("eps") is not None and not mixed_currency else None,
            "book_yield": f["book"] / price if price and f.get("book") is not None else None,
            "roe": f.get("roe"),
            "margin": f.get("margin"),
            "revenue_growth": f.get("rev_g"),
            "eps_growth": f.get("eps_g"),
        }
        rows.append({key: (float(v) if v is not None and _finite(v) else None) for key, v in row.items()})
    return {"labels": labels, "rows": rows}


def _percentiles(values: dict) -> dict:
    """{symbol: value} -> {symbol: rank in 0..1}. Ties share the middle rank."""
    ordered = sorted(values.values())
    n = len(ordered)
    out = {}
    for sym, v in values.items():
        below = sum(1 for x in ordered if x < v)
        equal = sum(1 for x in ordered if x == v)
        out[sym] = (below + 0.5 * equal) / n
    return out


def compute_factors(monthly: dict):
    """monthly: {symbol: compute_monthly_inputs(...) result}.

    Returns (factors, labels, universe). factors is {symbol: {factor: {"score": int, "history": [12 ints]}}}.
    A factor missing any of the 12 months is left out for that symbol, never filled in.
    """
    usable = {s: m for s, m in monthly.items() if m}
    if not usable:
        return {}, [], 0
    reference = max((m["labels"] for m in usable.values()), key=lambda lab: lab[-1])
    usable = {s: m for s, m in usable.items() if m["labels"] == reference}  # drop stale tickers
    if len(usable) < MIN_UNIVERSE:
        return {}, reference, len(usable)

    # percentile[month][component] = {symbol: rank}
    percentile = []
    for month in range(FACTOR_MONTHS):
        per_component = {}
        for components in FACTOR_COMPONENTS.values():
            for comp in components:
                vals = {s: m["rows"][month][comp] for s, m in usable.items() if m["rows"][month][comp] is not None}
                per_component[comp] = _percentiles(vals) if len(vals) >= MIN_UNIVERSE else {}
        percentile.append(per_component)

    factors = {}
    for sym in usable:
        out = {}
        for name, components in FACTOR_COMPONENTS.items():
            history = []
            for month in range(FACTOR_MONTHS):
                ranks = [percentile[month][c][sym] for c in components if sym in percentile[month][c]]
                if not ranks:
                    break
                mean = sum(ranks) / len(ranks)
                history.append(int(min(10, max(1, math.ceil(mean * 10)))))
            if len(history) == FACTOR_MONTHS:
                out[name] = {"score": history[-1], "history": history}
        if out:
            factors[sym] = out
    return factors, reference, len(usable)


# ---------------------------------------------------------------------------------------------
# Valuation history (P/E, P/B, P/S at each month-end) and sector medians
#
# Month-end price divided by the latest annual figure that had been public for 90 days at that
# time. About 3-4 years come out of the annual statements Yahoo gives. Months with no usable
# report, or with a loss-making year (P/E), are left empty. Nothing is filled in.
# ---------------------------------------------------------------------------------------------
VALUATION_MONTHS = 60
MIN_VALUATION_POINTS = 12
MAX_MULTIPLE = 1000.0  # a P/E of 5000 on a tiny profit is noise, not a valuation
MIN_SECTOR_MEMBERS = 3


def _multiple(numerator, denominator):
    if numerator is None or denominator is None or denominator <= 0:
        return None
    v = numerator / denominator
    return round(v, 4) if _finite(v) and 0 < v <= MAX_MULTIPLE else None


def compute_valuation_history(income, balance, close):
    """{"months": ["2023-02", ...], "pe": [...], "pb": [...], "ps": [...]} oldest first, or None.

    A series with fewer than 12 real values is left out. Empty months inside a series are None.
    """
    px = _price_series(close)
    if px is None or len(px) < 300:
        return None
    last = px.index[-1]
    last_period = last.to_period("M")

    revenue = _row(income, ["Total Revenue", "Operating Revenue"])
    eps = _row(income, ["Diluted EPS", "Basic EPS"])
    net_income = _row(income, ["Net Income", "Net Income Common Stockholders"])
    equity = _row(balance, ["Stockholders Equity", "Common Stock Equity", "Total Equity Gross Minority Interest"])
    shares = _row(balance, ["Ordinary Shares Number", "Share Issued"])

    fy_dates = sorted(set(revenue) | set(eps) | set(net_income) | set(equity))
    per_year = {}
    for d in fy_dates:
        sh = shares.get(d)
        e = eps.get(d)
        if e is None and d in net_income and sh:
            e = net_income[d] / sh
        per_year[d] = {
            "eps": e,
            "book": equity[d] / sh if d in equity and sh else None,
            "sps": revenue[d] / sh if d in revenue and sh else None,  # sales per share
        }

    months, pe, pb, ps = [], [], [], []
    for k in range(VALUATION_MONTHS - 1, -1, -1):
        p = last_period - k
        end = min(p.end_time.normalize(), last)
        price = _close_on_or_before(px, end)
        usable = [d for d in fy_dates if _naive(d) + pd.Timedelta(days=REPORT_LAG_DAYS) <= end]
        f = per_year[usable[-1]] if usable else {}
        row = (_multiple(price, f.get("eps")), _multiple(price, f.get("book")), _multiple(price, f.get("sps")))
        if not months and not any(v is not None for v in row):
            continue  # leading months before the first usable report are skipped
        months.append(str(p))
        pe.append(row[0])
        pb.append(row[1])
        ps.append(row[2])

    out = {"months": months}
    for key, vals in (("pe", pe), ("pb", pb), ("ps", ps)):
        if sum(1 for v in vals if v is not None) >= MIN_VALUATION_POINTS:
            out[key] = vals
    return out if len(out) > 1 else None


def _median(values):
    vals = sorted(v for v in values if _finite(v) and 0 < v <= MAX_MULTIPLE)
    if not vals:
        return None, 0
    mid = len(vals) // 2
    m = vals[mid] if len(vals) % 2 else (vals[mid - 1] + vals[mid]) / 2
    return round(m, 4), len(vals)


def compute_sector_medians(members: dict) -> dict:
    """members: {symbol: {"sector": str, "pe": x, "pb": x, "ps": x, "evs": x}} (latest values).

    Returns {sector: {"n": members, "pe": median, ...}}. A median needs at least 3 stocks with a
    value; a sector with none is left out. The stock itself is part of its sector.
    """
    by_sector: dict = {}
    for info in members.values():
        sector = info.get("sector")
        if isinstance(sector, str) and sector.strip():
            by_sector.setdefault(sector.strip(), []).append(info)
    out = {}
    for sector, infos in by_sector.items():
        entry = {}
        for key in ("pe", "pb", "ps", "evs"):
            m, n = _median([i.get(key) for i in infos])
            if m is not None and n >= MIN_SECTOR_MEMBERS:
                entry[key] = m
        if entry:
            entry["n"] = len(infos)
            out[sector] = entry
    return out


def one_year_change(close):
    """Price change over the last year as a fraction (0.12 = +12%), from the daily closes already downloaded.
    Uses the last close on or before the date one year before the newest close; None when there is less than
    a year of history or the prices are not usable."""
    try:
        s = close.dropna()
        if len(s) < 200:
            return None
        end = s.index[-1]
        start = end - pd.DateOffset(years=1)
        older = s[s.index <= start]
        if older.empty or (start - older.index[-1]).days > 10:
            return None
        a, b = float(older.iloc[-1]), float(s.iloc[-1])
        if not (math.isfinite(a) and math.isfinite(b)) or a <= 0:
            return None
        return round(b / a - 1, 6)
    except Exception:
        return None


def fetch_symbol(yf, symbol: str) -> dict:
    """Try the NSE ticker first, then BSE.

    Returns {metric: [series]} plus "_extras": {metric: latest value} when found, or {}.
    """
    for suffix in (".NS", ".BO"):
        t = yf.Ticker(f"{symbol}{suffix}")
        result = {}
        info = None
        close = None
        try:
            info = t.info
        except Exception as e:
            print(f"  {symbol}{suffix} info: {e}", file=sys.stderr)
        mixed = currency_mismatch(info)
        if mixed:
            print(f"  {symbol}{suffix}: statements in {info.get('financialCurrency')}, price in {info.get('currency')}; "
                  f"price-based figures skipped")
        try:
            income = t.income_stmt
            if income is not None and not income.empty:
                balance = t.balance_sheet
                hist = t.history(period="6y", auto_adjust=False)
                close = hist["Close"] if hist is not None and not hist.empty else None
                result = compute_history(income, balance, close, t.dividends, mixed_currency=mixed)
                monthly = compute_monthly_inputs(income, balance, close, mixed_currency=mixed)
                if monthly:
                    result["_monthly"] = monthly
                valuation = None if mixed else compute_valuation_history(income, balance, close)
                if valuation:
                    result["_valuation"] = valuation
        except Exception as e:  # one bad ticker must not stop the run
            print(f"  {symbol}{suffix} statements: {e}", file=sys.stderr)
        try:
            extras = build_extras(info, mixed_currency=mixed)
            chg = one_year_change(close) if close is not None else None
            if chg is not None:
                extras["priceChange1y"] = chg
            if extras:
                result["_extras"] = extras
        except Exception as e:
            print(f"  {symbol}{suffix} extras: {e}", file=sys.stderr)
        if any(k != "_monthly" for k in result):
            return result
    return {}


def load_snapshot(path: str) -> dict:
    """The fundamentals snapshot's {symbol: {...}} mapping."""
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    syms = data.get("symbols")
    if not isinstance(syms, dict) or not syms:
        raise SystemExit(f"No symbols found in {path}")
    return syms


def load_symbols(path: str) -> list:
    return sorted(load_snapshot(path).keys())


def main(argv=None, yf_module=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols-from", required=True, help="fundamentals.json whose symbols to use")
    ap.add_argument("--out", required=True)
    ap.add_argument("--sleep", type=float, default=0.4, help="seconds between symbols")
    args = ap.parse_args(argv)

    yf = yf_module
    if yf is None:
        import yfinance as yf  # noqa: WPS433

    snapshot = load_snapshot(args.symbols_from)
    symbols = sorted(snapshot.keys())
    result, failed, monthly = {}, [], {}
    for i, sym in enumerate(symbols, 1):
        hist = fetch_symbol(yf, sym)
        monthly[sym] = hist.pop("_monthly", None)
        if hist:
            result[sym] = hist
        else:
            failed.append(sym)
        print(f"[{i}/{len(symbols)}] {sym}: {len([k for k in hist if not k.startswith('_')])} trends, "
              f"{len(hist.get('_extras', {}))} extras")
        time.sleep(args.sleep)

    if not result:
        print("No symbol produced any history; not writing a file.", file=sys.stderr)
        return 1

    factors, factor_months, universe = compute_factors(monthly)
    for sym, f in factors.items():
        if sym in result:
            result[sym]["_factors"] = f
    print(f"Factors: {len(factors)} symbols scored against {universe} tracked stocks")

    members = {}
    for sym, entry in result.items():
        info = snapshot.get(sym) if isinstance(snapshot.get(sym), dict) else {}
        extras = entry.get("_extras", {})
        sector = info.get("sector")
        if isinstance(sector, str) and sector.strip():
            entry["_sector"] = sector.strip()
        members[sym] = {
            "sector": sector,
            "pe": info.get("trailingPE"),
            "pb": info.get("priceToBook"),
            "ps": extras.get("priceToSalesTrailing12Months"),
            "evs": extras.get("enterpriseToRevenue"),
        }
    sector_medians = compute_sector_medians(members)
    with_val = sum(1 for e in result.values() if "_valuation" in e)
    print(f"Valuation: {with_val} symbols with history, {len(sector_medians)} sectors with medians")

    payload = {
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "count": len(result),
        "failed": failed,
        "factor_months": factor_months,
        "factor_universe": universe,
        "sector_medians": sector_medians,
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
