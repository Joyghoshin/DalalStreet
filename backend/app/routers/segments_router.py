"""
app/routers/segments_router.py
GET /api/stock/{symbol}/segments — revenue and profit by business segment, per financial year.

The numbers come from segments.json, which a GitHub Action builds once a day and publishes to the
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

router = APIRouter(prefix="/api/stock", tags=["Segments"])

SEGMENTS_URL = os.getenv(
    "SEGMENTS_URL",
    "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/segments.json",
)
TTL = 3600
FAIL_BACKOFF = 300
MAX_BYTES = 25 * 1024 * 1024
SYMBOL_RE = re.compile(r"^[A-Z0-9&\-]{1,20}$")
MAX_YEARS = 6
MAX_SEGMENTS = 15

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
    if not SEGMENTS_URL.startswith("https://"):
        print(f"[segments] Invalid URL (must be https): {SEGMENTS_URL}")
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
        req = urllib.request.Request(SEGMENTS_URL, headers={"User-Agent": "DalalStreet/1.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("file too large")
        parsed = json.loads(raw.decode("utf-8"))
        if not isinstance(parsed, dict) or not isinstance(parsed.get("symbols"), dict):
            raise ValueError("unexpected format")
        with _lock:
            _snapshot, _snapshot_ts, _fail_ts = parsed, time.time(), 0.0
        print(f"[segments] Loaded {len(parsed['symbols'])} symbols")
        return parsed
    except Exception as e:
        print(f"[segments] Failed to load: {e}")
        with _lock:
            _fail_ts = time.time()
        return _snapshot
    finally:
        _fetch_lock.release()


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _text(v, limit):
    return v.strip()[:limit] if isinstance(v, str) and v.strip() else None


def clean_entry(entry) -> list:
    """The years of a published entry reduced to what the page can draw: newest first, only segments
    with a positive revenue. [] when nothing is usable."""
    if not isinstance(entry, dict) or not isinstance(entry.get("years"), list):
        return []
    years = []
    for y in entry["years"][:MAX_YEARS]:
        if not isinstance(y, dict):
            continue
        label = _text(y.get("label"), 12)
        segs = []
        for s in y.get("segments") if isinstance(y.get("segments"), list) else []:
            if not isinstance(s, dict):
                continue
            name, rev = _text(s.get("name"), 60), _num(s.get("revenue"))
            if name is None or rev is None or rev <= 0:
                continue
            segs.append({"name": name, "revenue": rev, "result": _num(s.get("result"))})
        if label and segs:
            segs.sort(key=lambda s: -s["revenue"])
            years.append({"label": label, "end": _text(y.get("end"), 10), "segments": segs[:MAX_SEGMENTS]})
    return years


@router.get("/{symbol}/segments")
def get_segments(symbol: str):
    sym = symbol.upper().strip()
    empty = {"symbol": sym, "available": False, "as_of": None, "unit": "Cr", "years": []}
    if not SYMBOL_RE.match(sym):
        return empty
    snap = _load_snapshot()
    symbols = snap.get("symbols") if isinstance(snap, dict) else None
    entry = symbols.get(sym) if isinstance(symbols, dict) else None
    years = clean_entry(entry)
    if not years:
        return empty
    fetched = entry.get("fetched") if isinstance(entry, dict) else None
    return {"symbol": sym, "available": True, "as_of": fetched if isinstance(fetched, str) else None,
            "unit": "Cr", "years": years}
