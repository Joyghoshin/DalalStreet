"""
app/routers/earnings_router.py
GET /api/stock/{symbol}/earnings — result days with revenue, profit, revenue growth and the share-price move
around each announcement.

The numbers come from earnings.json, which a GitHub Action builds once a day and publishes to the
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

router = APIRouter(prefix="/api/stock", tags=["Earnings"])

EARNINGS_URL = os.getenv(
    "EARNINGS_URL",
    "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/earnings.json",
)
TTL = 3600
FAIL_BACKOFF = 300
MAX_BYTES = 25 * 1024 * 1024
SYMBOL_RE = re.compile(r"^[A-Z0-9&\-]{1,20}$")
MAX_ROWS = 40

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
    if not EARNINGS_URL.startswith("https://"):
        print(f"[earnings] Invalid URL (must be https): {EARNINGS_URL}")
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
        req = urllib.request.Request(EARNINGS_URL, headers={"User-Agent": "DalalStreet/1.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("file too large")
        parsed = json.loads(raw.decode("utf-8"))
        if not isinstance(parsed, dict) or not isinstance(parsed.get("symbols"), dict):
            raise ValueError("unexpected format")
        with _lock:
            _snapshot, _snapshot_ts, _fail_ts = parsed, time.time(), 0.0
        print(f"[earnings] Loaded {len(parsed['symbols'])} symbols")
        return parsed
    except Exception as e:
        print(f"[earnings] Failed to load: {e}")
        with _lock:
            _fail_ts = time.time()
        return _snapshot
    finally:
        _fetch_lock.release()


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _text(v, limit):
    return v.strip()[:limit] if isinstance(v, str) and v.strip() else None


from datetime import date


def _price(v):
    n = _num(v)
    return round(n, 2) if n is not None and n > 0 else None


def _day(v):
    try:
        return date.fromisoformat(str(v)[:10]).isoformat()
    except ValueError:
        return None


def clean_rows(entry):
    """Rows the page can draw, newest first: each needs a quarter end and a result date."""
    out = []
    for r in entry.get("rows") if isinstance(entry, dict) and isinstance(entry.get("rows"), list) else []:
        if not isinstance(r, dict):
            continue
        end, d = _day(r.get("end")), _day(r.get("date"))
        if not end or not d:
            continue
        move = _num(r.get("move"))
        out.append({"end": end, "date": d, "revenue": _num(r.get("revenue")), "pat": _num(r.get("pat")),
                    "rev_yoy": _num(r.get("rev_yoy")), "before": _price(r.get("before")), "after": _price(r.get("after")),
                    "move": round(move, 1) if move is not None and abs(move) < 100 else None})
    out.sort(key=lambda r: r["date"], reverse=True)
    return out[:MAX_ROWS]


@router.get("/{symbol}/earnings")
def get_earnings(symbol: str):
    sym = symbol.upper().strip()
    empty = {"symbol": sym, "available": False, "rows": [], "avg_move": None, "moves": 0}
    if not SYMBOL_RE.match(sym):
        return empty
    snap = _load_snapshot()
    symbols = snap.get("symbols") if isinstance(snap, dict) else None
    entry = symbols.get(sym) if isinstance(symbols, dict) else None
    rows = clean_rows(entry)
    if not rows:
        return empty
    moves = [abs(r["move"]) for r in rows if r["move"] is not None]
    return {"symbol": sym, "available": True, "rows": rows, "moves": len(moves),
            "avg_move": round(sum(moves) / len(moves), 1) if moves else None}
