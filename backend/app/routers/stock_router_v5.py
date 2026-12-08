"""
app/routers/stock_router.py
Stock overview endpoint — fundamentals from yfinance Ticker.info
with symbol resolution, caching, stale-while-revalidate, and a published
fundamentals snapshot as a fallback when Yahoo blocks the details call.
Stock news endpoint — Google News RSS, 8 items, https links only, 15 minute cache.
"""
import calendar
import json
import math
import os
import time
import threading
import urllib.request
import feedparser
from urllib.parse import quote_plus
from fastapi import APIRouter, HTTPException
from app.services.data_fetcher import NSE_OVERRIDES, BSE_FALLBACKS, get_live_price

router = APIRouter(prefix="/api/stock", tags=["Stock"])

# Cache for overview data:
# {symbol: {data..., "_ts": timestamp, "_has_details": bool, "_source": str|None, "_as_of": str|None}}
_overview_cache: dict = {}
# Locks for stale-while-revalidate
_overview_locks: dict = {}
_overview_refresh_in_progress: set = set()
_overview_locks_lock = threading.Lock()

OVERVIEW_TTL = 1800  # 30 minutes (live company details)
OVERVIEW_TTL_NO_DETAILS = 60  # 60 seconds when details are unavailable
OVERVIEW_TTL_SNAPSHOT = 600  # 10 minutes when filled from the snapshot

_INTERNAL_KEYS = ("_ts", "_has_details", "_source", "_as_of")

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
_SNAPSHOT_TEXT_FIELDS = {"longName", "shortName", "sector", "industry", "currency", "exchange"}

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
_fundamentals_snapshot_fail_ts: float = 0.0
_fundamentals_snapshot_lock = threading.Lock()
_fundamentals_fetch_lock = threading.Lock()
FUNDAMENTALS_SNAPSHOT_TTL = 3600  # 1 hour
FUNDAMENTALS_FAIL_BACKOFF = 300  # after a failed load, wait 5 minutes before trying again
FUNDAMENTALS_MAX_BYTES = 5_000_000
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


def _info_to_data(symbol: str, info: dict) -> dict:
    """Pick the overview fields from a yfinance info dict. Missing or NaN becomes None, never 0."""
    data = {"symbol": symbol}
    for field in OVERVIEW_FIELDS:
        val = info.get(field)
        if val is None or (isinstance(val, float) and val != val):  # NaN check
            data[field] = None
        else:
            data[field] = val
    return data


def _has_company_details(data: dict) -> bool:
    """Check if company details (longName or shortName) are present and non-empty."""
    long_name = data.get("longName")
    short_name = data.get("shortName")
    return bool(long_name and str(long_name).strip()) or bool(short_name and str(short_name).strip())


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

        data = _info_to_data(symbol, info)
        # Only replace the cache when the refresh really returned company details,
        # so a blocked response never overwrites good data with empty fields.
        if _has_company_details(data):
            _overview_cache[symbol] = {**data, "_ts": time.time(), "_has_details": True,
                                       "_source": "live", "_as_of": None}
    except Exception as e:
        print(f"[overview bg] {ticker_sym}: {e}")
    finally:
        _overview_refresh_in_progress.discard(f"overview:{symbol}")
        lock.release()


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


def _mark_snapshot_failure() -> None:
    global _fundamentals_snapshot_fail_ts
    with _fundamentals_snapshot_lock:
        _fundamentals_snapshot_fail_ts = time.time()


def _load_fundamentals_snapshot() -> dict:
    """Load the fundamentals snapshot from its URL. Cached for 1 hour. Never raises.
    After a failed load it waits 5 minutes before trying again and keeps the last good snapshot."""
    global _fundamentals_snapshot, _fundamentals_snapshot_ts, _fundamentals_snapshot_fail_ts
    now = time.time()

    with _fundamentals_snapshot_lock:
        snap = _fundamentals_snapshot
        if snap and (now - _fundamentals_snapshot_ts) < FUNDAMENTALS_SNAPSHOT_TTL:
            return snap
        if (now - _fundamentals_snapshot_fail_ts) < FUNDAMENTALS_FAIL_BACKOFF:
            return snap

    # Only allow https URLs
    url = FUNDAMENTALS_SNAPSHOT_URL
    if not url.startswith("https://"):
        print(f"[fundamentals snapshot] Invalid URL (must be https): {url}")
        _mark_snapshot_failure()
        return _fundamentals_snapshot or {}

    # One fetch at a time: other requests wait for it (at most 6 seconds) and reuse its result
    if not _fundamentals_fetch_lock.acquire(timeout=6):
        return _fundamentals_snapshot or {}
    try:
        with _fundamentals_snapshot_lock:
            if _fundamentals_snapshot and (time.time() - _fundamentals_snapshot_ts) < FUNDAMENTALS_SNAPSHOT_TTL:
                return _fundamentals_snapshot  # another request just loaded it
            if (time.time() - _fundamentals_snapshot_fail_ts) < FUNDAMENTALS_FAIL_BACKOFF:
                return _fundamentals_snapshot  # another request just failed
        req = urllib.request.Request(url, headers={"User-Agent": "DalalStreet/1.0"})
        with urllib.request.urlopen(req, timeout=5) as resp:
            raw = resp.read(FUNDAMENTALS_MAX_BYTES)
        parsed = json.loads(raw.decode("utf-8"))
        if not isinstance(parsed, dict) or not isinstance(parsed.get("symbols"), dict):
            print("[fundamentals snapshot] Unexpected format")
            _mark_snapshot_failure()
            return _fundamentals_snapshot or {}
        with _fundamentals_snapshot_lock:
            _fundamentals_snapshot = parsed
            _fundamentals_snapshot_ts = time.time()
            _fundamentals_snapshot_fail_ts = 0.0
        print(f"[fundamentals snapshot] Loaded {len(parsed['symbols'])} symbols")
        return parsed
    except Exception as e:
        print(f"[fundamentals snapshot] Failed to load: {e}")
        _mark_snapshot_failure()
        return _fundamentals_snapshot or {}
    finally:
        _fundamentals_fetch_lock.release()


def _clean_snapshot_value(field: str, val):
    """Accept text for text fields and finite numbers for the rest. Anything else is dropped."""
    if field in _SNAPSHOT_TEXT_FIELDS:
        return val if isinstance(val, str) and val.strip() else None
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        return None
    return val if math.isfinite(val) else None


def _get_snapshot_fundamentals(symbol: str) -> tuple[dict, str | None]:
    """Fundamentals for a symbol from the snapshot, plus the snapshot's generation time."""
    snapshot = _load_fundamentals_snapshot()
    symbols = snapshot.get("symbols")
    if not isinstance(symbols, dict):
        return {}, None
    sym_data = symbols.get(symbol.upper())
    if not isinstance(sym_data, dict):
        return {}, None
    result = {}
    for field in SNAPSHOT_FIELDS:
        val = _clean_snapshot_value(field, sym_data.get(field))
        if val is not None:
            result[field] = val
    generated = snapshot.get("generated_utc")
    return result, generated if isinstance(generated, str) else None


def _add_live_fields(symbol: str, result: dict) -> None:
    """Add price, change, change_pct, data_source and the range aliases to a result dict."""
    try:
        quote = get_live_price(symbol)
        result["price"] = quote.get("price")
        result["change"] = quote.get("change")
        result["change_pct"] = quote.get("changePct")
        result["data_source"] = quote.get("source", "yfinance")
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


def _build_response(symbol: str, entry: dict) -> dict:
    """Public response for a cache entry: the fields, live price fields and the details_* flags."""
    result = {k: v for k, v in entry.items() if k not in _INTERNAL_KEYS}
    _add_live_fields(symbol, result)
    source = "live" if entry.get("_has_details") else entry.get("_source")
    result["details_source"] = source
    result["details_as_of"] = entry.get("_as_of") if source == "snapshot" else None
    result["details_available"] = source is not None
    return result


def _no_details_ttl(entry: dict) -> int:
    return OVERVIEW_TTL_SNAPSHOT if entry.get("_source") == "snapshot" else OVERVIEW_TTL_NO_DETAILS


@router.get("/{symbol}/overview")
def get_overview(symbol: str):
    symbol = symbol.upper().strip()
    now = time.time()
    cached = _overview_cache.get(symbol)

    if cached:
        age = now - cached["_ts"]
        if cached.get("_has_details"):
            # Stale live details: serve them and refresh in the background
            if age >= OVERVIEW_TTL:
                candidates = _candidates(symbol)
                if candidates:
                    threading.Thread(
                        target=_fetch_overview_background,
                        args=(symbol, candidates[0]),
                        daemon=True
                    ).start()
            return _build_response(symbol, cached)
        # Recent response without live details (empty or filled from the snapshot)
        if age < _no_details_ttl(cached):
            return _build_response(symbol, cached)

    # No usable cache: try to fetch live company details
    candidates = _candidates(symbol)

    for ticker_sym in candidates:
        try:
            import yfinance as yf
            ticker = yf.Ticker(ticker_sym)
            info = ticker.info or {}
            data = _info_to_data(symbol, info)
            if _has_company_details(data):
                entry = {**data, "_ts": time.time(), "_has_details": True, "_source": "live", "_as_of": None}
                _overview_cache[symbol] = entry
                return _build_response(symbol, entry)
        except Exception as e:
            print(f"[overview details] {ticker_sym}: {e}")
            continue

    # Live details unavailable: basic fields from fast_info
    fast_info_data = {}
    for ticker_sym in candidates:
        try:
            fast_info_data = _fetch_fast_info_fields(ticker_sym)
            if fast_info_data:
                break
        except Exception:
            continue

    data = {"symbol": symbol}
    for field in OVERVIEW_FIELDS:
        data[field] = None
    for key, val in fast_info_data.items():
        data[key] = val

    # ...and the fundamentals from the published snapshot (live values win)
    snapshot_data, as_of = _get_snapshot_fundamentals(symbol)
    filled = False
    for field in SNAPSHOT_FIELDS:
        if data.get(field) is None and field in snapshot_data:
            data[field] = snapshot_data[field]
            filled = True

    entry = {
        **data,
        "_ts": time.time(),
        "_has_details": False,
        "_source": "snapshot" if filled else None,
        "_as_of": as_of if filled else None,
    }
    result = _build_response(symbol, entry)

    # 404 only for an unknown symbol with no details at all and a simulated price
    if not _is_known_symbol(symbol) and not result["details_available"] and result.get("data_source") == "simulated":
        _overview_cache.pop(symbol, None)
        raise HTTPException(404, f"Symbol not found: {symbol}")

    _overview_cache[symbol] = entry
    return result


def _get_news_lock(symbol: str) -> threading.Lock:
    with _news_locks_lock:
        if symbol not in _news_locks:
            _news_locks[symbol] = threading.Lock()
        return _news_locks[symbol]


def _fetch_news_items(symbol: str) -> list[dict]:
    """Fetch Google News RSS for a symbol: https links only, newest first, at most NEWS_MAX_ITEMS."""
    query = quote_plus(f"{symbol} stock India when:7d")
    url = GOOGLE_NEWS_RSS.format(query=query)
    feed = feedparser.parse(url)

    rows = []
    for entry in feed.entries:
        link = entry.get("link", "")
        if not isinstance(link, str) or not link.startswith("https://"):
            continue
        # Sort by the parsed publish time, not by the date text
        try:
            parsed = entry.get("published_parsed")
            ts = calendar.timegm(parsed) if parsed else 0
        except Exception:
            ts = 0
        source = entry.get("source")
        source_title = source.get("title", "") if isinstance(source, dict) else ""
        rows.append((ts, {
            "title": entry.get("title", ""),
            "link": link,
            "published": entry.get("published", ""),
            "source": source_title,
        }))

    rows.sort(key=lambda r: r[0], reverse=True)
    return [item for _, item in rows[:NEWS_MAX_ITEMS]]


def _fetch_news_background(symbol: str) -> None:
    """Background refresh for stale-while-revalidate news"""
    lock = _get_news_lock(symbol)
    if not lock.acquire(blocking=False):
        return
    try:
        if f"news:{symbol}" in _news_refresh_in_progress:
            return
        _news_refresh_in_progress.add(f"news:{symbol}")

        items = _fetch_news_items(symbol)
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
        items = _fetch_news_items(symbol)
        # Only cache if we got items
        if items:
            _news_cache[symbol] = {"items": items, "_ts": time.time()}
        return {"items": items}
    except Exception as e:
        print(f"[news] {symbol}: {e}")
        # Return empty list on failure
        return {"items": []}


# ---------------------------------------------------------------------------
# Metric history (mini-charts on the key metric tiles)
# Published daily next to fundamentals.json as metric_history.json on the data branch.
# ---------------------------------------------------------------------------
_history_snapshot: dict = {}
_history_snapshot_ts: float = 0.0
_history_snapshot_fail_ts: float = 0.0
_history_lock = threading.Lock()
_history_fetch_lock = threading.Lock()
HISTORY_SNAPSHOT_TTL = 3600  # 1 hour
HISTORY_FAIL_BACKOFF = 300  # 5 minutes after a failed load
HISTORY_MAX_BYTES = 5_000_000
HISTORY_MIN_POINTS = 2
HISTORY_MAX_POINTS = 12
HISTORY_EXTRA_FIELDS = {
    "enterpriseValue", "enterpriseToEbitda", "enterpriseToRevenue", "priceToSalesTrailing12Months",
    "trailingPegRatio", "returnOnAssets", "ebitdaMargins", "grossMargins", "revenueGrowth",
    "earningsGrowth", "currentRatio", "quickRatio", "payoutRatio", "beta", "sharesOutstanding",
    "totalRevenue", "ebitda", "totalDebt", "totalCash", "operatingCashflow", "freeCashflow",
    "heldPercentInsiders", "heldPercentInstitutions", "fiftyTwoWeekChange",
    "netDebtToEbitda", "priceToCashFlow", "priceToFreeCashFlow", "cashFlowPerShare",
}
FACTOR_NAMES = ("quality", "valuation", "momentum", "growth", "lowrisk")
FACTOR_MONTHS = 12
HISTORY_SNAPSHOT_URL = os.getenv(
    "METRIC_HISTORY_URL",
    "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/metric_history.json"
)


def _mark_history_failure() -> None:
    global _history_snapshot_fail_ts
    with _history_lock:
        _history_snapshot_fail_ts = time.time()


def _load_history_snapshot() -> dict:
    """The published metric history file, cached for an hour. Returns {} when unavailable."""
    global _history_snapshot, _history_snapshot_ts, _history_snapshot_fail_ts
    now = time.time()
    with _history_lock:
        snap = _history_snapshot
        if snap and (now - _history_snapshot_ts) < HISTORY_SNAPSHOT_TTL:
            return snap
        if (now - _history_snapshot_fail_ts) < HISTORY_FAIL_BACKOFF:
            return snap

    url = HISTORY_SNAPSHOT_URL
    if not url.startswith("https://"):
        print(f"[metric history] Invalid URL (must be https): {url}")
        _mark_history_failure()
        return _history_snapshot or {}

    if not _history_fetch_lock.acquire(timeout=6):
        return _history_snapshot or {}
    try:
        with _history_lock:
            if _history_snapshot and (time.time() - _history_snapshot_ts) < HISTORY_SNAPSHOT_TTL:
                return _history_snapshot
            if (time.time() - _history_snapshot_fail_ts) < HISTORY_FAIL_BACKOFF:
                return _history_snapshot
        req = urllib.request.Request(url, headers={"User-Agent": "DalalStreet/1.0"})
        with urllib.request.urlopen(req, timeout=5) as resp:
            raw = resp.read(HISTORY_MAX_BYTES)
        parsed = json.loads(raw.decode("utf-8"))
        if not isinstance(parsed, dict) or not isinstance(parsed.get("symbols"), dict):
            print("[metric history] Unexpected format")
            _mark_history_failure()
            return _history_snapshot or {}
        with _history_lock:
            _history_snapshot = parsed
            _history_snapshot_ts = time.time()
            _history_snapshot_fail_ts = 0.0
        print(f"[metric history] Loaded {len(parsed['symbols'])} symbols")
        return parsed
    except Exception as e:
        print(f"[metric history] Failed to load: {e}")
        _mark_history_failure()
        return _history_snapshot or {}
    finally:
        _history_fetch_lock.release()


def _clean_history_series(values) -> list | None:
    """A list of 2 to 12 finite numbers, oldest first. Anything else is dropped."""
    if not isinstance(values, list):
        return None
    clean = [
        v for v in values
        if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
    ]
    if len(clean) != len(values):
        return None  # a gap would distort the trend, so drop the whole series
    if not (HISTORY_MIN_POINTS <= len(clean) <= HISTORY_MAX_POINTS):
        return None
    return clean


def _is_score(v) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and 1 <= v <= 10


def _clean_factors(raw) -> dict:
    """Factor scores 1-10 with exactly 12 monthly values each. Anything malformed is dropped."""
    out: dict = {}
    if not isinstance(raw, dict):
        return out
    for name in FACTOR_NAMES:
        item = raw.get(name)
        if not isinstance(item, dict):
            continue
        history = item.get("history")
        score = item.get("score")
        if (
            _is_score(score)
            and isinstance(history, list)
            and len(history) == FACTOR_MONTHS
            and all(_is_score(h) for h in history)
        ):
            out[name] = {"score": score, "history": list(history)}
    return out


def _clean_factor_months(raw) -> list:
    """Twelve labels like 2026-06, or an empty list."""
    if (
        isinstance(raw, list)
        and len(raw) == FACTOR_MONTHS
        and all(isinstance(x, str) and len(x) == 7 and x[4] == "-" and x[:4].isdigit() and x[5:].isdigit() for x in raw)
    ):
        return list(raw)
    return []


VALUATION_KEYS = ("pe", "pb", "ps")
SECTOR_MEDIAN_KEYS = ("pe", "pb", "ps", "evs")
VALUATION_MIN_POINTS = 12
VALUATION_MAX_MONTHS = 72
MAX_MULTIPLE = 1000.0


def _is_month_label(x) -> bool:
    return isinstance(x, str) and len(x) == 7 and x[4] == "-" and x[:4].isdigit() and x[5:].isdigit()


def _is_multiple(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and 0 < v <= MAX_MULTIPLE


def _clean_valuation(raw) -> dict:
    """Month-end P/E, P/B and P/S. A series is kept only if it lines up with the months and has
    at least 12 real values; empty months stay None. Anything malformed is dropped."""
    if not isinstance(raw, dict):
        return {}
    months = raw.get("months")
    if (
        not isinstance(months, list)
        or not (VALUATION_MIN_POINTS <= len(months) <= VALUATION_MAX_MONTHS)
        or not all(_is_month_label(m) for m in months)
    ):
        return {}
    out: dict = {}
    for key in VALUATION_KEYS:
        vals = raw.get(key)
        if not isinstance(vals, list) or len(vals) != len(months):
            continue
        if not all(v is None or _is_multiple(v) for v in vals):
            continue
        if sum(1 for v in vals if v is not None) >= VALUATION_MIN_POINTS:
            out[key] = list(vals)
    return {"months": list(months), **out} if out else {}


def _clean_sector_medians(snapshot, sector) -> dict:
    """Median P/E, P/B, P/S and EV/Sales of the tracked stocks in this stock's sector."""
    table = snapshot.get("sector_medians") if isinstance(snapshot, dict) else None
    entry = table.get(sector) if isinstance(table, dict) and isinstance(sector, str) else None
    if not isinstance(entry, dict):
        return {}
    out = {k: entry[k] for k in SECTOR_MEDIAN_KEYS if _is_multiple(entry.get(k))}
    n = entry.get("n")
    if out and isinstance(n, int) and not isinstance(n, bool) and n > 0:
        out["n"] = n
    return out if any(k in out for k in SECTOR_MEDIAN_KEYS) else {}


@router.get("/{symbol}/metric-history")
def get_metric_history(symbol: str):
    """Trend series per metric plus the latest extra metrics for one symbol. Empty when none is published."""
    sym = symbol.upper().strip()
    snapshot = _load_history_snapshot()
    symbols = snapshot.get("symbols") if isinstance(snapshot, dict) else None
    entry = symbols.get(sym) if isinstance(symbols, dict) else None
    history: dict = {}
    extras: dict = {}
    factors: dict = {}
    valuation: dict = {}
    sector = None
    if isinstance(entry, dict):
        for key, values in entry.items():
            if not isinstance(key, str) or len(key) > 40:
                continue
            if key == "_factors":
                factors = _clean_factors(values)
                continue
            if key == "_valuation":
                valuation = _clean_valuation(values)
                continue
            if key == "_sector":
                if isinstance(values, str) and 0 < len(values.strip()) <= 60:
                    sector = values.strip()
                continue
            if key == "_extras":
                if isinstance(values, dict):
                    for ek, ev in values.items():
                        if ek in HISTORY_EXTRA_FIELDS and isinstance(ev, (int, float)) \
                                and not isinstance(ev, bool) and math.isfinite(ev):
                            extras[ek] = ev
                continue
            series = _clean_history_series(values)
            if series is not None:
                history[key] = series
    generated = snapshot.get("generated_utc") if isinstance(snapshot, dict) else None
    months = _clean_factor_months(snapshot.get("factor_months")) if isinstance(snapshot, dict) else []
    universe = snapshot.get("factor_universe") if isinstance(snapshot, dict) else None
    if not months:
        factors = {}
    sector_medians = _clean_sector_medians(snapshot, sector)
    return {
        "symbol": sym,
        "as_of": generated if isinstance(generated, str) and (history or extras or factors or valuation) else None,
        "history": history,
        "extras": extras,
        "factors": factors,
        "factor_months": months if factors else [],
        "factor_universe": universe if factors and isinstance(universe, int) and not isinstance(universe, bool) and universe > 0 else None,
        "valuation": valuation,
        "sector": sector,
        "sector_medians": sector_medians,
    }
