"""
scripts/update_financials.py

Builds financials.json: profit & loss, balance sheet and cash flow, quarterly and annual,
for every stock in the fundamentals snapshot.

    python scripts/update_financials.py --symbols-from /tmp/fundamentals.json \
        --out /tmp/financials.json [--previous /tmp/previous_financials.json]

Output:
    {"generated_utc": "...", "count": N, "failed": [...],
     "symbols": {"TCS": {"currency": "INR", "unit": "Cr",
        "quarterly": {"income": {"periods": [{"label": "Q2 FY26", "end": "2025-09-30"}, ...],
                                 "rows": [{"id": "revenue", "label": "Total Revenue", "style": "total",
                                           "kind": "money", "values": [..., null, ...]}]},
                      "balance": {...}, "cashflow": {...}},
        "annual": {...}}}}

Every statement carries "source": "yahoo" or "indianapi". When Yahoo has nothing, too few periods or a hole in
the quarters, indianapi.in fills in (needs INDIANAPI_KEY; it only has Indian-rupee, consolidated figures and
costs credits, so each stock is fetched at most once every 90 days and the run has a call budget).

Values are oldest to newest. Money is in crore rupees for INR reporters and in millions of the
reporting currency for everyone else (INFY and a few others report in US dollars). A value Yahoo
does not have is null, never a guess. Yahoo only gives consolidated statements.
"""
import argparse
import calendar
import copy
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timezone

CRORE = 1e7
MILLION = 1e6
MAX_QUARTERS = 8
MAX_YEARS = 6
MIN_ROWS = 3

# (id, label, Yahoo row names in order of preference, kind, style)
INCOME = [
    ("revenue", "Total Revenue", ["Total Revenue", "Operating Revenue"], "money", "total"),
    ("cogs", "Cost of Revenue", ["Cost Of Revenue", "Reconciled Cost Of Revenue"], "money", ""),
    ("gross", "Gross Profit", ["Gross Profit"], "money", "sub"),
    ("expenses", "Total Expenses", ["Total Expenses", "Operating Expense"], "money", ""),
    ("sga", "Selling, General & Admin", ["Selling General And Administration"], "money", "indent"),
    ("ebitda", "EBITDA", ["EBITDA", "Normalized EBITDA"], "money", "sub"),
    ("dep", "Depreciation & Amortisation", ["Reconciled Depreciation"], "money", "indent"),
    ("opprofit", "Operating Profit", ["Operating Income", "Total Operating Income As Reported"], "money", "sub"),
    ("otherinc", "Other Income / Expense", ["Other Non Operating Income Expenses", "Other Income Expense"], "money", ""),
    ("exceptional", "Exceptional Items", ["Special Income Charges", "Total Unusual Items"], "money", ""),
    ("interest", "Finance Costs", ["Interest Expense", "Interest Expense Non Operating"], "money", ""),
    ("pbt", "Profit Before Tax", ["Pretax Income"], "money", "sub"),
    ("tax", "Tax Expense", ["Tax Provision"], "money", ""),
    ("pat", "Profit After Tax", ["Net Income Continuous Operations"], "money", "sub"),
    ("minority", "Minority Interest", ["Minority Interests"], "money", ""),
    ("netprofit", "Net Profit", ["Net Income Common Stockholders", "Net Income"], "money", "total"),
    ("eps_basic", "Basic EPS", ["Basic EPS"], "share", ""),
    ("eps_diluted", "Diluted EPS", ["Diluted EPS"], "share", ""),
]

BALANCE = [
    ("assets", "Total Assets", ["Total Assets"], "money", "total"),
    ("cur_assets", "Current Assets", ["Current Assets"], "money", "sub"),
    ("cash", "Cash & Equivalents", ["Cash And Cash Equivalents"], "money", "indent"),
    ("cash_inv", "Cash & Short-term Investments", ["Cash Cash Equivalents And Short Term Investments"], "money", "indent"),
    ("receivables", "Receivables", ["Receivables", "Accounts Receivable"], "money", "indent"),
    ("inventory", "Inventory", ["Inventory"], "money", "indent"),
    ("noncur_assets", "Non-current Assets", ["Total Non Current Assets"], "money", "sub"),
    ("ppe", "Net Fixed Assets", ["Net PPE"], "money", "indent"),
    ("goodwill", "Goodwill & Intangibles", ["Goodwill And Other Intangible Assets"], "money", "indent"),
    ("liabilities", "Total Liabilities", ["Total Liabilities Net Minority Interest"], "money", "total"),
    ("cur_liab", "Current Liabilities", ["Current Liabilities"], "money", "sub"),
    ("payables", "Payables", ["Payables", "Accounts Payable"], "money", "indent"),
    ("cur_debt", "Current Debt", ["Current Debt And Capital Lease Obligation", "Current Debt"], "money", "indent"),
    ("noncur_liab", "Non-current Liabilities", ["Total Non Current Liabilities Net Minority Interest"], "money", "sub"),
    ("lt_debt", "Long-term Debt", ["Long Term Debt And Capital Lease Obligation", "Long Term Debt"], "money", "indent"),
    ("equity", "Shareholders' Equity", ["Stockholders Equity", "Common Stock Equity"], "money", "total"),
    ("retained", "Retained Earnings", ["Retained Earnings"], "money", "indent"),
    ("minority", "Minority Interest", ["Minority Interest"], "money", "indent"),
    ("debt", "Total Debt", ["Total Debt"], "money", "sub"),
    ("net_debt", "Net Debt", ["Net Debt"], "money", ""),
    ("working_capital", "Working Capital", ["Working Capital"], "money", ""),
    ("invested", "Invested Capital", ["Invested Capital"], "money", ""),
]

CASHFLOW = [
    ("cfo", "Cash from Operations", ["Operating Cash Flow", "Cash Flow From Continuing Operating Activities"], "money", "total"),
    ("cf_ni", "Net Income", ["Net Income From Continuing Operations"], "money", "indent"),
    ("cf_da", "Depreciation & Amortisation", ["Depreciation And Amortization", "Depreciation Amortization Depletion"], "money", "indent"),
    ("cf_wc", "Change in Working Capital", ["Change In Working Capital"], "money", "indent"),
    ("cfi", "Cash from Investing", ["Investing Cash Flow", "Cash Flow From Continuing Investing Activities"], "money", "total"),
    ("capex", "Capital Expenditure", ["Capital Expenditure"], "money", "indent"),
    ("inv_buy", "Purchase of Investments", ["Purchase Of Investment"], "money", "indent"),
    ("inv_sell", "Sale of Investments", ["Sale Of Investment"], "money", "indent"),
    ("cff", "Cash from Financing", ["Financing Cash Flow", "Cash Flow From Continuing Financing Activities"], "money", "total"),
    ("debt_in", "Debt Issued", ["Issuance Of Debt", "Long Term Debt Issuance"], "money", "indent"),
    ("debt_out", "Debt Repaid", ["Repayment Of Debt", "Long Term Debt Payments"], "money", "indent"),
    ("dividends", "Dividends Paid", ["Cash Dividends Paid", "Common Stock Dividend Paid"], "money", "indent"),
    ("net_change", "Net Change in Cash", ["Changes In Cash"], "money", "sub"),
    ("end_cash", "Closing Cash", ["End Cash Position"], "money", "sub"),
    ("fcf", "Free Cash Flow", ["Free Cash Flow"], "money", "total"),
]

SPECS = {"income": INCOME, "balance": BALANCE, "cashflow": CASHFLOW}


def _finite(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def fiscal_label(ts, quarterly: bool) -> str:
    """Indian fiscal year labels: the quarter ending Sep 2025 is "Q2 FY26"; the year ending Mar 2026 is "FY26".

    A year that does not end in March is labelled by its month, e.g. "Dec 25".
    """
    if quarterly:
        fy = ts.year if ts.month <= 3 else ts.year + 1
        q = ((ts.month - 4) % 12) // 3 + 1
        return f"Q{q} FY{fy % 100:02d}"
    if ts.month == 3:
        return f"FY{ts.year % 100:02d}"
    return f"{ts.strftime('%b')} {ts.year % 100:02d}"


def currency_unit(currency):
    """(divisor, unit label) for money values, or None when the currency is unknown."""
    if not isinstance(currency, str) or not currency.strip():
        return None
    cur = currency.strip().upper()
    if cur == "INR":
        return CRORE, "Cr"
    names = {"USD": "US$"}
    return MILLION, f"{names.get(cur, cur)} Mn"


def _cell(df, names, col):
    for name in names:
        if name in df.index:
            try:
                v = float(df.at[name, col])
            except (TypeError, ValueError):
                continue
            if math.isfinite(v):
                return v
    return None


def build_statement(df, spec, divisor, max_cols):
    """One statement as {"periods": [...], "rows": [...]}, or None when Yahoo has too little."""
    if df is None or getattr(df, "empty", True):
        return None
    quarterly = max_cols == MAX_QUARTERS
    cols = sorted(df.columns)
    cells = {c: {row[0]: _cell(df, row[2], c) for row in spec} for c in cols}
    cols = [c for c in cols if sum(v is not None for v in cells[c].values()) >= MIN_ROWS]
    cols = cols[-max_cols:]
    if not cols:
        return None
    rows = []
    for rid, label, _names, kind, style in spec:
        raw = [cells[c][rid] for c in cols]
        if all(v is None for v in raw):
            continue
        scale = divisor if kind == "money" else 1.0
        rows.append({
            "id": rid, "label": label, "style": style, "kind": kind,
            "values": [None if v is None else round(v / scale, 2) for v in raw],
        })
    if len(rows) < MIN_ROWS:
        return None
    periods = [{"label": fiscal_label(c, quarterly), "end": c.strftime("%Y-%m-%d")} for c in cols]
    return {"periods": periods, "rows": rows}


def build_symbol_entry(frames: dict, currency) -> dict | None:
    """frames: {(freq, statement): DataFrame}. Returns the symbol's entry or None."""
    cu = currency_unit(currency)
    if cu is None:
        return None
    divisor, unit = cu
    out = {"currency": currency.strip().upper(), "unit": unit}
    found = False
    for freq, max_cols in (("quarterly", MAX_QUARTERS), ("annual", MAX_YEARS)):
        block = {}
        for stmt, spec in SPECS.items():
            built = build_statement(frames.get((freq, stmt)), spec, divisor, max_cols)
            if built:
                built["source"] = "yahoo"
                block[stmt] = built
                found = True
        out[freq] = block
    return out if found else None


def fetch_symbol(yf, symbol: str) -> dict | None:
    """Try the NSE ticker first, then BSE."""
    for suffix in (".NS", ".BO"):
        t = yf.Ticker(f"{symbol}{suffix}")
        try:
            info = t.info or {}
        except Exception as e:
            print(f"  {symbol}{suffix} info: {e}", file=sys.stderr)
            info = {}
        currency = info.get("financialCurrency")
        if not currency:
            continue
        frames = {}
        for freq, attrs in (("quarterly", ("quarterly_income_stmt", "quarterly_balance_sheet", "quarterly_cashflow")),
                            ("annual", ("income_stmt", "balance_sheet", "cashflow"))):
            for stmt, attr in zip(SPECS, attrs):
                try:
                    frames[(freq, stmt)] = getattr(t, attr)
                except Exception as e:
                    print(f"  {symbol}{suffix} {attr}: {e}", file=sys.stderr)
        try:
            entry = build_symbol_entry(frames, currency)
        except Exception as e:  # one bad ticker must not stop the run
            print(f"  {symbol}{suffix} build: {e}", file=sys.stderr)
            entry = None
        if entry:
            return entry
    return None


# ---------------------------------------------------------------------------------------------
# indianapi.in fallback
# ---------------------------------------------------------------------------------------------
INDIANAPI_BASE = os.getenv("INDIANAPI_BASE", "https://stock.indianapi.in")
FALLBACK_TTL_DAYS = 90
CALLS_PER_STOCK = 5  # worst case: two name probes + three more statements
FREQS = ("quarterly", "annual")

# (id, label, source row names, kind, style, mode). Mode "sum" adds all names; "tax" is derived.
FB_INCOME = [
    ("revenue", "Total Revenue", ["Sales", "Revenue"], "money", "total", "first"),
    ("expenses", "Total Expenses", ["Expenses"], "money", "", "first"),
    ("opprofit", "Operating Profit", ["Operating Profit"], "money", "sub", "first"),
    ("otherinc", "Other Income / Expense", ["Other Income"], "money", "", "first"),
    ("dep", "Depreciation & Amortisation", ["Depreciation"], "money", "indent", "first"),
    ("interest", "Finance Costs", ["Interest"], "money", "", "first"),
    ("pbt", "Profit Before Tax", ["Profit before tax"], "money", "sub", "first"),
    ("tax", "Tax Expense", [], "money", "", "tax"),
    ("netprofit", "Net Profit", ["Net Profit"], "money", "total", "first"),
    ("eps_basic", "EPS", ["EPS in Rs", "EPS"], "share", "", "first"),
]
FB_BALANCE = [
    ("assets", "Total Assets", ["Total Assets"], "money", "total", "first"),
    ("ppe", "Net Fixed Assets", ["Fixed Assets"], "money", "indent", "first"),
    ("cwip", "Capital Work in Progress", ["CWIP", "Capital Work in Progress"], "money", "indent", "first"),
    ("investments", "Investments", ["Investments"], "money", "indent", "first"),
    ("other_assets", "Other Assets", ["Other Assets"], "money", "indent", "first"),
    ("equity", "Shareholders' Equity", ["Equity Capital", "Reserves"], "money", "total", "sum"),
    ("debt", "Borrowings", ["Borrowings"], "money", "sub", "first"),
    ("other_liab", "Other Liabilities", ["Other Liabilities"], "money", "indent", "first"),
]
FB_CASHFLOW = [
    ("cfo", "Cash from Operations", ["Cash from Operating Activity", "Cash from Operating Activities"], "money", "total", "first"),
    ("cfi", "Cash from Investing", ["Cash from Investing Activity", "Cash from Investing Activities"], "money", "total", "first"),
    ("cff", "Cash from Financing", ["Cash from Financing Activity", "Cash from Financing Activities"], "money", "total", "first"),
    ("net_change", "Net Change in Cash", ["Net Cash Flow"], "money", "sub", "first"),
]


class ApiDead(Exception):
    """The key was refused or the credits ran out: stop calling for this run."""


def _norm(name) -> str:
    return " ".join("".join(c if c.isalnum() or c == " " else " " for c in str(name).lower().replace("%", " pct")).split())


def _to_float(v):
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        f = float(v)
    elif isinstance(v, str):
        s = v.replace(",", "").replace("%", "").strip()
        if not s:
            return None
        try:
            f = float(s)
        except ValueError:
            return None
    else:
        return None
    return f if math.isfinite(f) else None


def _parse_period(key):
    """"Mar 2025" -> the last day of that month, or None (e.g. for "TTM")."""
    try:
        d = datetime.strptime(str(key).strip(), "%b %Y")
    except ValueError:
        return None
    return datetime(d.year, d.month, calendar.monthrange(d.year, d.month)[1])


def _rows_of(resp):
    """{row name: {period: value}} from a response, tolerating a "data" wrapper."""
    if isinstance(resp, dict):
        for k in ("data", "result"):
            inner = resp.get(k)
            if isinstance(inner, dict) and inner and all(isinstance(v, dict) for v in inner.values()):
                return inner
        if resp and all(isinstance(v, dict) for v in resp.values()):
            return resp
    return {}


def build_fb_statement(resp, spec, quarterly: bool):
    """A statement from an indianapi.in response, in the same shape as Yahoo's. None if too little."""
    raw_rows = _rows_of(resp)
    series = {}  # normalised row name -> {period datetime: float}
    for name, per in raw_rows.items():
        pts = {}
        for k, v in per.items():
            d, f = _parse_period(k), _to_float(v)
            if d is not None and f is not None:
                pts[d] = f
        if pts:
            series[_norm(name)] = pts

    def get(names):
        for n in names:
            if _norm(n) in series:
                return series[_norm(n)]
        return None

    cells = {}  # row id -> {period: value}
    for rid, _label, names, _kind, _style, mode in spec:
        if mode == "first":
            cells[rid] = get(names) or {}
        elif mode == "sum":
            parts = [series.get(_norm(n)) for n in names]
            if all(parts):
                common = set.intersection(*(set(p) for p in parts))
                cells[rid] = {d: sum(p[d] for p in parts) for d in common}
            else:
                cells[rid] = {}
        elif mode == "tax":
            pbt, pct = cells.get("pbt") or {}, series.get(_norm("Tax %")) or {}
            cells[rid] = {d: pbt[d] * pct[d] / 100.0 for d in pbt if d in pct}
    periods = sorted({d for c in cells.values() for d in c})
    periods = [d for d in periods if sum(d in c for c in cells.values()) >= MIN_ROWS]
    periods = periods[-(MAX_QUARTERS if quarterly else MAX_YEARS):]
    if not periods:
        return None
    rows = []
    for rid, label, _names, kind, style, _mode in spec:
        vals = [cells[rid].get(d) for d in periods]
        if all(v is None for v in vals):
            continue
        rows.append({"id": rid, "label": label, "style": style, "kind": kind,
                     "values": [None if v is None else round(v, 2) for v in vals]})
    if len(rows) < MIN_ROWS:
        return None
    return {"periods": [{"label": fiscal_label(d, quarterly), "end": d.strftime("%Y-%m-%d")} for d in periods],
            "rows": rows, "source": "indianapi"}


def has_gap(stmt, quarterly: bool) -> bool:
    """True when consecutive periods are further apart than one period should be."""
    ends = []
    for p in (stmt or {}).get("periods", []):
        try:
            ends.append(datetime.strptime(p["end"], "%Y-%m-%d"))
        except (KeyError, TypeError, ValueError):
            return True
    limit = 110 if quarterly else 400
    return any((b - a).days > limit for a, b in zip(ends, ends[1:]))


REQUIRED = (("quarterly", "income"), ("annual", "income"), ("annual", "balance"), ("annual", "cashflow"))


def is_incomplete(entry) -> bool:
    """Worth spending credits on: a statement is missing, quarters are too few, or a quarter is skipped."""
    if not entry:
        return True
    for freq, stmt in REQUIRED:
        if not (entry.get(freq) or {}).get(stmt):
            return True
    q = entry["quarterly"]["income"]
    return len(q["periods"]) < 4 or has_gap(q, True)


def merge_entry(entry, fb):
    """Yahoo's entry plus the fallback's statements, taking whichever has more periods per statement."""
    out = copy.deepcopy(entry) if entry else {"currency": "INR", "unit": "Cr", "quarterly": {}, "annual": {}}
    for freq in FREQS:
        block = out.setdefault(freq, {})
        extra = (fb or {}).get(freq) or {}
        for stmt in SPECS:
            y, f = block.get(stmt), extra.get(stmt)
            if f and (
                not y
                or len(f["periods"]) > len(y["periods"])
                or (has_gap(y, freq == "quarterly") and not has_gap(f, freq == "quarterly") and len(f["periods"]) >= len(y["periods"]))
            ):
                block[stmt] = copy.deepcopy(f)
            elif y:
                y.setdefault("source", "yahoo")
    if fb:
        out["_indianapi"] = fb
    return out


class FallbackContext:
    """The key, the call budget and the day, shared by every stock in one run."""

    def __init__(self, key, max_calls, today=None, getter=None, names=None):
        self.key, self.calls_left = key, max_calls
        self.today = today or datetime.now(timezone.utc).date()
        self.names = names or {}
        self.getter = getter or self._http_get
        self.dead = False

    def _http_get(self, path, params):
        if not INDIANAPI_BASE.startswith("https://"):
            raise ApiDead("base URL must be https")
        url = f"{INDIANAPI_BASE}{path}?{urllib.parse.urlencode(params)}"
        req = urllib.request.Request(url, headers={"X-Api-Key": self.key, "User-Agent": "DalalStreet/1.0"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                return json.loads(r.read(5_000_000).decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code in (401, 402, 403, 429):
                raise ApiDead(f"HTTP {e.code}")
            return None
        except Exception:
            return None

    def call(self, path, params):
        self.calls_left -= 1
        return self.getter(path, params)

    @property
    def can_start_stock(self):
        return bool(self.key) and not self.dead and self.calls_left >= CALLS_PER_STOCK


def company_names(symbol: str, long_name) -> list:
    """Names to try on indianapi.in: the company name without "Limited", then the ticker."""
    out = []
    if isinstance(long_name, str) and long_name.strip():
        words = [w for w in long_name.replace(".", " ").split() if w.lower() not in ("limited", "ltd", "the")]
        if words:
            out.append(" ".join(words))
    if symbol not in out:
        out.append(symbol)
    return out


def fetch_fallback(symbol, long_name, ctx):
    """{"fetched": day, "quarterly": {...}, "annual": {...}} from indianapi.in. None if the API stopped us."""
    result = {"fetched": ctx.today.isoformat(), "quarterly": {}, "annual": {}}
    try:
        found = None
        for nm in company_names(symbol, long_name):
            st = build_fb_statement(ctx.call("/historical_stats", {"stock_name": nm, "stats": "quarter_results"}), FB_INCOME, True)
            if st:
                found, result["quarterly"]["income"] = nm, st
                break
        if not found:
            return result
        for freq, stats_name, key, spec in (
            ("annual", "yoy_results", "income", FB_INCOME),
            ("annual", "balancesheet", "balance", FB_BALANCE),
            ("annual", "cashflow", "cashflow", FB_CASHFLOW),
        ):
            st = build_fb_statement(ctx.call("/historical_stats", {"stock_name": found, "stats": stats_name}), spec, False)
            if st:
                result[freq][key] = st
        return result
    except ApiDead as e:
        ctx.dead = True
        print(f"  indianapi stopped: {e}", file=sys.stderr)
        return None


def apply_fallback(symbol, entry, prev_entry, ctx):
    """Fill gaps in a symbol's entry from indianapi.in, reusing a cache younger than 90 days."""
    cache = (entry or {}).get("_indianapi") or (prev_entry or {}).get("_indianapi")
    if entry is not None and cache and "_indianapi" not in entry:
        entry = {**entry, "_indianapi": cache}
    if not is_incomplete(entry):
        return entry
    if entry is not None and entry.get("currency") != "INR":
        return entry  # indianapi only has rupee figures
    fresh = False
    if isinstance(cache, dict):
        try:
            fresh = (ctx.today - date.fromisoformat(cache["fetched"])).days < FALLBACK_TTL_DAYS
        except (KeyError, TypeError, ValueError):
            fresh = False
    if not fresh and ctx.can_start_stock:
        fetched = fetch_fallback(symbol, ctx.names.get(symbol), ctx)
        if fetched is not None:
            cache = fetched
    if not isinstance(cache, dict):
        return entry
    # Return the entry even when it is empty: the "fetched" day it carries is what stops us paying again tomorrow.
    return merge_entry(entry, cache)


def load_json(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def main(argv=None, yf_module=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols-from", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--previous", help="yesterday's financials.json, used for stocks Yahoo fails on today")
    ap.add_argument("--sleep", type=float, default=0.4)
    ap.add_argument("--indianapi-max-calls", type=int, default=40,
                    help="most indianapi.in calls (credits) to spend in this run; 0 turns the fallback off")
    args = ap.parse_args(argv)

    yf = yf_module
    if yf is None:
        import yfinance as yf  # noqa: WPS433

    snap = load_json(args.symbols_from)
    syms = snap.get("symbols") if isinstance(snap, dict) else None
    if not isinstance(syms, dict) or not syms:
        raise SystemExit(f"No symbols found in {args.symbols_from}")
    prev = load_json(args.previous) if args.previous else None
    prev_syms = prev.get("symbols") if isinstance(prev, dict) and isinstance(prev.get("symbols"), dict) else {}

    result, failed, reused = {}, [], 0
    names = sorted(syms)
    for i, sym in enumerate(names, 1):
        entry = fetch_symbol(yf, sym)
        if entry is None and isinstance(prev_syms.get(sym), dict):
            entry = prev_syms[sym]
            reused += 1
        if entry:
            result[sym] = entry
        print(f"[{i}/{len(names)}] {sym}: {'ok' if entry else 'none'}")
        time.sleep(args.sleep)

    # Second pass: fill what Yahoo could not, stocks with nothing at all first.
    key = os.getenv("INDIANAPI_KEY", "").strip()
    ctx = FallbackContext(key, max(0, args.indianapi_max_calls),
                          names={s: (syms[s] or {}).get("longName") if isinstance(syms[s], dict) else None for s in syms})
    if not key or args.indianapi_max_calls <= 0:
        print("indianapi.in fallback is off (no INDIANAPI_KEY or no call budget).")
    todo = sorted((s for s in names if is_incomplete(result.get(s))), key=lambda s: (s in result, s))
    filled = 0
    for sym in todo:
        before = result.get(sym)
        after = apply_fallback(sym, before, prev_syms.get(sym), ctx)
        if after:
            result[sym] = after
            if after is not before:
                filled += 1
    if key:
        print(f"indianapi.in: {len(todo)} stocks incomplete, {filled} updated, {args.indianapi_max_calls - ctx.calls_left} calls used")
    failed = [s for s in names if s not in result]

    if not result:
        print("No symbol produced financials; not writing a file.", file=sys.stderr)
        return 1
    payload = {
        "generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "count": len(result),
        "failed": failed,
        "symbols": result,
    }
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"), allow_nan=False)
    print(f"Wrote {len(result)} symbols ({reused} reused from the previous file, {len(failed)} failed)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
