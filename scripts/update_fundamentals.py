#!/usr/bin/env python3
"""
Fetch yfinance fundamentals for watchlist symbols and write fundamentals.json.
Run daily via GitHub Actions.
"""
import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import yfinance as yf

# Symbols from backend/app/routers/market.py DEFAULT_WATCHLIST
DEFAULT_WATCHLIST = [
    "RELIANCE", "TCS", "HDFCBANK", "INFY", "ICICIBANK", "HINDUNILVR", "ITC",
    "SBIN", "BHARTIARTL", "KOTAKBANK", "LT", "AXISBANK", "BAJFINANCE", "HCLTECH",
    "ASIANPAINT", "MARUTI", "SUNPHARMA", "TITAN", "ULTRACEMCO", "NESTLEIND",
    "POWERGRID", "NTPC", "ONGC", "COALINDIA", "JSWSTEEL", "TATASTEEL", "TECHM",
    "ADANIENT", "ADANIPORTS", "BAJAJFINSV", "BAJAJHFL", "BPCL", "CIPLA",
    "DIVISLAB", "DRREDDY", "EICHERMOT", "GRASIM", "HEROMOTOCO", "HINDALCO",
    "INDUSINDBK", "M&M", "TATAMOTORS", "TATACONSUM", "UPL", "WIPRO", "BRITANNIA",
    "SHREECEM", "HDFCLIFE", "SBILIFE", "PIDILITIND", "GODREJCP", "DABUR",
    "MARICO", "COLPAL", "BERGEPAINT", "HAVELLS", "PAGEIND", "VOLTAS", "WHIRLPOOL",
    "CROMPTON", "AMBUJACEM", "ACC", "DALBHARAT", "RAMCOCEM", "JKCEMENT",
    "HEIDELBERG", "INDIGO", "SPICEJET", "JETAIRWAYS", "AIRINDIA", "INTERGLOBE",
    "IRCTC", "CONCOR", "RVNL", "IRFC", "RAILTEL", "RITES", "IRCON",
    "BEL", "HAL", "BDL", "MDL", "GRSE", "COCHINSHIP", "HSL", "GMDCLTD",
    "NMDC", "SAIL", "JINDALSTEL", "JSPL", "WELSPUNIND", "APLAPOLLO", "RATNAMANI",
    "POLYCAB", "KEI", "HAVELLS", "FINOLEX", "RRKABEL", "POLYMED", "SUPREMEIND",
    "ASTRAL", "PRINCEPIPE", "APOLLOPIPE", "ASHOKLEY", "EICHERMOT", "FORCEMOT",
    "TVSMOTOR", "BAJAJHLDNG", "M&MFIN", "CHOLAFIN", "SHRIRAMFIN", "BAJAJFINSV",
    "LICHSGFIN", "PNBHOUSING", "REPCOHOME", "AADHARHFC", "GICHSGFIN", "CANFINHOME",
    "MANAPPURAM", "MUTHOOTFIN", "IIFLFIN", "CREDITACC", "SPANDANA", "FUSION",
    "SATIN", "ASIRVAD", "ANNAPURNA", "AROHAN", "FUSION", "SATIN", "ASIRVAD",
]

# Popular stocks that were missing from the list above (new-age listings, banks, IT, PSUs, pharma ...).
# Anything not in the tracked list has no Factors, Valuation or Financials, so add symbols here.
EXTRA_SYMBOLS = [
    "ETERNAL", "SWIGGY", "PAYTM", "NYKAA", "POLICYBZR", "DELHIVERY", "HYUNDAI", "LICI", "JIOFIN",
    "DMART", "TRENT", "ZYDUSLIFE", "VEDL", "TATAPOWER", "PFC", "RECLTD", "BANKBARODA", "PNB", "CANBK",
    "IDFCFIRSTB", "YESBANK", "BAJAJ-AUTO", "COFORGE", "PERSISTENT", "MPHASIS", "NAUKRI", "INDHOTEL",
    "GAIL", "IOC", "SIEMENS", "ABB", "DLF", "LODHA", "APOLLOHOSP", "MAXHEALTH", "LUPIN", "AUROPHARMA",
    "TORNTPHARM", "MANKIND", "BHARATFORG", "MOTHERSON", "VBL", "JUBLFOOD", "IREDA", "SUZLON", "NHPC",
    "DIXON", "KALYANKJIL", "BSE", "CDSL", "ANGELONE", "TATAELXSI", "LTTS", "OFSS", "NTPCGREEN",
    "WAAREEENER", "PREMIERENE", "ACMESOLAR", "TATATECH", "INOXWIND", "BHEL", "IDEA", "GODREJPROP",
    "OBEROIRLTY", "PHOENIXLTD", "UNOMINDA", "SONACOMS", "BOSCHLTD", "MRF", "BALKRISIND", "CUMMINSIND",
    # Telecom peers (Bharti Airtel and Vodafone Idea were tracked, their smaller peers were not)
    "BHARTIHEXA", "TATACOMM", "TTML", "HATHWAY", "INDUSTOWER",
]

# NSE_OVERRIDES from backend/app/services/data_fetcher.py
NSE_OVERRIDES = {
    "TATAMOTORS": "TMPV.NS",
    "TMPV": "TMPV.NS",
    "TMCV": "TMCV.NS",
    "BHARTIARTL": "BHARTIARTL.NS",
    "KOTAKBANK": "KOTAKBANK.NS",
    "HDFCBANK": "HDFCBANK.NS",
    "WIPRO": "WIPRO.NS",
    "SBIN": "SBIN.NS",
    "ITC": "ITC.NS",
    "INFY": "INFY.NS",
    "TCS": "TCS.NS",
    "RELIANCE": "RELIANCE.NS",
    "LTIM": "LTIM.NS",
    "BAJFINANCE": "BAJFINANCE.NS",
    "BAJAJHFL": "BAJAJHFL.NS",
    "HCLTECH": "HCLTECH.NS",
    "ADANIENT": "ADANIENT.NS",
    "AXISBANK": "AXISBANK.NS",
    "ICICIBANK": "ICICIBANK.NS",
    "HINDUNILVR": "HINDUNILVR.NS",
    "MARUTI": "MARUTI.NS",
    "SUNPHARMA": "SUNPHARMA.NS",
    "TITAN": "TITAN.NS",
    "NESTLEIND": "NESTLEIND.NS",
    "ONGC": "ONGC.NS",
    "POWERGRID": "POWERGRID.NS",
    "TECHM": "TECHM.NS",
    "ULTRACEMCO": "ULTRACEMCO.NS",
    "JSWSTEEL": "JSWSTEEL.NS",
    "TATASTEEL": "TATASTEEL.NS",
    "COALINDIA": "COALINDIA.NS",
}

BSE_FALLBACKS = {
    "LTIM": "540005.BO",
    "ADANIENT": "512599.BO",
    "BAJAJHFL": "508246.BO",
}

FIELDS_TO_KEEP = [
    "longName", "shortName", "sector", "industry", "marketCap",
    "trailingPE", "forwardPE", "priceToBook", "trailingEps", "forwardEps",
    "returnOnEquity", "debtToEquity", "dividendYield", "profitMargins",
    "operatingMargins", "bookValue", "fiftyTwoWeekLow", "fiftyTwoWeekHigh",
    "currency", "exchange",
]

MAX_SYMBOLS = 260
SLEEP_BETWEEN = 2.0
RETRY_SLEEP = 5.0
MIN_LONGNAME_RATIO = 0.20


def build_symbol_list() -> List[str]:
    """Combine DEFAULT_WATCHLIST, NSE_OVERRIDES keys and EXTRA_SYMBOLS, dedupe, cap at MAX_SYMBOLS."""
    seen = set()
    result = []
    for sym in DEFAULT_WATCHLIST:
        if sym not in seen:
            seen.add(sym)
            result.append(sym)
    for sym in NSE_OVERRIDES.keys():
        if sym not in seen:
            seen.add(sym)
            result.append(sym)
    for sym in EXTRA_SYMBOLS:
        if sym not in seen:
            seen.add(sym)
            result.append(sym)
    return result[:MAX_SYMBOLS]


def resolve_ticker(symbol: str) -> List[str]:
    """Return list of ticker strings to try, in order."""
    candidates = []
    if symbol in NSE_OVERRIDES:
        candidates.append(NSE_OVERRIDES[symbol])
    else:
        candidates.append(f"{symbol}.NS")
    if symbol in BSE_FALLBACKS:
        bse = BSE_FALLBACKS[symbol]
        if bse not in candidates:
            candidates.append(bse)
    for suffix in [".NS", ".BO"]:
        t = f"{symbol}{suffix}"
        if t not in candidates:
            candidates.append(t)
    return candidates


def fetch_info_with_retry(ticker_sym: str) -> Optional[Dict[str, Any]]:
    """Fetch yfinance info, retry once on failure."""
    for attempt in range(2):
        try:
            ticker = yf.Ticker(ticker_sym)
            info = ticker.info or {}
            return info
        except Exception as e:
            print(f"  Attempt {attempt + 1} failed for {ticker_sym}: {e}")
            if attempt == 0:
                time.sleep(RETRY_SLEEP)
    return None


def extract_fields(info: Dict[str, Any]) -> Dict[str, Any]:
    """Extract only the fields we care about, missing -> None."""
    result = {}
    for field in FIELDS_TO_KEEP:
        val = info.get(field)
        if val is None or (isinstance(val, float) and val != val):  # NaN check
            result[field] = None
        else:
            result[field] = val
    return result


def load_previous(path: Optional[str]) -> Dict[str, Any]:
    """Load previous fundamentals.json if provided."""
    if not path:
        return {}
    p = Path(path)
    if not p.exists():
        return {}
    try:
        with p.open("r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def main():
    parser = argparse.ArgumentParser(description="Update fundamentals snapshot")
    parser.add_argument("--out", required=True, help="Output JSON file path")
    parser.add_argument("--previous", help="Previous fundamentals.json for fallback")
    args = parser.parse_args()

    symbols = build_symbol_list()
    print(f"Processing {len(symbols)} symbols...")

    previous = load_previous(args.previous)
    previous_symbols = previous.get("symbols", {})

    results: Dict[str, Any] = {}
    failed: List[str] = []
    longname_count = 0

    for i, symbol in enumerate(symbols):
        print(f"[{i+1}/{len(symbols)}] {symbol}...", end=" ", flush=True)
        candidates = resolve_ticker(symbol)
        data = None
        for ticker_sym in candidates:
            info = fetch_info_with_retry(ticker_sym)
            if info:
                data = extract_fields(info)
                break
        if data is None:
            print("FAILED")
            failed.append(symbol)
            # Fallback to previous
            if symbol in previous_symbols:
                results[symbol] = previous_symbols[symbol]
                print(f"  -> using previous data")
            else:
                results[symbol] = {field: None for field in FIELDS_TO_KEEP}
        else:
            results[symbol] = data
            if data.get("longName"):
                longname_count += 1
            print("OK")
        if i < len(symbols) - 1:
            time.sleep(SLEEP_BETWEEN)

    # Check minimum longName ratio
    total_with_data = len([s for s in results if results[s].get("longName") is not None])
    if total_with_data == 0 and not previous:
        print("ERROR: No symbols returned longName and no previous data available", file=sys.stderr)
        sys.exit(1)
    if total_with_data > 0 and (total_with_data / len(symbols)) < MIN_LONGNAME_RATIO and not previous:
        print(f"ERROR: Only {total_with_data}/{len(symbols)} symbols have longName (< 20%) and no previous data", file=sys.stderr)
        sys.exit(1)

    output = {
        "generated_utc": datetime.now(timezone.utc).isoformat(),
        "count": len(results),
        "failed": failed,
        "symbols": results,
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8") as f:
        json.dump(output, f, indent=2, ensure_ascii=False)

    print(f"Written {len(results)} symbols to {args.out}")
    print(f"Failed: {len(failed)}")
    print(f"LongName count: {longname_count}")


if __name__ == "__main__":
    main()
