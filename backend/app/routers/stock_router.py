"""
app/routers/stock_router.py
Stock overview endpoint — fundamentals from yfinance Ticker.info
with symbol resolution, caching, and stale-while-revalidate.
Stock news endpoint — Google News RSS, 8 items, https links only, 15 minute cache.
"""
import os
import time
import threading
import feedparser
from urllib.parse import quote_plus
from fastapi import APIRouter, HTTPException
from app.services.data_fetcher import NSE_OVERRIDES, BSE_FALLBACKS, get_live_price

router = APIRouter(prefix="/api/stock", tags=["Stock"])

# Cache for overview data: {symbol: {data..., "_ts": timestamp, "_has_details": bool}}
_overview_cache: dict = {}
# Locks for stale-while-revalidate
_overview_locks: dict = {}
_overview_refresh_in_progress: set = set()
_overview_locks_lock = threading.Lock()

OVERVIEW_TTL = 1800  # 30 minutes
OVERVIEW_TTL_NO_DETAILS = 60  # 60 seconds when details unavailable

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

# Snapshot fields that can be filled from the published fundamentals snapshot
SNAPSHOT_FIELDS = [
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
    "fiftyTwoWeekLow",
    "fiftyTwoWeekHigh",
    "currency",
    "exchange",
]

# News cache: {symbol: {items: [...], "_ts": timestamp}}
_news_cache: dict = {}
_news_locks: dict = {}
_news_refresh_in_progress: set = set()
_news_locks_lock = threading.Lock()

NEWS_TTL = 900  # 15 minutes
NEWS_MAX_ITEMS = 8
GOOGLE_NEWS_RSS = "https://news.google.com/rss/search?q={query}&hl=en-IN&gl=IN&ceid=IN:en"

# Fundamentals snapshot cache
_fundamentals_snapshot: dict = {}
_fundamentals_snapshot_ts: float = 0.0
_fundamentals_snapshot_lock = threading.Lock()
FUNDAMENTALS_SNAPSHOT_TTL = 3600  # 1 hour
FUNDAMENTALS_SNAPSHOT_URL = os.getenv(
    "FUNDAMENTALS_URL",
    "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/fundamentals.json"
)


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

        _overview_cache[symbol] = {**data, "_ts": time.time(), "_has_details": True}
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


def _is_known_symbol(symbol: str) -> bool:
    """Check if symbol is in NSE_OVERRIDES, BSE_FALLBACKS, or DEFAULT_WATCHLIST."""
    from app.services.data_fetcher import NSE_OVERRIDES as NSE_OVERRIDES_LOCAL, BSE_FALLBACKS as BSE_FALLBACKS_LOCAL
    from app.routers.market import DEFAULT_WATCHLIST
    return symbol in NSE_OVERRIDES_LOCAL or symbol in BSE_FALLBACKS_LOCAL or symbol in DEFAULT_WATCHLIST


def _fetch_fast_info_fields(ticker_sym: str) -> dict:
    """Fetch day low/high, 52-week low/high, market cap from fast_info."""
    result = {}
    try:
        import yfinance as yf
        ticker = yf.Ticker(ticker_sym)
        fi = ticker.fast_info
        # day low/high
        try:
            day_low = fi.day_low
            if day_low is not None and day_low == day_low:
                result["regularMarketDayLow"] = day_low
        except Exception:
            pass
        try:
            day_high = fi.day_high
            if day_high is not None and day_high == day_high:
                result["regularMarketDayHigh"] = day_high
        except Exception:
            pass
        # 52-week low/high
        try:
            year_low = fi.fifty_two_week_low
            if year_low is not None and year_low == year_low:
                result["fiftyTwoWeekLow"] = year_low
        except Exception:
            pass
        try:
            year_high = fi.fifty_two_week_high
            if year_high is not None and year_high == year_high:
                result["fiftyTwoWeekHigh"] = year_high
        except Exception:
            pass
        # market cap
        try:
            market_cap = fi.market_cap
            if market_cap is not None and market_cap == market_cap:
                result["marketCap"] = market_cap
        except Exception:
            pass
    except Exception:
        pass
    return result


def _load_fundamentals_snapshot() -> dict:
    """Load fundamentals snapshot from URL, cached for 1 hour. Never raises."""
    global _fundamentals_snapshot, _fundamentals_snapshot_ts
    now = time.time()

    # Return cached if fresh
    with _fundamentals_snapshot_lock:
        if _fundamentals_snapshot and (now - _fundamentals_snapshot_ts) < FUNDAMENTALS_SNAPSHOT_TTL:
            return _fundamentals_snapshot

    # Only allow https URLs
    url = FUNDAMENTALS_SNAPSHOT_URL
    if not url.startswith("https://"):
        print(f"[fundamentals snapshot] Invalid URL (must be https): {url}")
        return _fundamentals_snapshot or {}

    # Fetch with timeout
    try:
        import urllib.request
        req = urllib.request.Request(url, headers={"User-Agent": "DalalStreet/1.0"})
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = resp.read().decode("utf-8")
        import json
        parsed = json.loads(data)
        # Validate structure
        if not isinstance(parsed, dict):
            print("[fundamentals snapshot] Response is not a dict")
            return _fundamentals_snapshot or {}
        symbols = parsed.get("symbols")
        if not isinstance(symbols, dict):
            print("[fundamentals snapshot] 'symbols' is not a dict")
            return _fundamentals_snapshot or {}
        # Update cache
        with _fundamentals_snapshot_lock:
            _fundamentals_snapshot = parsed
            _fundamentals_snapshot_ts = now
        print(f"[fundamentals snapshot] Loaded {len(symbols)} symbols")
        return parsed
    except Exception as e:
        print(f"[fundamentals snapshot] Failed to load: {e}")
        return _fundamentals_snapshot or {}


def _get_snapshot_fundamentals(symbol: str) -> dict:
    """Get fundamentals for a symbol from the snapshot."""
    snapshot = _load_fundamentals_snapshot()
    symbols = snapshot.get("symbols", {})
    sym_data = symbols.get(symbol.upper())
    if not isinstance(sym_data, dict):
        return {}
    # Return only the fields we care about
    result = {}
    for field in SNAPSHOT_FIELDS:
        val = sym_data.get(field)
        if val is not None and not (isinstance(val, float) and val != val):
            result[field] = val
    return result


@router.get("/{symbol}/overview")
def get_overview(symbol: str):
    symbol = symbol.upper().strip()
    now = time.time()
    cached = _overview_cache.get(symbol)

    # Fresh cache hit with details
    if cached and cached.get("_has_details") and (now - cached["_ts"]) < OVERVIEW_TTL:
        result = {k: v for k, v in cached.items() if k not in ("_ts", "_has_details")}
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
            result["price"] = None
            result["change"] = None
            result["change_pct"] = None
            result["data_source"] = None
            result["day_low"] = result.get("regularMarketDayLow")
            result["day_high"] = result.get("regularMarketDayHigh")
            result["week52_low"] = result.get("fiftyTwoWeekLow")
            result["week52_high"] = result.get("fiftyTwoWeekHigh")
        result["details_available"] = True
        return result

    # Stale cache with details - return stale and trigger background refresh
    if cached and cached.get("_has_details") and (now - cached["_ts"]) >= OVERVIEW_TTL:
        stale_result = {k: v for k, v in cached.items() if k not in ("_ts", "_has_details")}
        candidates = _candidates(symbol)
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
        stale_result["details_available"] = True
        return stale_result

    # No fresh cache with details - try to fetch company details
    candidates = _candidates(symbol)
    details_data = None
    details_fetched = False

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

            if _has_company_details(data):
                details_data = data
                details_fetched = True
                _overview_cache[symbol] = {**data, "_ts": time.time(), "_has_details": True}
                break
        except Exception as e:
            print(f"[overview details] {ticker_sym}: {e}")
            continue

    # If details not fetched, try fast_info for basic fields
    if not details_fetched:
        fast_info_data = {}
        for ticker_sym in candidates:
            try:
                fast_info_data = _fetch_fast_info_fields(ticker_sym)
                if fast_info_data:
                    break
            except Exception:
                continue

        # Build minimal data with fast_info fields
        data = {"symbol": symbol}
        for field in OVERVIEW_FIELDS:
            data[field] = None
        # Override with fast_info data
        for key, val in fast_info_data.items():
            data[key] = val

        # Cache without details for short TTL
        _overview_cache[symbol] = {**data, "_ts": time.time(), "_has_details": False}
        details_data = data

    # If live details unavailable, fill from snapshot
    if not details_fetched:
        snapshot_data = _get_snapshot_fundamentals(symbol)
        # Only fill fields that are None in live data
        for field in SNAPSHOT_FIELDS:
            if details_data.get(field) is None and field in snapshot_data:
                details_data[field] = snapshot_data[field]

    # Add live price fields
    try:
        quote = get_live_price(symbol)
        details_data["price"] = quote.get("price")
        details_data["change"] = quote.get("change")
        details_data["change_pct"] = quote.get("changePct")
        details_data["data_source"] = quote.get("source", "yfinance")
        details_data["day_low"] = details_data.get("regularMarketDayLow")
        details_data["day_high"] = details_data.get("regularMarketDayHigh")
        details_data["week52_low"] = details_data.get("fiftyTwoWeekLow")
        details_data["week52_high"] = details_data.get("fiftyTwoWeekHigh")
    except HTTPException:
        raise
    except Exception:
        details_data["price"] = None
        details_data["change"] = None
        details_data["change_pct"] = None
        details_data["data_source"] = None
        details_data["day_low"] = details_data.get("regularMarketDayLow")
        details_data["day_high"] = details_data.get("regularMarketDayHigh")
        details_data["week52_low"] = details_data.get("fiftyTwoWeekLow")
        details_data["week52_high"] = details_data.get("fiftyTwoWeekHigh")

    details_data["details_available"] = details_fetched

    # 404 logic: only when symbol unknown, details unavailable, and data_source is simulated
    if not _is_known_symbol(symbol) and not details_fetched and details_data.get("data_source") == "simulated":
        _overview_cache.pop(symbol, None)
        raise HTTPException(404, f"Symbol not found: {symbol}")

    return details_data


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
