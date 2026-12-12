"""
app/routers/ownership_router.py
GET /api/stock/{symbol}/ownership — shareholding pattern by quarter (promoters, FII, MF+DII, public) and the
named holders above 1%.

The numbers come from shareholding.json, which a GitHub Action builds once a day and publishes to the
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

router = APIRouter(prefix="/api/stock", tags=["Ownership"])

OWNERSHIP_URL = os.getenv(
    "OWNERSHIP_URL",
    "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/shareholding.json",
)
TTL = 3600
FAIL_BACKOFF = 300
MAX_BYTES = 25 * 1024 * 1024
SYMBOL_RE = re.compile(r"^[A-Z0-9&\-]{1,20}$")
MAX_QUARTERS = 24
MAX_HOLDERS = 15
GROUPS = ("promoters", "fii", "dii", "public")
CATEGORIES = ("PROMOTER", "FII", "MF", "DII", "INSURANCE", "PUBLIC", "OTHER")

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
    if not OWNERSHIP_URL.startswith("https://"):
        print(f"[ownership] Invalid URL (must be https): {OWNERSHIP_URL}")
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
        req = urllib.request.Request(OWNERSHIP_URL, headers={"User-Agent": "DalalStreet/1.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("file too large")
        parsed = json.loads(raw.decode("utf-8"))
        if not isinstance(parsed, dict) or not isinstance(parsed.get("symbols"), dict):
            raise ValueError("unexpected format")
        with _lock:
            _snapshot, _snapshot_ts, _fail_ts = parsed, time.time(), 0.0
        print(f"[ownership] Loaded {len(parsed['symbols'])} symbols")
        return parsed
    except Exception as e:
        print(f"[ownership] Failed to load: {e}")
        with _lock:
            _fail_ts = time.time()
        return _snapshot
    finally:
        _fetch_lock.release()


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _text(v, limit):
    return v.strip()[:limit] if isinstance(v, str) and v.strip() else None


def _pct(v):
    n = _num(v)
    return round(n, 2) if n is not None and 0 <= n <= 100 else None


def clean_entry(entry):
    """(quarters, holders) reduced to what the page can draw. Quarters newest first; a quarter needs a date and at
    least two of the four groups. Holders are the named holders above 1% of the latest quarter."""
    if not isinstance(entry, dict):
        return [], []
    quarters = []
    for q in entry.get("quarters") if isinstance(entry.get("quarters"), list) else []:
        if not isinstance(q, dict):
            continue
        end = _text(q.get("end"), 10)
        vals = {g: _pct(q.get(g)) for g in GROUPS}
        if end and sum(v is not None for v in vals.values()) >= 2:
            quarters.append({"end": end, **vals})
    quarters.sort(key=lambda q: q["end"], reverse=True)
    holders = []
    for h in entry.get("holders") if isinstance(entry.get("holders"), list) else []:
        if not isinstance(h, dict):
            continue
        name, pct = _text(h.get("name"), 80), _pct(h.get("pct"))
        if name and pct is not None and pct > 1:
            cat = _text(h.get("category"), 12)
            cat = cat.upper() if cat else "OTHER"
            holders.append({"name": name, "category": cat if cat in CATEGORIES else "OTHER", "pct": pct})
    holders.sort(key=lambda h: -h["pct"])
    return quarters[:MAX_QUARTERS], holders[:MAX_HOLDERS]


def clean_labels(entry):
    """Optional display names for the dii / public groups (e.g. 'MF / Insurance' when the source has no DII split)."""
    raw = entry.get("labels") if isinstance(entry, dict) else None
    out = {}
    if isinstance(raw, dict):
        for k in ("dii", "public"):
            v = raw.get(k)
            if isinstance(v, str) and 0 < len(v.strip()) <= 24:
                out[k] = v.strip()
    return out


@router.get("/{symbol}/ownership")
def get_ownership(symbol: str):
    sym = symbol.upper().strip()
    empty = {"symbol": sym, "available": False, "as_of": None, "quarters": [], "holders": []}
    if not SYMBOL_RE.match(sym):
        return empty
    snap = _load_snapshot()
    symbols = snap.get("symbols") if isinstance(snap, dict) else None
    entry = symbols.get(sym) if isinstance(symbols, dict) else None
    quarters, holders = clean_entry(entry)
    if not quarters:
        return empty
    fetched = entry.get("fetched") if isinstance(entry, dict) else None
    return {"symbol": sym, "available": True, "as_of": fetched if isinstance(fetched, str) else None,
            "quarters": quarters, "holders": holders, "labels": clean_labels(entry)}
