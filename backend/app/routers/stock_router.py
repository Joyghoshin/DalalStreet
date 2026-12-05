"""
app/routers/stock_router.py
Stock overview endpoint — fundamentals from yfinance Ticker.info
with symbol resolution, caching, and stale-while-revalidate.
"""
import time
import threading
from fastapi import APIRouter, HTTPException
from app.services.data_fetcher import NSE_OVERRIDES, BSE_FALLBACKS

router = APIRouter(prefix="/api/stock", tags=["Stock"])

# Cache for overview data: {symbol: {data..., "_ts": timestamp}}
_overview_cache: dict = {}
# Locks for stale-while-revalidate
_overview_locks: dict = {}
_overview_refresh_in_progress: set = set()
_overview_locks_lock = threading.Lock()

OVERVIEW_TTL = 1800  # 30 minutes

# Fields to extract from yfinance info
OVERVIEW_FIELDS = [
    "longName",
    "shortName",
    "sector",
    "industry",
    "marketCap",
    "trailingPE",
    "forwardPE",
    "priceToBook",
    "trailingEps",
    "forwardEps",
    "returnOnEquity",
    "debtToEquity",
    "dividendYield",
    "profitMargins",
    "operatingMargins",
    "bookValue",
    "regularMarketDayLow",
    "regularMarketDayHigh",
    "fiftyTwoWeekLow",
    "fiftyTwoWeekHigh",
    "currency",
    "exchange",
    "quoteType",
]


def _candidates(symbol: str) -> list[str]:
    """Same resolution logic as chart_router.py"""
    result = []
    if symbol in NSE_OVERRIDES:
        result.append(NSE_OVERRIDES[symbol])
    else:
        result.append(f"{symbol}.NS")
    if symbol in BSE_FALLBACKS:
        bse = BSE_FALLBACKS[symbol]
        if bse not in result:
            result.append(bse)
    for suffix in [".NS", ".BO"]:
        t = f"{symbol}{suffix}"
        if t not in result:
            result.append(t)
    return result


def _get_overview_lock(symbol: str) -> threading.Lock:
    with _overview_locks_lock:
        if symbol not in _overview_locks:
            _overview_locks[symbol] = threading.Lock()
        return _overview_locks[symbol]


def _fetch_overview_background(symbol: str, ticker_sym: str) -> None:
    """Background refresh for stale-while-revalidate"""
    lock = _get_overview_lock(symbol)
    if not lock.acquire(blocking=False):
        return
    try:
        if f"overview:{symbol}" in _overview_refresh_in_progress:
            return
        _overview_refresh_in_progress.add(f"overview:{symbol}")

        import yfinance as yf
        ticker = yf.Ticker(ticker_sym)
        info = ticker.info or {}

        data = {"symbol": symbol}
        for field in OVERVIEW_FIELDS:
            val = info.get(field)
            # Return null for missing/invalid, never 0
            if val is None or (isinstance(val, float) and val != val):  # NaN check
                data[field] = None
            else:
                data[field] = val

        _overview_cache[symbol] = {**data, "_ts": time.time()}
    except Exception as e:
        print(f"[overview bg] {ticker_sym}: {e}")
    finally:
        _overview_refresh_in_progress.discard(f"overview:{symbol}")
        lock.release()


@router.get("/{symbol}/overview")
def get_overview(symbol: str):
    symbol = symbol.upper().strip()
    now = time.time()
    cached = _overview_cache.get(symbol)

    # Fresh cache hit
    if cached and (now - cached["_ts"]) < OVERVIEW_TTL:
        result = {k: v for k, v in cached.items() if k != "_ts"}
        return result

    # Stale cache - return stale and trigger background refresh
    if cached and (now - cached["_ts"]) >= OVERVIEW_TTL:
        stale_result = {k: v for k, v in cached.items() if k != "_ts"}
        candidates = _candidates(symbol)
        # Try first candidate for background refresh
        if candidates:
            threading.Thread(
                target=_fetch_overview_background,
                args=(symbol, candidates[0]),
                daemon=True
            ).start()
        return stale_result

    # No cache - fetch synchronously
    candidates = _candidates(symbol)
    last_error = None

    for ticker_sym in candidates:
        try:
            import yfinance as yf
            ticker = yf.Ticker(ticker_sym)
            info = ticker.info or {}

            data = {"symbol": symbol}
            for field in OVERVIEW_FIELDS:
                val = info.get(field)
                if val is None or (isinstance(val, float) and val != val):
                    data[field] = None
                else:
                    data[field] = val

            _overview_cache[symbol] = {**data, "_ts": time.time()}
            return data

        except Exception as e:
            last_error = e
            print(f"[overview] {ticker_sym}: {e}")
            continue

    # All candidates failed
    if cached:
        stale_result = {k: v for k, v in cached.items() if k != "_ts"}
        return stale_result

    raise HTTPException(404, f"No overview data for {symbol}: {last_error}")
