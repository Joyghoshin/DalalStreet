"""
app/routers/documents_router.py
GET /api/stock/{symbol}/documents — annual reports, investor presentations and earnings-call documents (transcripts,
recording links), all links to NSE filings.

The numbers come from documents.json, which a GitHub Action builds once a day and publishes to the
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

router = APIRouter(prefix="/api/stock", tags=["Documents"])

DOCUMENTS_URL = os.getenv(
    "DOCUMENTS_URL",
    "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/documents.json",
)
TTL = 3600
FAIL_BACKOFF = 300
MAX_BYTES = 40 * 1024 * 1024
SYMBOL_RE = re.compile(r"^[A-Z0-9&\-]{1,20}$")
MAX_ITEMS = 60
KINDS = ("transcript", "audio", "video", "recording")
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
    if not DOCUMENTS_URL.startswith("https://"):
        print(f"[documents] Invalid URL (must be https): {DOCUMENTS_URL}")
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
        req = urllib.request.Request(DOCUMENTS_URL, headers={"User-Agent": "DalalStreet/1.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("file too large")
        parsed = json.loads(raw.decode("utf-8"))
        if not isinstance(parsed, dict) or not isinstance(parsed.get("symbols"), dict):
            raise ValueError("unexpected format")
        with _lock:
            _snapshot, _snapshot_ts, _fail_ts = parsed, time.time(), 0.0
        print(f"[documents] Loaded {len(parsed['symbols'])} symbols")
        return parsed
    except Exception as e:
        print(f"[documents] Failed to load: {e}")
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
from datetime import date


def _url(v):
    if isinstance(v, str):
        p = urllib.parse.urlparse(v.strip())
        if p.scheme == "https" and p.netloc in ALLOWED_HOSTS:
            return v.strip()[:300]
    return None


def _day(v):
    try:
        return date.fromisoformat(str(v)[:10]).isoformat()
    except ValueError:
        return ""


def _items(raw, with_kind=False):
    out = []
    for x in raw if isinstance(raw, list) else []:
        if not isinstance(x, dict):
            continue
        label, url = _text(x.get("label"), 60), _url(x.get("url"))
        if not label or not url:
            continue
        item = {"label": label, "date": _day(x.get("date")), "url": url}
        if with_kind:
            item["kind"] = x.get("kind") if x.get("kind") in KINDS else "recording"
        out.append(item)
    return out[:MAX_ITEMS]


@router.get("/{symbol}/documents")
def get_documents(symbol: str):
    sym = symbol.upper().strip()
    empty = {"symbol": sym, "available": False, "annual": [], "presentations": [], "calls": []}
    if not SYMBOL_RE.match(sym):
        return empty
    snap = _load_snapshot()
    symbols = snap.get("symbols") if isinstance(snap, dict) else None
    e = symbols.get(sym) if isinstance(symbols, dict) else None
    if not isinstance(e, dict):
        return empty
    annual, pres, calls = _items(e.get("annual")), _items(e.get("presentations")), _items(e.get("calls"), True)
    if not (annual or pres or calls):
        return empty
    return {"symbol": sym, "available": True, "annual": annual, "presentations": pres, "calls": calls}
