"""
scripts/update_peers.py

Builds peers.json: one row of comparison figures per stock, for the Sector Intelligence & Peers section.
It makes no network calls: it only combines the three files the earlier steps already produced.

    python scripts/update_peers.py --fundamentals /tmp/fundamentals.json --out /tmp/peers.json \
        [--history /tmp/metric_history.json] [--financials /tmp/financials.json]

Output:
    {"generated_utc": "...", "count": N, "symbols": {"TCS": {"name": "Tata Consultancy Services Limited",
        "sector": "Technology", "industry": "Information Technology Services",
        "mcap": 966518.0, "pe": 17.5, "pb": 8.1, "dy": 4.1, "roe": 43.4, "roce": 58.9, "chg": -17.1}}}

mcap is in crore rupees; pe, pb are multiples; dy, roe, roce and chg are percentages. A figure that is missing or
not meaningful (a negative P/E, an absurd ratio) is null, never a guess.
ROCE = operating profit / (total assets - current liabilities) from the latest annual statements where all three
exist; it is null for banks and others that do not report current liabilities.
"""
import argparse
import json
import math
import sys
from datetime import datetime, timezone

CRORE = 1e7

# Yahoo's industry label is sometimes too broad or splits true peers apart. A stock listed here is compared only with
# the others in its group: the group name replaces the industry in peers.json. Symbols not tracked are ignored.
PEER_GROUPS = {
    "New-age consumer internet": ["ETERNAL", "SWIGGY", "NYKAA", "PAYTM", "POLICYBZR", "NAUKRI", "INDIAMART", "IXIGO"],
}
GROUP_OF = {sym: name for name, syms in PEER_GROUPS.items() for sym in syms}


def num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def within(v, lo, hi, open_lo=False):
    if v is None:
        return None
    ok = (v > lo if open_lo else v >= lo) and v <= hi
    return round(v, 2) if ok else None


def text(v):
    return v.strip() if isinstance(v, str) and v.strip() else None


def latest_roce(fin):
    """ROCE in percent from the latest annual column that has operating profit, assets and current liabilities."""
    annual = fin.get("annual") if isinstance(fin, dict) else None
    if not isinstance(annual, dict):
        return None

    def rows(stmt):
        s = annual.get(stmt)
        out = {}
        if isinstance(s, dict) and isinstance(s.get("rows"), list):
            for r in s["rows"]:
                if isinstance(r, dict) and isinstance(r.get("values"), list) and isinstance(r.get("id"), str):
                    out[r["id"]] = r["values"]
        return out

    inc, bal = rows("income"), rows("balance")
    op, assets, cl = inc.get("opprofit"), bal.get("assets"), bal.get("cur_liab")
    if not (op and assets and cl):
        return None
    n = min(len(op), len(assets), len(cl))
    for i in range(n - 1, -1, -1):
        o, a, c = num(op[i]), num(assets[i]), num(cl[i])
        if None in (o, a, c):
            continue
        cap = a - c
        if cap <= 0:
            return None
        return within(o / cap * 100, -500, 500)
    return None


def build(fundamentals, history, financials):
    out = {}
    for sym, info in fundamentals.items():
        if not isinstance(info, dict):
            continue
        cur = text(info.get("currency"))
        cap = num(info.get("marketCap"))
        mcap = round(cap / CRORE, 1) if cap and cap > 0 and cur in (None, "INR") else None
        if mcap is None:
            continue
        extras = (history.get(sym) or {}).get("_extras") if isinstance(history.get(sym), dict) else None
        chg = num((extras or {}).get("priceChange1y"))
        if chg is None:
            chg = num((extras or {}).get("fiftyTwoWeekChange"))
        roe = num(info.get("returnOnEquity"))
        out[sym] = {
            "name": text(info.get("longName")) or text(info.get("shortName")) or sym,
            "sector": text(info.get("sector")),
            "industry": GROUP_OF.get(sym) or text(info.get("industry")),
            "mcap": mcap,
            "pe": within(num(info.get("trailingPE")), 0, 1000, open_lo=True),
            "pb": within(num(info.get("priceToBook")), 0, 1000, open_lo=True),
            "dy": within(num(info.get("dividendYield")), 0, 30),
            "roe": within(roe * 100 if roe is not None else None, -500, 500),
            "roce": latest_roce(financials.get(sym)),
            "chg": within(chg * 100 if chg is not None else None, -100, 5000),
        }
    return out


def load(path):
    if not path:
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            d = json.load(f)
        return d.get("symbols", {}) if isinstance(d, dict) and isinstance(d.get("symbols"), dict) else {}
    except Exception as e:
        print(f"Could not read {path}: {e}", file=sys.stderr)
        return {}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--fundamentals", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--history")
    ap.add_argument("--financials")
    args = ap.parse_args(argv)
    fund = load(args.fundamentals)
    if not fund:
        print("No fundamentals; not writing peers.json.", file=sys.stderr)
        return 1
    syms = build(fund, load(args.history), load(args.financials))
    if not syms:
        print("No stock had a market cap; not writing peers.json.", file=sys.stderr)
        return 1
    payload = {"generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
               "count": len(syms), "symbols": syms}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"), allow_nan=False)
    with_roce = sum(1 for s in syms.values() if s["roce"] is not None)
    print(f"Wrote {len(syms)} stocks ({with_roce} with ROCE)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
