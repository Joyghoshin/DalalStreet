"""
app/routers/stock_router.py
Stock overview endpoint — fundamentals from yfinance Ticker.info
with symbol resolution, caching, and stale-while-revalidate.
Stock news endpoint — Google News RSS, 8 items, https links only, 15 minute cache.
"""
import time
import threading
import feedparser
from urllib.parse import quote_plus
from fastapi import APIRouter, HTTPException
from app.services.data_fetcher import NSE_OVERRIDES, BSE_FALLBACKS, get_live_price

router = APIRouter(prefix="/api/stock", tags=["Stock"])

# Cache for overview data: {symbol: {data..., "_ts": timestamp}}
_overview_cache: dict = {}
# Locks for stale-while-revalidate
_overview_locks: dict = {}
_overview_refresh_in_progress: set = set()
_overview_locks_lock = threading.Lock()

OVERVIEW_TTL = 1800  # 30 minutes
OVERVIEW_TTL_NO_COMPANY = 60  # 1 minute when no company details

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


# News cache: {symbol: {items: [...], "_ts": timestamp}}
_news_cache: dict = {}
_news_locks: dict = {}
_news_refresh_in_progress: set = set()
_news_locks_lock = threading.Lock()

NEWS_TTL = 900  # 15 minutes
NEWS_MAX_ITEMS = 8
GOOGLE_NEWS_RSS = "https://news.google.com/rss/search?q={query}&hl=en-IN&gl=IN&ceid=IN:en"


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


def _is_known_symbol(symbol: str) -> bool:
    """Check if symbol is in known lists (NSE_OVERRIDES, BSE_FALLBACKS, or default watchlist)."""
    from app.services.data_fetcher import DEFAULT_WATCHLIST
    return (
        symbol in NSE_OVERRIDES
        or symbol in BSE_FALLBACKS
        or symbol in DEFAULT_WATCHLIST
    )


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


def _has_company_details(data: dict) -> bool:
    """Check if company details (longName or shortName) are present and non-empty."""
    long_name = data.get("longName")
    short_name = data.get("shortName")
    return bool(long_name and str(long_name).strip()) or bool(short_name and str(short_name).strip())


def _get_ttl_for_data(data: dict) -> int:
    """Return appropriate TTL based on whether company details are present."""
    if _has_company_details(data):
        return OVERVIEW_TTL
    return OVERVIEW_TTL_NO_COMPANY


@router.get("/{symbol}/overview")
def get_overview(symbol: str):
    symbol = symbol.upper().strip()
    now = time.time()
    cached = _overview_cache.get(symbol)

    # Fresh cache hit
    if cached and (now - cached["_ts"]) < _get_ttl_for_data(cached):
        result = {k: v for k, v in cached.items() if k != "_ts"}
        # Add live price fields
        try:
            quote = get_live_price(symbol)
            result["price"] = quote.get("price")
            result["change"] = quote.get("change")
            result["change_pct"] = quote.get("changePct")
            result["data_source"] = quote.get("source", "yfinance")
            result["day_low"] = result.get("regularMarketDayLow")
            result["day_high"] = result.get("regularMarketDayHigh")
            result["week52_low"] = result.get("fiftyTwoWeekLow")
            result["week52_high"] = result.get("fiftyTwoWeekHigh")
        except HTTPException:
            raise
        except Exception:
            # If quote fails, return fundamentals without live fields
            result["price"] = None
            result["change"] = None
            result["change_pct"] = None
            result["data_source"] = None
            result["day_low"] = result.get("regularMarketDayLow")
            result["day_high"] = result.get("regularMarketDayHigh")
            result["week52_low"] = result.get("fiftyTwoWeekLow")
            result["week52_high"] = result.get("fiftyTwoWeekHigh")
        # Check for simulated data without company details - only 404 if NOT a known symbol
        if result.get("data_source") == "simulated" and not _has_company_details(result) and not _is_known_symbol(symbol):
            raise HTTPException(404, f"Symbol not found: {symbol}")
        return result

    # Stale cache - return stale and trigger background refresh
    if cached and (now - cached["_ts"]) >= _get_ttl_for_data(cached):
        stale_result = {k: v for k, v in cached.items() if k != "_ts"}
        candidates = _candidates(symbol)
        # Try first candidate for background refresh
        if candidates:
            threading.Thread(
                target=_fetch_overview_background,
                args=(symbol, candidates[0]),
                daemon=True
            ).start()
        # Add live price fields
        try:
            quote = get_live_price(symbol)
            stale_result["price"] = quote.get("price")
            stale_result["change"] = quote.get("change")
            stale_result["change_pct"] = quote.get("changePct")
            stale_result["data_source"] = quote.get("source", "yfinance")
            stale_result["day_low"] = stale_result.get("regularMarketDayLow")
            stale_result["day_high"] = stale_result.get("regularMarketDayHigh")
            stale_result["week52_low"] = stale_result.get("fiftyTwoWeekLow")
            stale_result["week52_high"] = stale_result.get("fiftyTwoWeekHigh")
        except HTTPException:
            raise
        except Exception:
            stale_result["price"] = None
            stale_result["change"] = None
            stale_result["change_pct"] = None
            stale_result["data_source"] = None
            stale_result["day_low"] = stale_result.get("regularMarketDayLow")
            stale_result["day_high"] = stale_result.get("regularMarketDayHigh")
            stale_result["week52_low"] = stale_result.get("fiftyTwoWeekLow")
            stale_result["week52_high"] = stale_result.get("fiftyTwoWeekHigh")
        # Check for simulated data without company details - only 404 if NOT a known symbol
        if stale_result.get("data_source") == "simulated" and not _has_company_details(stale_result) and not _is_known_symbol(symbol):
            raise HTTPException(404, f"Symbol not found: {symbol}")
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
            # Add live price fields
            try:
                quote = get_live_price(symbol)
                data["price"] = quote.get("price")
                data["change"] = quote.get("change")
                data["change_pct"] = quote.get("changePct")
                data["data_source"] = quote.get("source", "yfinance")
                data["day_low"] = data.get("regularMarketDayLow")
                data["day_high"] = data.get("regularMarketDayHigh")
                data["week52_low"] = data.get("fiftyTwoWeekLow")
                data["week52_high"] = data.get("fiftyTwoWeekHigh")
            except HTTPException:
                raise
            except Exception:
                data["price"] = None
                data["change"] = None
                data["change_pct"] = None
                data["data_source"] = None
                data["day_low"] = data.get("regularMarketDayLow")
                data["day_high"] = data.get("regularMarketDayHigh")
                data["week52_low"] = data.get("fiftyTwoWeekLow")
                data["week52_high"] = data.get("fiftyTwoWeekHigh")
            # Check for simulated data without company details - only 404 if NOT a known symbol
            if data.get("data_source") == "simulated" and not _has_company_details(data) and not _is_known_symbol(symbol):
                # Remove from cache since we're raising 404
                _overview_cache.pop(symbol, None)
                raise HTTPException(404, f"Symbol not found: {symbol}")
            return data

        except HTTPException:
            raise
        except Exception as e:
            last_error = e
            print(f"[overview] {ticker_sym}: {e}")
            continue

    # All candidates failed
    if cached:
        stale_result = {k: v for k, v in cached.items() if k != "_ts"}
        try:
            quote = get_live_price(symbol)
            stale_result["price"] = quote.get("price")
            stale_result["change"] = quote.get("change")
            stale_result["change_pct"] = quote.get("changePct")
            stale_result["data_source"] = quote.get("source", "yfinance")
            stale_result["day_low"] = stale_result.get("regularMarketDayLow")
            stale_result["day_high"] = stale_result.get("regularMarketDayHigh")
            stale_result["week52_low"] = stale_result.get("fiftyTwoWeekLow")
            stale_result["week52_high"] = stale_result.get("fiftyTwoWeekHigh")
        except HTTPException:
            raise
        except Exception:
            stale_result["price"] = None
            stale_result["change"] = None
            stale_result["change_pct"] = None
            stale_result["data_source"] = None
            stale_result["day_low"] = stale_result.get("regularMarketDayLow")
            stale_result["day_high"] = stale_result.get("regularMarketDayHigh")
            stale_result["week52_low"] = stale_result.get("fiftyTwoWeekLow")
            stale_result["week52_high"] = stale_result.get("fiftyTwoWeekHigh")
        # Check for simulated data without company details - only 404 if NOT a known symbol
        if stale_result.get("data_source") == "simulated" and not _has_company_details(stale_result) and not _is_known_symbol(symbol):
            raise HTTPException(404, f"Symbol not found: {symbol}")
        return stale_result

    raise HTTPException(404, f"No overview data for {symbol}: {last_error}")


def _get_news_lock(symbol: str) -> threading.Lock:
    with _news_locks_lock:
        if symbol not in _news_locks:
            _news_locks[symbol] = threading.Lock()
        return _news_locks[symbol]


def _fetch_news_background(symbol: str) -> None:
    """Background refresh for stale-while-revalidate news"""
    lock = _get_news_lock(symbol)
    if not lock.acquire(blocking=False):
        return
    try:
        if f"news:{symbol}" in _news_refresh_in_progress:
            return
        _news_refresh_in_progress.add(f"news:{symbol}")

        query = quote_plus(f"{symbol} stock India when:7d")
        url = GOOGLE_NEWS_RSS.format(query=query)
        feed = feedparser.parse(url)

        items = []
        for entry in feed.entries:
            link = entry.get("link", "")
            if link.startswith("https://"):
                items.append({
                    "title": entry.get("title", ""),
                    "link": link,
                    "published": entry.get("published", ""),
                    "source": entry.get("source", {}).get("title", "") if entry.get("source") else ""
                })

        # Sort by published date, newest first
        items.sort(key=lambda x: x.get("published", ""), reverse=True)
        items = items[:NEWS_MAX_ITEMS]

        # Only cache if we got items
        if items:
            _news_cache[symbol] = {"items": items, "_ts": time.time()}
    except Exception as e:
        print(f"[news bg] {symbol}: {e}")
    finally:
        _news_refresh_in_progress.discard(f"news:{symbol}")
        lock.release()


@router.get("/{symbol}/news")
def get_news(symbol: str):
    symbol = symbol.upper().strip()
    now = time.time()
    cached = _news_cache.get(symbol)

    # Fresh cache hit
    if cached and (now - cached["_ts"]) < NEWS_TTL:
        return {"items": cached["items"]}

    # Stale cache - return stale and trigger background refresh
    if cached and (now - cached["_ts"]) >= NEWS_TTL:
        stale_items = cached["items"]
        threading.Thread(
            target=_fetch_news_background,
            args=(symbol,),
            daemon=True
        ).start()
        return {"items": stale_items}

    # No cache - fetch synchronously
    try:
        query = quote_plus(f"{symbol} stock India when:7d")
        url = GOOGLE_NEWS_RSS.format(query=query)
        feed = feedparser.parse(url)

        items = []
        for entry in feed.entries:
            link = entry.get("link", "")
            if link.startswith("https://"):
                items.append({
                    "title": entry.get("title", ""),
                    "link": link,
                    "published": entry.get("published", ""),
                    "source": entry.get("source", {}).get("title", "") if entry.get("source") else ""
                })

        # Sort by published date, newest first
        items.sort(key=lambda x: x.get("published", ""), reverse=True)
        items = items[:NEWS_MAX_ITEMS]

        # Only cache if we got items
        if items:
            _news_cache[symbol] = {"items": items, "_ts": time.time()}
        return {"items": items}

    except Exception as e:
        print(f"[news] {symbol}: {e}")
        # Return empty list on failure
        return {"items": []}
