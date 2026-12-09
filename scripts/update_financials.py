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

Values are oldest to newest. Money is in crore rupees for INR reporters and in millions of the
reporting currency for everyone else (INFY and a few others report in US dollars). A value Yahoo
does not have is null, never a guess. Yahoo only gives consolidated statements.
"""
import argparse
import json
import math
import sys
import time
from datetime import datetime, timezone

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
        else:
            failed.append(sym)
        print(f"[{i}/{len(names)}] {sym}: {'ok' if entry else 'none'}")
        time.sleep(args.sleep)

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
