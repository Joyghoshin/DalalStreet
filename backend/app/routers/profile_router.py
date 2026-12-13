"""
app/routers/profile_router.py
GET /api/stock/{symbol}/profile — company description, location, employees, website and officers (About Business).

The numbers come from profile.json, which a GitHub Action builds once a day and publishes to the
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

router = APIRouter(prefix="/api/stock", tags=["Profile"])

PROFILE_URL = os.getenv(
    "PROFILE_URL",
    "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/profile.json",
)
TTL = 3600
FAIL_BACKOFF = 300
MAX_BYTES = 40 * 1024 * 1024
SYMBOL_RE = re.compile(r"^[A-Z0-9&\-]{1,20}$")
MAX_PEOPLE = 15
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
    if not PROFILE_URL.startswith("https://"):
        print(f"[profile] Invalid URL (must be https): {PROFILE_URL}")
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
        req = urllib.request.Request(PROFILE_URL, headers={"User-Agent": "DalalStreet/1.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("file too large")
        parsed = json.loads(raw.decode("utf-8"))
        if not isinstance(parsed, dict) or not isinstance(parsed.get("symbols"), dict):
            raise ValueError("unexpected format")
        with _lock:
            _snapshot, _snapshot_ts, _fail_ts = parsed, time.time(), 0.0
        print(f"[profile] Loaded {len(parsed['symbols'])} symbols")
        return parsed
    except Exception as e:
        print(f"[profile] Failed to load: {e}")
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


def _site(v):
    if isinstance(v, str):
        p = urllib.parse.urlparse(v.strip())
        if p.scheme in ("http", "https") and p.netloc and "." in p.netloc:
            return f"https://{p.netloc}"[:100]
    return ""


def _people(raw):
    out = []
    for p in raw if isinstance(raw, list) else []:
        if not isinstance(p, dict):
            continue
        name, title = _text(p.get("name"), 80), _text(p.get("title"), 90)
        if not name or not title:
            continue
        age = _num(p.get("age"))
        out.append({"name": name, "title": title, "age": int(age) if age and 18 <= age <= 100 else None})
    return out[:MAX_PEOPLE]


@router.get("/{symbol}/profile")
def get_profile(symbol: str):
    sym = symbol.upper().strip()
    empty = {"symbol": sym, "available": False}
    if not SYMBOL_RE.match(sym):
        return empty
    snap = _load_snapshot()
    symbols = snap.get("symbols") if isinstance(snap, dict) else None
    e = symbols.get(sym) if isinstance(symbols, dict) else None
    if not isinstance(e, dict):
        return empty
    people, summary = _people(e.get("people")), _text(e.get("summary"), 1500)
    if not (people or summary):
        return empty
    employees = _num(e.get("employees"))
    return {"symbol": sym, "available": True, "summary": summary, "sector": _text(e.get("sector"), 60), "industry": _text(e.get("industry"), 80),
            "city": _text(e.get("city"), 60), "state": _text(e.get("state"), 60), "country": _text(e.get("country"), 60),
            "website": _site(e.get("website")), "employees": int(employees) if employees and employees > 0 else None, "people": people}
