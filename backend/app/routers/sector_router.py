"""
app/routers/sector_router.py
GET /api/market/nifty50          — the 50 stocks of the Nifty 50 (default watchlist)
GET /api/market/sector-indices   — Nifty sector indices for the scrolling strip

Sector indices come from NSE's allIndices feed (one call returns every index). The backend tries NSE
directly (cached 1 min while the market is open, 10 min otherwise). Some hosts are blocked by NSE, so if
that fails it serves indices.json, a snapshot the nightly GitHub Action publishes to the `data` branch.
Names that cannot be matched in either source are listed under "missing" instead of being invented.
"""
import http.cookiejar
import json
import os
import re
import threading
import time
import urllib.request
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter

router = APIRouter(prefix="/api/market", tags=["Market"])

SNAPSHOT_URL = os.getenv(
    "INDICES_URL",
    "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/indices.json",
)
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
HEADERS = {"User-Agent": UA, "Accept": "application/json, text/plain, */*",
           "Accept-Language": "en-US,en;q=0.9", "Referer": "https://www.nseindia.com/"}

# Nifty 50 as published by NSE in August 2026. Used until the snapshot supplies a fresher list.
NIFTY50 = [
    "ADANIENT", "ADANIPORTS", "APOLLOHOSP", "ASIANPAINT", "AXISBANK", "BAJAJ-AUTO", "BAJAJFINSV",
    "BAJFINANCE", "BEL", "BHARTIARTL", "CIPLA", "COALINDIA", "DRREDDY", "EICHERMOT", "ETERNAL",
    "GRASIM", "HCLTECH", "HDFCBANK", "HDFCLIFE", "HINDALCO", "HINDUNILVR", "ICICIBANK", "INDIGO",
    "INFY", "ITC", "JIOFIN", "JSWSTEEL", "KOTAKBANK", "LT", "M&M", "MARUTI", "MAXHEALTH",
    "NESTLEIND", "NTPC", "ONGC", "POWERGRID", "RELIANCE", "SBILIFE", "SBIN", "SHRIRAMFIN",
    "SUNPHARMA", "TATACONSUM", "TATASTEEL", "TCS", "TECHM", "TITAN", "TMPV", "TRENT",
    "ULTRACEMCO", "WIPRO",
]

# Display name -> names NSE might use for it (compared after normalising).
WANTED = [
    ("Nifty Auto", ["NIFTY AUTO"]),
    ("Nifty Bank", ["NIFTY BANK"]),
    ("Nifty Capital Goods", ["NIFTY CAPITAL GOODS"]),
    ("Nifty Cement", ["NIFTY CEMENT"]),
    ("Nifty Chemicals", ["NIFTY CHEMICALS"]),
    ("Nifty Commercial & Transport Services", ["NIFTY COMMERCIAL AND TRANSPORT SERVICES", "NIFTY COMMERCIAL TRANSPORT SERVICES", "NIFTY COMMERCIAL SERVICES"]),
    ("Nifty Construction", ["NIFTY CONSTRUCTION"]),
    ("Nifty Consumer Durables", ["NIFTY CONSUMER DURABLES"]),
    ("Nifty Consumer Services", ["NIFTY CONSUMER SERVICES"]),
    ("Nifty Financial Services", ["NIFTY FINANCIAL SERVICES", "NIFTY FIN SERVICE"]),
    ("Nifty Financial Services 25/50", ["NIFTY FINANCIAL SERVICES 25/50", "NIFTY FIN SERVICE 25/50"]),
    ("Nifty FMCG", ["NIFTY FMCG"]),
    ("Nifty Healthcare", ["NIFTY HEALTHCARE INDEX", "NIFTY HEALTHCARE"]),
    ("Nifty Hospitals", ["NIFTY HOSPITALS"]),
    ("Nifty Housing Finance", ["NIFTY HOUSING FINANCE"]),
    ("Nifty Insurance", ["NIFTY INSURANCE"]),
    ("Nifty IT", ["NIFTY IT"]),
    ("Nifty Media", ["NIFTY MEDIA"]),
    ("Nifty Metal", ["NIFTY METAL"]),
    ("Nifty NBFC", ["NIFTY NBFC"]),
    ("Nifty Oil & Gas", ["NIFTY OIL AND GAS", "NIFTY OIL & GAS"]),
    ("Nifty Pharma", ["NIFTY PHARMA"]),
    ("Nifty Power", ["NIFTY POWER"]),
    ("Nifty Private Bank", ["NIFTY PRIVATE BANK", "NIFTY PVT BANK"]),
    ("Nifty PSU Bank", ["NIFTY PSU BANK"]),
    ("Nifty Realty", ["NIFTY REALTY"]),
    ("Nifty REITs & Realty", ["NIFTY REITS & INVITS", "NIFTY REITS AND INVITS", "NIFTY REITS & REALTY", "NIFTY REITS AND REALTY", "NIFTY REIT & INVIT"]),
    ("Nifty Retail", ["NIFTY RETAIL"]),
    ("Nifty Telecommunications", ["NIFTY TELECOMMUNICATIONS", "NIFTY TELECOM"]),
]

IST = timezone(timedelta(hours=5, minutes=30))
_lock = threading.Lock()
_live = {"rows": None, "ts": 0.0, "fail": 0.0}
_snap = {"data": None, "ts": 0.0, "fail": 0.0}


def _norm(name) -> str:
    s = str(name or "").upper().replace("&", " AND ")
    return re.sub(r"\s+", " ", re.sub(r"[^A-Z0-9/ ]", " ", s)).strip()


def _market_open() -> bool:
    n = datetime.now(IST)
    m = n.hour * 60 + n.minute
    return n.weekday() < 5 and 555 <= m < 930


def _fetch_nse() -> list:
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    try:
        op.open(urllib.request.Request("https://www.nseindia.com/", headers={**HEADERS, "Accept": "text/html"}), timeout=8).read(500)
    except Exception:
        pass   # the home page may answer 403 yet still set the cookies the API wants
    with op.open(urllib.request.Request("https://www.nseindia.com/api/allIndices", headers=HEADERS), timeout=12) as r:
        j = json.loads(r.read(3_000_000).decode("utf-8", "replace"))
    rows = j.get("data") if isinstance(j, dict) else None
    if not isinstance(rows, list) or not rows:
        raise ValueError("allIndices returned no rows")
    return [r for r in rows if isinstance(r, dict)]


def _live_rows():
    now = time.time()
    ttl = 60 if _market_open() else 600
    with _lock:
        if _live["rows"] and now - _live["ts"] < ttl:
            return _live["rows"]
        if now - _live["fail"] < 120:
            return _live["rows"] if _live["rows"] and now - _live["ts"] < 6 * 3600 else None
    try:
        rows = _fetch_nse()
        with _lock:
            _live.update(rows=rows, ts=time.time())
        return rows
    except Exception as e:
        print(f"[sector] NSE live fetch failed: {type(e).__name__}: {str(e)[:80]}")
        with _lock:
            _live["fail"] = time.time()
            return _live["rows"] if _live["rows"] and time.time() - _live["ts"] < 6 * 3600 else None


def _snapshot():
    now = time.time()
    with _lock:
        if _snap["data"] and now - _snap["ts"] < 3600:
            return _snap["data"]
        if now - _snap["fail"] < 300:
            return _snap["data"]
    if not SNAPSHOT_URL.startswith("https://"):
        return _snap["data"]
    try:
        with urllib.request.urlopen(urllib.request.Request(SNAPSHOT_URL, headers={"User-Agent": "DalalStreet"}), timeout=10) as r:
            d = json.loads(r.read(5_000_000).decode("utf-8"))
        if not isinstance(d, dict):
            raise ValueError("bad snapshot")
        with _lock:
            _snap.update(data=d, ts=time.time())
        return d
    except Exception as e:
        print(f"[sector] snapshot fetch failed: {type(e).__name__}: {str(e)[:80]}")
        with _lock:
            _snap["fail"] = time.time()
            return _snap["data"]


def _num(v):
    try:
        f = float(str(v).replace(",", ""))
        return f if f == f and abs(f) != float("inf") else None
    except (TypeError, ValueError):
        return None


def _build(rows, source) -> tuple:
    by_name = {}
    for r in rows:
        for key in (r.get("index"), r.get("indexSymbol")):
            if key:
                by_name.setdefault(_norm(key), r)
    out, missing = [], []
    for display, aliases in WANTED:
        r = next((by_name[_norm(a)] for a in aliases if _norm(a) in by_name), None)
        price = _num(r.get("last")) if r else None
        if not r or price is None or price <= 0:
            missing.append(display)
            continue
        out.append({
            "name": display,
            "price": price,
            "change": _num(r.get("variation")) or 0.0,
            "changePct": _num(r.get("percentChange")) or 0.0,
            "source": source,
        })
    return out, missing


@router.get("/sector-indices")
def sector_indices():
    rows = _live_rows()
    if rows:
        out, missing = _build(rows, "live")
        return {"available": bool(out), "source": "live", "indices": out, "missing": missing}
    snap = _snapshot()
    if snap and isinstance(snap.get("data"), list):
        out, missing = _build([r for r in snap["data"] if isinstance(r, dict)], "snapshot")
        return {"available": bool(out), "source": "snapshot", "asOf": snap.get("asOf"), "indices": out, "missing": missing}
    return {"available": False, "source": "none", "indices": [], "missing": [d for d, _ in WANTED]}


@router.get("/nifty50")
def nifty50():
    snap = _snapshot()
    syms = snap.get("nifty50") if isinstance(snap, dict) else None
    if isinstance(syms, list) and 45 <= len(syms) <= 55 and all(isinstance(s, str) and re.fullmatch(r"[A-Z0-9&\-]{1,20}", s) for s in syms):
        return {"name": "Nifty 50", "symbols": syms, "source": "snapshot"}
    return {"name": "Nifty 50", "symbols": NIFTY50, "source": "builtin"}
