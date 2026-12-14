"""
app/routers/bse_router.py
GET /api/market/bse-indices — BSE indices for the second strip in the top bar.

Values are end-of-day closes from bse_indices.json, a snapshot the nightly GitHub Action publishes to the
`data` branch (Yahoo and BSE both block most cloud servers). The file is cached for an hour; if it cannot be
fetched the last good copy is served. Indices that have no data are listed under "missing".
"""
import json
import os
import threading
import time
import urllib.request

from fastapi import APIRouter

router = APIRouter(prefix="/api/market", tags=["Market"])

URL = os.getenv("BSE_INDICES_URL", "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/bse_indices.json")
ORDER = [
    "BSE SENSEX 50", "BSE SENSEX Next 50", "BSE SENSEX Next 30", "BSE SENSEX Sixty", "BSE India 150",
    "BSE 100", "BSE 200", "BSE 500", "BSE 1000", "BSE Total Market", "BSE AllCap", "BSE LargeCap",
    "BSE MidCap", "BSE SmallCap", "BSE 150 MidCap", "BSE 250 SmallCap", "BSE 250 LargeMidCap",
    "BSE 400 MidSmallCap", "BSE 250 MicroCap", "BSE BANKEX", "BSE Information Technology", "BSE TECK",
    "BSE Healthcare", "BSE Auto", "BSE Fast Moving Consumer Goods", "BSE Consumer Durables",
    "BSE Consumer Discretionary", "BSE Capital Goods", "BSE Industrials", "BSE Metal", "BSE Oil & Gas",
    "BSE Energy", "BSE Power", "BSE Utilities", "BSE Realty", "BSE Financial Services", "BSE Insurance",
    "BSE Housing Finance", "BSE Hospitals", "BSE Telecommunication", "BSE Commodities", "BSE Services",
]
_state = {"data": None, "ts": 0.0, "fail": 0.0}
_lock = threading.Lock()


def _load():
    now = time.time()
    with _lock:
        if _state["data"] and now - _state["ts"] < 3600:
            return _state["data"]
        if now - _state["fail"] < 300:
            return _state["data"]
    if not URL.startswith("https://"):
        return _state["data"]
    try:
        with urllib.request.urlopen(urllib.request.Request(URL, headers={"User-Agent": "DalalStreet"}), timeout=10) as r:
            d = json.loads(r.read(2_000_000).decode("utf-8"))
        if not isinstance(d, dict) or not isinstance(d.get("data"), list):
            raise ValueError("bad snapshot")
        with _lock:
            _state.update(data=d, ts=time.time())
        return d
    except Exception as e:
        print(f"[bse] snapshot fetch failed: {type(e).__name__}: {str(e)[:80]}")
        with _lock:
            _state["fail"] = time.time()
            return _state["data"]


def _num(v):
    try:
        f = float(v)
        return f if f == f and abs(f) != float("inf") else None
    except (TypeError, ValueError):
        return None


@router.get("/bse-indices")
def bse_indices():
    snap = _load()
    if not snap:
        return {"available": False, "indices": [], "missing": ORDER}
    by = {r.get("name"): r for r in snap["data"] if isinstance(r, dict)}
    out, missing = [], []
    for name in ORDER:
        r = by.get(name)
        price = _num(r.get("last")) if r else None
        if price is None or price <= 0:
            missing.append(name)
            continue
        out.append({"name": name, "price": price, "change": _num(r.get("change")) or 0.0,
                    "changePct": _num(r.get("changePct")) or 0.0})
    return {"available": bool(out), "asOf": snap.get("asOf"), "indices": out, "missing": missing}
