"""
scripts/update_rrg_history.py
Saves about a year of daily closes for the Relative Rotation Graph (rrg_history.json).

  * 14 official NSE indices from Yahoo (the ones the 2026-12-15 probe found with full history), plus the Nifty 50.
  * An equal-weighted "basket" for every other sector that has at least 4 tracked stocks. Baskets are marked
    kind="basket" so the page never presents them as an NSE index.
  * Daily closes for the tracked stocks that belong to one of those sectors.

Yahoo blocks most cloud servers, so this runs inside the nightly GitHub Action and the app reads the snapshot.
No keys are used.

Usage:
  python scripts/update_rrg_history.py --symbols-from /tmp/fundamentals.json --peers /tmp/peers.json \
      --out /tmp/rrg_history.json --log /tmp/rrg_history.log
"""
import argparse
import json
import sys
from datetime import datetime, timezone

BENCH = "Nifty 50"
BENCH_TICKER = "^NSEI"
MIN_POINTS = 150          # a series needs this many closes to be used
MIN_BASKET = 4            # stocks needed to build a basket

# display name -> Yahoo ticker (all found usable by the index-history probe)
OFFICIAL = {
    "Nifty Auto": "^CNXAUTO", "Nifty Bank": "^NSEBANK", "Nifty Financial Services": "NIFTY_FIN_SERVICE.NS",
    "Nifty FMCG": "^CNXFMCG", "Nifty IT": "^CNXIT", "Nifty Metal": "^CNXMETAL", "Nifty Pharma": "^CNXPHARMA",
    "Nifty PSU Bank": "^CNXPSUBANK", "Nifty Realty": "^CNXREALTY", "Nifty Energy": "^CNXENERGY",
    "Nifty Infrastructure": "^CNXINFRA", "Nifty Consumption": "^CNXCONSUM", "Nifty MNC": "^CNXMNC",
    "Nifty PSE": "^CNXPSE",
}

# Hand-listed members for official indices that no industry label maps to. Only tracked stocks are used.
STATIC_MEMBERS = {
    "Nifty PSU Bank": ["SBIN", "BANKBARODA", "PNB", "CANBK", "UNIONBANK", "INDIANB", "BANKINDIA", "IOB",
                       "UCOBANK", "CENTRALBK", "MAHABANK", "PSB"],
    "Nifty Energy": ["RELIANCE", "ONGC", "NTPC", "POWERGRID", "BPCL", "IOC", "COALINDIA", "TATAPOWER",
                     "GAIL", "HINDPETRO", "ADANIGREEN", "ADANIPOWER", "OIL", "PETRONET", "NHPC", "JSWENERGY"],
}

# Copy of the industry -> index rules in backend/app/routers/toolkit_router.py (keep the two in step).
INDUSTRY_RULES = [
    (("bank",), "Nifty Bank"),
    (("insurance",), "Nifty Insurance"),
    (("mortgage", "housing finance"), "Nifty Housing Finance"),
    (("credit services", "asset management", "capital markets", "financial", "nbfc"), "Nifty Financial Services"),
    (("software", "information technology", "it services", "computer", "semiconductor", "internet content"), "Nifty IT"),
    (("auto", "truck", "recreational vehicles"), "Nifty Auto"),
    (("drug", "pharma", "biotech"), "Nifty Pharma"),
    (("medical care", "hospital"), "Nifty Hospitals"),
    (("medical", "healthcare", "diagnostic"), "Nifty Healthcare"),
    (("steel", "aluminum", "copper", "metal", "coal", "mining", "gold"), "Nifty Metal"),
    (("oil", "gas", "petroleum"), "Nifty Oil & Gas"),
    (("utilities", "power", "renewable", "solar"), "Nifty Power"),
    (("food", "beverage", "tobacco", "household", "personal products", "confection", "packaged"), "Nifty FMCG"),
    (("cement", "building materials"), "Nifty Cement"),
    (("chemical", "agricultural inputs", "fertilizer"), "Nifty Chemicals"),
    (("real estate",), "Nifty Realty"),
    (("telecom",), "Nifty Telecommunications"),
    (("media", "entertainment", "broadcasting", "advertising", "publishing"), "Nifty Media"),
    (("engineering", "construction", "infrastructure"), "Nifty Construction"),
    (("electrical", "machinery", "aerospace", "defense", "industrial", "tools", "conglomerate"), "Nifty Capital Goods"),
    (("consumer electronics", "electronic components", "electronic equipment", "electronics"), "Nifty Consumer Durables"),
    (("retail", "department stores", "specialty retail"), "Nifty Retail"),
    (("apparel", "footwear", "luxury", "durables", "furnishings", "appliance", "leisure products"), "Nifty Consumer Durables"),
    (("restaurant", "travel", "airline", "lodging", "gambling", "resorts"), "Nifty Consumer Services"),
    (("marine", "logistics", "trucking", "railroad", "airport", "freight", "shipping"), "Nifty Commercial & Transport Services"),
]
SECTOR_FALLBACK = {
    "technology": "Nifty IT", "financial services": "Nifty Financial Services", "healthcare": "Nifty Healthcare",
    "basic materials": "Nifty Metal", "energy": "Nifty Oil & Gas", "utilities": "Nifty Power",
    "consumer defensive": "Nifty FMCG", "industrials": "Nifty Capital Goods", "real estate": "Nifty Realty",
    "communication services": "Nifty Telecommunications", "consumer cyclical": "Nifty Consumer Services",
}


def map_sector(sector, industry):
    ind, sec = (industry or "").lower(), (sector or "").lower()
    for words, index in INDUSTRY_RULES:
        if any(w in ind for w in words):
            return index
    return SECTOR_FALLBACK.get(sec)


# ------------------------------------------------------------------ fetching
def _to_series(df, ticker):
    """Close column for one ticker out of a yf.download frame, keyed by plain dates."""
    import pandas as pd
    if df is None or len(df) == 0:
        return None
    try:
        col = df[ticker]["Close"] if isinstance(df.columns, pd.MultiIndex) else df["Close"]
    except Exception:
        return None
    col = col.dropna()
    if col.empty:
        return None
    col.index = [d.date() for d in col.index]
    return col[~col.index.duplicated(keep="last")]


def fetch_closes(tickers, log):
    import yfinance as yf
    out = {}
    tickers = list(dict.fromkeys(tickers))
    for i in range(0, len(tickers), 40):
        chunk = tickers[i:i + 40]
        try:
            df = yf.download(chunk, period="14mo", interval="1d", auto_adjust=False, group_by="ticker",
                             progress=False, threads=True)
        except Exception as e:
            log(f"download chunk failed: {type(e).__name__}: {str(e)[:80]}")
            df = None
        for t in chunk:
            s = _to_series(df, t)
            if s is None:
                try:
                    h = yf.Ticker(t).history(period="14mo", interval="1d", auto_adjust=False)
                    s = _to_series(h, t)
                except Exception:
                    s = None
            if s is not None and len(s):
                out[t] = s
            else:
                log(f"no data: {t}")
    return out


# ------------------------------------------------------------------ building
def build(index_closes, stock_closes, stock_info, log):
    """
    index_closes: {display name: Series} (must include BENCH)
    stock_closes: {SYMBOL: Series}
    stock_info:   {SYMBOL: {"name", "sector", "industry"}}
    Returns the snapshot dict, or None when there is no benchmark.
    """
    import pandas as pd
    bench = index_closes.get(BENCH)
    if bench is None or len(bench) < MIN_POINTS:
        log("benchmark history missing - nothing written")
        return None
    master = sorted(bench.index)

    def align(s):
        return pd.Series(s).reindex(master).ffill(limit=3)

    def usable(s):
        valid = s.dropna()
        return len(valid) >= MIN_POINTS and s.iloc[-3:].notna().any()

    frames = {}
    for name, s in index_closes.items():
        a = align(s)
        if usable(a):
            frames[name] = a
        else:
            log(f"dropped index {name}: {len(a.dropna())} closes")
    stocks = {}
    for sym, s in stock_closes.items():
        a = align(s)
        if usable(a):
            stocks[sym] = a
        else:
            log(f"dropped stock {sym}: {len(a.dropna())} closes")

    # which sectors does each stock belong to?
    sectors_of = {}
    for sym in stocks:
        info = stock_info.get(sym) or {}
        names = []
        primary = map_sector(info.get("sector"), info.get("industry"))
        if primary:
            names.append(primary)
        for idx, members in STATIC_MEMBERS.items():
            if sym in members and idx not in names:
                names.append(idx)
        sectors_of[sym] = names

    # baskets for sectors with no official history
    members_of = {}
    for sym, names in sectors_of.items():
        for n in names:
            members_of.setdefault(n, []).append(sym)
    entries = {}
    for name, a in frames.items():
        if name == BENCH:
            continue
        entries[name] = {"kind": "index", "ticker": OFFICIAL.get(name), "members": len(members_of.get(name, [])), "series": a}
    for name, syms in sorted(members_of.items()):
        if name in entries or len(syms) < MIN_BASKET:
            continue
        rets = pd.concat([stocks[s].pct_change() for s in syms], axis=1)
        count = rets.notna().sum(axis=1)
        mean = rets.mean(axis=1, skipna=True).where(count >= 3)
        level = (1 + mean.fillna(0)).cumprod() * 100
        first = mean.first_valid_index()
        if first is None:
            continue
        level = level.where(level.index >= first)
        if level.notna().sum() < MIN_POINTS:
            log(f"basket {name}: only {int(level.notna().sum())} days, skipped")
            continue
        entries[name] = {"kind": "basket", "ticker": None, "members": len(syms), "series": level}
        log(f"basket {name}: {len(syms)} stocks, {int(level.notna().sum())} days")

    def rounded(a):
        return [None if v != v else round(float(v), 2) for v in a.tolist()]

    keep_sectors = set(entries)
    out_stocks = {}
    for sym, a in stocks.items():
        secs = [n for n in sectors_of.get(sym, []) if n in keep_sectors]
        if not secs:
            continue
        out_stocks[sym] = {"name": (stock_info.get(sym) or {}).get("name") or sym, "sectors": secs, "close": rounded(a)}
    return {
        "asof": str(master[-1]),
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
        "benchmark": BENCH,
        "dates": [str(d) for d in master],
        "bench_close": rounded(frames[BENCH]),
        "indices": {n: {"kind": e["kind"], "ticker": e["ticker"], "members": e["members"], "close": rounded(e["series"])}
                    for n, e in entries.items()},
        "stocks": out_stocks,
    }


# ------------------------------------------------------------------ main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols-from", required=True)
    ap.add_argument("--peers", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--log", default=None)
    args = ap.parse_args()

    lines = []

    def log(msg):
        print(msg)
        lines.append(msg)

    symbols = sorted((json.load(open(args.symbols_from)).get("symbols") or {}).keys())
    try:
        peers = (json.load(open(args.peers)).get("symbols") or {})
    except Exception as e:
        log(f"peers.json unreadable ({type(e).__name__}); baskets need it")
        peers = {}
    info = {s: {"name": (peers.get(s) or {}).get("name"), "sector": (peers.get(s) or {}).get("sector"),
                "industry": (peers.get(s) or {}).get("industry")} for s in symbols}
    log(f"{len(symbols)} tracked stocks, {sum(1 for s in symbols if info[s]['sector'] or info[s]['industry'])} with a sector label")

    wanted = {BENCH: BENCH_TICKER, **OFFICIAL}
    got = fetch_closes(list(wanted.values()) + [s + ".NS" for s in symbols], log)
    index_closes = {n: got[t] for n, t in wanted.items() if t in got}
    stock_closes = {s: got[s + ".NS"] for s in symbols if (s + ".NS") in got}
    log(f"indices fetched: {len(index_closes)} of {len(wanted)}; stocks fetched: {len(stock_closes)} of {len(symbols)}")

    snap = build(index_closes, stock_closes, info, log)
    if args.log:
        open(args.log, "w").write("\n".join(lines) + "\n")
    if not snap:
        sys.exit(1)
    json.dump(snap, open(args.out, "w"), separators=(",", ":"))
    n_idx = sum(1 for v in snap["indices"].values() if v["kind"] == "index")
    n_bsk = sum(1 for v in snap["indices"].values() if v["kind"] == "basket")
    log(f"wrote {args.out}: {len(snap['dates'])} days to {snap['asof']}, {n_idx} indices, {n_bsk} baskets, {len(snap['stocks'])} stocks")
    if args.log:
        open(args.log, "w").write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
