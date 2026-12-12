"""
app/routers/peers_router.py
GET /api/stock/{symbol}/peers — the stock and its biggest peers (same industry, else same sector) with market cap,
P/E, P/B, dividend yield, ROE, ROCE and 1-year change, plus the peer median of each.

The numbers come from peers.json, which a GitHub Action builds once a day and publishes to the
`data` branch (nothing is fetched from Yahoo while serving). The file is
cached for an hour; if it cannot be fetched the last good copy is served, and a stock with no entry
gets {"available": false} rather than an error.
"""
import json
import math
import os
import re
import statistics
import threading
import time
import urllib.request

from fastapi import APIRouter

router = APIRouter(prefix="/api/stock", tags=["Peers"])

PEERS_URL = os.getenv(
    "PEERS_URL",
    "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/peers.json",
)
TTL = 3600
FAIL_BACKOFF = 300
MAX_BYTES = 25 * 1024 * 1024
SYMBOL_RE = re.compile(r"^[A-Z0-9&\-]{1,20}$")
MAX_PEERS = 8
MIN_INDUSTRY = 3   # the stock plus at least two peers; a wider sector is never used as a stand-in
METRICS = ("mcap", "pe", "pb", "dy", "roe", "roce", "chg")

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
    if not PEERS_URL.startswith("https://"):
        print(f"[peers] Invalid URL (must be https): {PEERS_URL}")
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
        req = urllib.request.Request(PEERS_URL, headers={"User-Agent": "DalalStreet/1.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("file too large")
        parsed = json.loads(raw.decode("utf-8"))
        if not isinstance(parsed, dict) or not isinstance(parsed.get("symbols"), dict):
            raise ValueError("unexpected format")
        with _lock:
            _snapshot, _snapshot_ts, _fail_ts = parsed, time.time(), 0.0
        print(f"[peers] Loaded {len(parsed['symbols'])} symbols")
        return parsed
    except Exception as e:
        print(f"[peers] Failed to load: {e}")
        with _lock:
            _fail_ts = time.time()
        return _snapshot
    finally:
        _fetch_lock.release()


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _text(v, limit):
    return v.strip()[:limit] if isinstance(v, str) and v.strip() else None


def _row(sym, e):
    if not isinstance(e, dict):
        return None
    mcap = _num(e.get("mcap"))
    if mcap is None or mcap <= 0:
        return None
    row = {"symbol": sym, "name": _text(e.get("name"), 80) or sym}
    for m in METRICS:
        row[m] = _num(e.get(m))
    return row


def _median(values):
    vals = [v for v in values if v is not None]
    return round(statistics.median(vals), 2) if len(vals) >= 2 else None


def build_peers(symbols: dict, sym: str):
    """(group_kind, group_name, rows, medians) for sym, or None. rows[0] is the stock itself.
    Peers are the largest stocks of the same industry. There is deliberately no fall-back to the sector: a whole
    sector holds unrelated businesses, and no peers is better than wrong ones."""
    me = symbols.get(sym)
    me_row = _row(sym, me)
    if me_row is None:
        return None
    industry = _text(me.get("industry"), 80)
    if not industry:
        return None
    members = [s for s, e in symbols.items() if isinstance(e, dict) and e.get("industry") == industry and _row(s, e)]
    if len(members) < MIN_INDUSTRY:
        return None
    others = sorted((_row(s, symbols[s]) for s in members if s != sym), key=lambda r: -r["mcap"])[:MAX_PEERS]
    medians = {m: _median([r[m] for r in others]) for m in METRICS}
    return "industry", industry, [me_row] + others, medians


@router.get("/{symbol}/peers")
def get_peers(symbol: str):
    sym = symbol.upper().strip()
    empty = {"symbol": sym, "available": False, "as_of": None, "group": None, "group_name": None,
             "rows": [], "medians": {}}
    if not SYMBOL_RE.match(sym):
        return empty
    snap = _load_snapshot()
    symbols = snap.get("symbols") if isinstance(snap, dict) else None
    built = build_peers(symbols, sym) if isinstance(symbols, dict) else None
    if not built:
        return empty
    kind, name, rows, medians = built
    generated = snap.get("generated_utc")
    return {"symbol": sym, "available": True, "as_of": generated if isinstance(generated, str) else None,
            "group": kind, "group_name": name, "rows": rows, "medians": medians}
