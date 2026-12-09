"""
app/routers/technicals_router.py
GET /api/stock/{symbol}/technicals — indicators, moving averages, pivots, price-change ranges,
beta against the Nifty 50 and volume, computed from about two years of daily bars.

Yahoo limits cloud servers, so this makes one history call per stock (plus one for the index,
shared by every stock), caches the answer for 15 minutes and, if Yahoo refuses later, keeps
serving the last good answer instead of an error.
"""
import re
import threading
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException

from app.routers.chart_router import _candidates
from app.services.technicals import MIN_BARS, compute_technicals

router = APIRouter(prefix="/api/stock", tags=["Technicals"])

TECH_TTL = 900  # 15 minutes
TECH_STALE_MAX = 6 * 3600  # an old answer is better than none, up to 6 hours
INDEX_TTL = 6 * 3600
INDEX_FAIL_BACKOFF = 300
INDEX_SYMBOL = "^NSEI"
SYMBOL_RE = re.compile(r"^[A-Z0-9&\-]{1,20}$")
IST = timezone(timedelta(hours=5, minutes=30))

_cache: dict = {}  # {symbol: {"data": dict, "ts": float}}
_cache_lock = threading.Lock()
_fetch_lock = threading.Lock()
_index = {"close": None, "ts": 0.0, "fail_ts": 0.0}


def _history(yf_symbol: str):
    import yfinance as yf

    return yf.Ticker(yf_symbol).history(period="2y", interval="1d", auto_adjust=True)


def _load_daily(symbol: str):
    """Two years of daily bars for the symbol, trying NSE first and then BSE. None if Yahoo gives nothing."""
    for ticker in _candidates(symbol):
        for attempt in range(2):
            try:
                if attempt:
                    time.sleep(1.5)
                df = _history(ticker)
                if df is not None and not df.empty and len(df) >= MIN_BARS:
                    if hasattr(df.columns, "get_level_values"):
                        df.columns = df.columns.get_level_values(0)
                    return df
            except Exception as e:
                print(f"[technicals] {ticker} attempt {attempt + 1}: {e}")
    return None


def _load_index():
    """The Nifty 50 closing prices, shared by every stock and refreshed every 6 hours. None on failure."""
    now = time.time()
    with _cache_lock:
        if _index["close"] is not None and now - _index["ts"] < INDEX_TTL:
            return _index["close"]
        if now - _index["fail_ts"] < INDEX_FAIL_BACKOFF:
            return _index["close"]
    try:
        df = _history(INDEX_SYMBOL)
        if df is None or df.empty or len(df) < MIN_BARS:
            raise ValueError("no index data")
        if hasattr(df.columns, "get_level_values"):
            df.columns = df.columns.get_level_values(0)
        close = df["Close"].dropna()
        with _cache_lock:
            _index.update(close=close, ts=time.time())
        return close
    except Exception as e:
        print(f"[technicals] index: {e}")
        with _cache_lock:
            _index["fail_ts"] = time.time()
            return _index["close"]


@router.get("/{symbol}/technicals")
def get_technicals(symbol: str):
    symbol = symbol.upper().strip()
    if not SYMBOL_RE.match(symbol):
        raise HTTPException(404, f"Symbol not found: {symbol}")

    now = time.time()
    with _cache_lock:
        entry = _cache.get(symbol)
    if entry and now - entry["ts"] < TECH_TTL:
        return entry["data"]

    with _fetch_lock:  # one Yahoo call at a time, so a burst of requests does not trip the limit
        with _cache_lock:
            entry = _cache.get(symbol)
        if entry and time.time() - entry["ts"] < TECH_TTL:
            return entry["data"]
        try:
            df = _load_daily(symbol)
            if df is None:
                raise ValueError("no price history")
            data = compute_technicals(df, _load_index(), datetime.now(IST))
            data["symbol"] = symbol
        except Exception as e:
            print(f"[technicals] {symbol}: {e}")
            if entry and time.time() - entry["ts"] < TECH_STALE_MAX:
                return entry["data"]
            raise HTTPException(404, f"Technicals not available for {symbol} right now")
        with _cache_lock:
            _cache[symbol] = {"data": data, "ts": time.time()}
        return data
