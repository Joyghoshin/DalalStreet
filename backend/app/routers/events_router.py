"""
app/routers/events_router.py
GET /api/stock/{symbol}/events — recent exchange announcements, corporate actions and insider trades.

The numbers come from events.json, which a GitHub Action builds once a day and publishes to the
`data` branch (Yahoo blocks cloud servers, so the live app never calls Yahoo for this). The file is
cached for an hour; if it cannot be fetched the last good copy is served, and a stock with no entry
gets {"available": false} rather than an error.
"""
import json
import math
import os
import re
import threading
import time
import urllib.request

from fastapi import APIRouter

router = APIRouter(prefix="/api/stock", tags=["Events"])

EVENTS_URL = os.getenv(
    "EVENTS_URL",
    "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/events.json",
)
TTL = 3600
FAIL_BACKOFF = 300
MAX_BYTES = 40 * 1024 * 1024
SYMBOL_RE = re.compile(r"^[A-Z0-9&\-]{1,20}$")
MAX_EVENTS = 250
TYPES = ("results", "filings", "corporate_actions", "insider", "ratings")
ALLOWED_HOSTS = ("nsearchives.nseindia.in", "nsearchives.nseindia.com", "www.nseindia.com", "archives.nseindia.com")

_snapshot: dict = {}
_snapshot_ts = 0.0
_fail_ts = 0.0
_lock = threading.Lock()
_fetch_lock = threading.Lock()


def _load_snapshot() -> dict:
    """The published file, cached for an hour. Returns the last good copy (or {}) when unavailable."""
    global _snapshot, _snapshot_ts, _fail_ts
    now = time.time()
    with _lock:
        if _snapshot and now - _snapshot_ts < TTL:
            return _snapshot
        if now - _fail_ts < FAIL_BACKOFF:
            return _snapshot
    if not EVENTS_URL.startswith("https://"):
        print(f"[events] Invalid URL (must be https): {EVENTS_URL}")
        with _lock:
            _fail_ts = time.time()
        return _snapshot
    if not _fetch_lock.acquire(timeout=8):
        return _snapshot
    try:
        with _lock:
            if _snapshot and time.time() - _snapshot_ts < TTL:
                return _snapshot
            if time.time() - _fail_ts < FAIL_BACKOFF:
                return _snapshot
        req = urllib.request.Request(EVENTS_URL, headers={"User-Agent": "DalalStreet/1.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("file too large")
        parsed = json.loads(raw.decode("utf-8"))
        if not isinstance(parsed, dict) or not isinstance(parsed.get("symbols"), dict):
            raise ValueError("unexpected format")
        with _lock:
            _snapshot, _snapshot_ts, _fail_ts = parsed, time.time(), 0.0
        print(f"[events] Loaded {len(parsed['symbols'])} symbols")
        return parsed
    except Exception as e:
        print(f"[events] Failed to load: {e}")
        with _lock:
            _fail_ts = time.time()
        return _snapshot
    finally:
        _fetch_lock.release()


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _text(v, limit):
    return v.strip()[:limit] if isinstance(v, str) and v.strip() else None


import urllib.parse
from datetime import datetime


def _ts(v):
    try:
        return datetime.strptime(str(v)[:16], "%Y-%m-%d %H:%M").strftime("%Y-%m-%d %H:%M")
    except ValueError:
        return None


def _url(v):
    if isinstance(v, str):
        p = urllib.parse.urlparse(v.strip())
        if p.scheme == "https" and p.netloc in ALLOWED_HOSTS:
            return v.strip()[:300]
    return None


def clean_events(entry):
    out = []
    for e in entry.get("events") if isinstance(entry, dict) and isinstance(entry.get("events"), list) else []:
        if not isinstance(e, dict) or e.get("type") not in TYPES:
            continue
        ts, title = _ts(e.get("ts")), _text(e.get("title"), 200)
        if not ts or not title:
            continue
        out.append({"ts": ts, "type": e["type"], "title": title, "detail": _text(e.get("detail"), 240), "url": _url(e.get("url"))})
    out.sort(key=lambda e: e["ts"], reverse=True)
    return out[:MAX_EVENTS]


@router.get("/{symbol}/events")
def get_events(symbol: str):
    sym = symbol.upper().strip()
    empty = {"symbol": sym, "available": False, "events": [], "counts": {}}
    if not SYMBOL_RE.match(sym):
        return empty
    snap = _load_snapshot()
    symbols = snap.get("symbols") if isinstance(snap, dict) else None
    events = clean_events(symbols.get(sym) if isinstance(symbols, dict) else None)
    if not events:
        return empty
    counts = {t: sum(1 for e in events if e["type"] == t) for t in TYPES}
    return {"symbol": sym, "available": True, "events": events, "counts": counts}
