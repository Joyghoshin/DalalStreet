"""
app/routers/financials_router.py
GET /api/stock/{symbol}/financials — profit & loss, balance sheet and cash flow (quarterly and annual).

The numbers come from financials.json, which a GitHub Action builds once a day and publishes to the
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

router = APIRouter(prefix="/api/stock", tags=["Financials"])

FINANCIALS_URL = os.getenv(
    "FINANCIALS_URL",
    "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/financials.json",
)
TTL = 3600
FAIL_BACKOFF = 300
MAX_BYTES = 25 * 1024 * 1024
SYMBOL_RE = re.compile(r"^[A-Z0-9&\-]{1,20}$")
STATEMENTS = ("income", "balance", "cashflow")
FREQS = ("quarterly", "annual")
STYLES = {"", "total", "sub", "indent"}
SOURCES = {"yahoo", "indianapi"}
KINDS = {"money", "share"}
MAX_PERIODS = 12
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
    if not FINANCIALS_URL.startswith("https://"):
        print(f"[financials] Invalid URL (must be https): {FINANCIALS_URL}")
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
        req = urllib.request.Request(FINANCIALS_URL, headers={"User-Agent": "DalalStreet/1.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("file too large")
        parsed = json.loads(raw.decode("utf-8"))
        if not isinstance(parsed, dict) or not isinstance(parsed.get("symbols"), dict):
            raise ValueError("unexpected format")
        with _lock:
            _snapshot, _snapshot_ts, _fail_ts = parsed, time.time(), 0.0
        print(f"[financials] Loaded {len(parsed['symbols'])} symbols")
        return parsed
    except Exception as e:
        print(f"[financials] Failed to load: {e}")
        with _lock:
            _fail_ts = time.time()
        return _snapshot
    finally:
        _fetch_lock.release()


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) else None


def _text(v, limit):
    return v.strip()[:limit] if isinstance(v, str) and v.strip() else None


def _clean_statement(raw):
    """{"periods": [...], "rows": [...]} with every row as long as the period list, or None."""
    if not isinstance(raw, dict) or not isinstance(raw.get("periods"), list) or not isinstance(raw.get("rows"), list):
        return None
    periods = []
    for p in raw["periods"][:MAX_PERIODS]:
        label = _text(p.get("label"), 12) if isinstance(p, dict) else None
        if label is None:
            return None  # a bad column would shift every value, so drop the statement
        periods.append({"label": label, "end": _text(p.get("end"), 10)})
    if not periods:
        return None
    rows = []
    for r in raw["rows"][:MAX_ROWS]:
        if not isinstance(r, dict):
            continue
        rid, label, vals = _text(r.get("id"), 30), _text(r.get("label"), 60), r.get("values")
        if rid is None or label is None or not isinstance(vals, list) or len(vals) != len(periods):
            continue
        values = [_num(v) for v in vals]
        if all(v is None for v in values):
            continue
        style = r.get("style") if r.get("style") in STYLES else ""
        kind = r.get("kind") if r.get("kind") in KINDS else "money"
        rows.append({"id": rid, "label": label, "style": style, "kind": kind, "values": values})
    source = raw.get("source") if raw.get("source") in SOURCES else "yahoo"
    return {"periods": periods, "rows": rows, "source": source} if rows else None


def clean_entry(entry) -> dict:
    """A published symbol entry reduced to what the page can safely draw. {} when nothing is usable."""
    if not isinstance(entry, dict):
        return {}
    currency, unit = _text(entry.get("currency"), 5), _text(entry.get("unit"), 10)
    if currency is None or unit is None:
        return {}
    out = {"currency": currency, "unit": unit}
    any_found = False
    for freq in FREQS:
        block = entry.get(freq)
        cleaned = {}
        if isinstance(block, dict):
            for stmt in STATEMENTS:
                st = _clean_statement(block.get(stmt))
                if st:
                    cleaned[stmt] = st
                    any_found = True
        out[freq] = cleaned
    return out if any_found else {}


@router.get("/{symbol}/financials")
def get_financials(symbol: str):
    sym = symbol.upper().strip()
    empty = {"symbol": sym, "available": False, "as_of": None, "currency": None, "unit": None,
             "quarterly": {}, "annual": {}}
    if not SYMBOL_RE.match(sym):
        return empty
    snap = _load_snapshot()
    symbols = snap.get("symbols") if isinstance(snap, dict) else None
    entry = clean_entry(symbols.get(sym)) if isinstance(symbols, dict) else {}
    if not entry:
        return empty
    generated = snap.get("generated_utc")
    return {"symbol": sym, "available": True, "as_of": generated if isinstance(generated, str) else None, **entry}
