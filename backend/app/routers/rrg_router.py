"""
app/routers/rrg_router.py — Relative Rotation Graph numbers.

GET /api/rrg/sectors?tf=daily|weekly                 every sector against the Nifty 50, with its recent path
GET /api/rrg/stocks?sector=Nifty%20IT&tf=daily       the tracked stocks of one sector against the Nifty 50
GET /api/rrg/stock/{symbol}?tf=daily                 one stock and its sector, for the small chart in the toolkit

Source: rrg_history.json, a snapshot the nightly GitHub Action writes to the `data` branch (about a year of daily
closes). Nothing is fetched from Yahoo here.

How the two numbers are worked out (an approximation of the JdK RS-Ratio / RS-Momentum, which are proprietary):
  RS            = 100 x price / Nifty 50
  raw ratio     = 100 x short average of RS / long average of RS        (above 100 = relative strength is rising)
  RS-Ratio      = 100 + (raw ratio - 100) / s1,   s1 = typical spread of raw ratio across the group
  RS-Momentum   = 100 + (RS-Ratio - RS-Ratio k periods ago) / s2,   s2 = typical spread of that change
Daily uses averages of 10 and 50 days and k = 5. Weekly uses 4 and 13 weeks and k = 2.
Quadrants: Leading (ratio and momentum >= 100), Weakening (ratio >= 100, momentum < 100),
Lagging (both < 100), Improving (ratio < 100, momentum >= 100).
"""
import json
import math
import os
import threading
import time
import urllib.request
from datetime import date

from fastapi import APIRouter, HTTPException, Query

router = APIRouter(prefix="/api/rrg", tags=["Rotation"])

URL = os.getenv("RRG_HISTORY_URL", "https://raw.githubusercontent.com/Joyghoshin/DalalStreet/data/rrg_history.json")
PARAMS = {"daily": (10, 50, 5, 120), "weekly": (4, 13, 2, 52)}   # short, long, k, points returned
_state = {"data": None, "ts": 0.0, "fail": 0.0}
_calc = {}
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
        with urllib.request.urlopen(urllib.request.Request(URL, headers={"User-Agent": "DalalStreet"}), timeout=15) as r:
            d = json.loads(r.read(8_000_000).decode("utf-8"))
        if not isinstance(d, dict) or not d.get("dates") or not isinstance(d.get("indices"), dict):
            raise ValueError("bad snapshot")
        with _lock:
            _state.update(data=d, ts=time.time())
            _calc.clear()
        return d
    except Exception as e:
        print(f"[rrg] snapshot fetch failed: {type(e).__name__}: {str(e)[:80]}")
        with _lock:
            _state["fail"] = time.time()
            return _state["data"]


# ------------------------------------------------------------------ maths
def _resample_weekly(dates, series_list):
    """Keep the last trading day of each ISO week. Returns (new_dates, new_series_list)."""
    keep = []
    for i, d in enumerate(dates):
        y, w, _ = date.fromisoformat(d).isocalendar()
        if i + 1 < len(dates):
            y2, w2, _ = date.fromisoformat(dates[i + 1]).isocalendar()
            if (y, w) == (y2, w2):
                continue
        keep.append(i)
    return [dates[i] for i in keep], [[s[i] for i in keep] for s in series_list]


def _sma(x, n):
    out = [None] * len(x)
    for i in range(n - 1, len(x)):
        w = x[i - n + 1:i + 1]
        if all(v is not None for v in w):
            out[i] = sum(w) / n
    return out


def _raw_ratio(price, bench, n1, n2):
    rs = [100.0 * p / b if p is not None and b else None for p, b in zip(price, bench)]
    s, l = _sma(rs, n1), _sma(rs, n2)
    return [100.0 * a / b if a is not None and b else None for a, b in zip(s, l)]


def _spread(values):
    v = [x for x in values if x is not None]
    if len(v) < 10:
        return 1.0
    m = sum(v) / len(v)
    sd = math.sqrt(sum((x - m) ** 2 for x in v) / len(v))
    return sd if sd > 1e-9 else 1.0


def _quadrant(r, m):
    if r is None or m is None:
        return None
    if r >= 100:
        return "Leading" if m >= 100 else "Weakening"
    return "Improving" if m >= 100 else "Lagging"


def _compute(group, dates, bench, tf):
    """group: {name: closes aligned to dates}. Returns ({name: (ratio[], momentum[])}, dates)."""
    n1, n2, k, _ = PARAMS[tf]
    names = list(group)
    series = [group[n] for n in names] + [bench]
    if tf == "weekly":
        dates, series = _resample_weekly(dates, series)
    bench = series[-1]
    raws = [_raw_ratio(s, bench, n1, n2) for s in series[:-1]]
    pooled = [v - 100.0 for r in raws for v in r if v is not None]
    s1 = _spread([100.0 + x for x in pooled]) if pooled else 1.0
    ratios = [[None if v is None else 100.0 + (v - 100.0) / s1 for v in r] for r in raws]
    diffs = [[(r[i] - r[i - k]) if i >= k and r[i] is not None and r[i - k] is not None else None for i in range(len(r))] for r in ratios]
    s2 = _spread([v for d in diffs for v in d])
    moms = [[None if v is None else 100.0 + v / s2 for v in d] for d in diffs]
    return {n: (ratios[i], moms[i]) for i, n in enumerate(names)}, dates


def _entry(name, kind, members, ratio, mom, dates, close, n_out):
    """Summary plus the last n_out points of one series."""
    quad = [_quadrant(r, m) for r, m in zip(ratio, mom)]
    i = len(quad) - 1
    while i >= 0 and quad[i] is None:
        i -= 1
    if i < 0:
        return None
    cur = quad[i]
    j = i
    while j >= 0 and quad[j] == cur:
        j -= 1
    prev = quad[j] if j >= 0 and quad[j] else None
    since = dates[j + 1] if j + 1 < len(dates) else dates[i]
    day = None
    c = [v for v in close if v is not None]
    if len(c) >= 2 and c[-2]:
        day = round((c[-1] / c[-2] - 1) * 100, 2)
    sl = slice(max(0, len(dates) - n_out), len(dates))
    rd = lambda a: [None if v is None else round(v, 2) for v in a[sl]]
    return {"name": name, "kind": kind, "members": members,
            "ratio": round(ratio[i], 1), "momentum": round(mom[i], 1), "quadrant": cur, "previous": prev,
            "since": since, "periods": i - j, "day_pct": day,
            "path_ratio": rd(ratio), "path_momentum": rd(mom)}


def _headline(e):
    t = f"{e['name']} is in the {e['quadrant']} quadrant (RS-Ratio {e['ratio']:.1f}, RS-Momentum {e['momentum']:.1f})"
    if e.get("previous") and e["previous"] != e["quadrant"]:
        t += f", moved from {e['previous']}"
    return t


def _snapshot_or_503():
    snap = _load()
    if not snap:
        raise HTTPException(status_code=503, detail="rotation data not available yet")
    return snap


def _tf(tf):
    if tf not in PARAMS:
        raise HTTPException(status_code=400, detail="tf must be daily or weekly")
    return tf


def _sector_calc(snap, tf):
    key = ("sectors", tf, snap.get("asof"))
    with _lock:
        hit = _calc.get(key)
    if hit:
        return hit
    group = {n: v["close"] for n, v in snap["indices"].items()}
    res, dates = _compute(group, snap["dates"], snap["bench_close"], tf)
    with _lock:
        _calc[key] = (res, dates)
    return res, dates


def _stock_calc(snap, tf, syms):
    key = ("stocks", tf, snap.get("asof"), tuple(sorted(syms)))
    with _lock:
        hit = _calc.get(key)
    if hit:
        return hit
    group = {s: snap["stocks"][s]["close"] for s in syms}
    res, dates = _compute(group, snap["dates"], snap["bench_close"], tf)
    with _lock:
        if len(_calc) > 200:
            _calc.clear()
        _calc[key] = (res, dates)
    return res, dates


def _path_dates(dates, tf):
    return dates[max(0, len(dates) - PARAMS[tf][3]):]


# ------------------------------------------------------------------ endpoints
@router.get("/sectors")
def sectors(tf: str = Query("daily")):
    tf = _tf(tf)
    snap = _snapshot_or_503()
    res, dates = _sector_calc(snap, tf)
    n_out = PARAMS[tf][3]
    out = []
    for name, (ratio, mom) in res.items():
        meta = snap["indices"][name]
        # basket/index closes are daily; day_pct is always the last daily move
        e = _entry(name, meta["kind"], meta.get("members", 0), ratio, mom, dates, meta["close"], n_out)
        if e:
            e["headline"] = _headline(e)
            out.append(e)
    out.sort(key=lambda e: -e["ratio"])
    counts = {}
    for e in out:
        counts[e["quadrant"]] = counts.get(e["quadrant"], 0) + 1
    return {"available": bool(out), "benchmark": snap.get("benchmark", "Nifty 50"), "timeframe": tf,
            "asof": snap.get("asof"), "dates": _path_dates(dates, tf), "counts": counts, "sectors": out,
            "method": "approximation of RS-Ratio / RS-Momentum from daily closes; baskets are equal-weighted tracked stocks"}


@router.get("/stocks")
def stocks(sector: str = Query(..., max_length=60), tf: str = Query("daily")):
    tf = _tf(tf)
    snap = _snapshot_or_503()
    if sector not in snap["indices"]:
        raise HTTPException(status_code=404, detail="unknown sector")
    syms = [s for s, v in snap["stocks"].items() if sector in v.get("sectors", [])]
    if not syms:
        return {"available": False, "sector": sector, "stocks": [], "asof": snap.get("asof")}
    sec_res, sec_dates = _sector_calc(snap, tf)
    n_out = PARAMS[tf][3]
    meta = snap["indices"][sector]
    sec_entry = None
    if sector in sec_res:
        sec_entry = _entry(sector, meta["kind"], meta.get("members", 0), *sec_res[sector], sec_dates, meta["close"], n_out)
        if sec_entry:
            sec_entry["headline"] = _headline(sec_entry)
    res, dates = _stock_calc(snap, tf, syms)
    out = []
    for s in syms:
        v = snap["stocks"][s]
        e = _entry(s, "stock", 0, *res[s], dates, v["close"], n_out)
        if e:
            e["company"] = v.get("name") or s
            out.append(e)
    out.sort(key=lambda e: -e["ratio"])
    counts = {}
    for e in out:
        counts[e["quadrant"]] = counts.get(e["quadrant"], 0) + 1
    movers = sorted((e for e in out if e["day_pct"] is not None), key=lambda e: -abs(e["day_pct"]))[:5]
    return {"available": bool(out), "sector": sector, "kind": meta["kind"], "benchmark": snap.get("benchmark", "Nifty 50"),
            "timeframe": tf, "asof": snap.get("asof"), "dates": _path_dates(dates, tf), "counts": counts,
            "summary": sec_entry, "movers": [{"symbol": e["name"], "day_pct": e["day_pct"]} for e in movers],
            "stocks": out}


@router.get("/stock/{symbol}")
def one_stock(symbol: str, tf: str = Query("daily")):
    tf = _tf(tf)
    sym = symbol.upper().strip()
    snap = _snapshot_or_503()
    v = snap["stocks"].get(sym)
    if not v:
        return {"available": False, "symbol": sym}
    sec_res, sec_dates = _sector_calc(snap, tf)
    sector = next((n for n in v["sectors"] if n in sec_res), None)
    group = [s for s, x in snap["stocks"].items() if sector and sector in x.get("sectors", [])] or [sym]
    res, dates = _stock_calc(snap, tf, group)
    n_out = PARAMS[tf][3]
    stock_entry = _entry(sym, "stock", 0, *res[sym], dates, v["close"], n_out)
    sec_entry = None
    if sector:
        meta = snap["indices"][sector]
        sec_entry = _entry(sector, meta["kind"], meta.get("members", 0), *sec_res[sector], sec_dates, meta["close"], n_out)
        if sec_entry:
            sec_entry["headline"] = _headline(sec_entry)
    return {"available": bool(stock_entry), "symbol": sym, "benchmark": snap.get("benchmark", "Nifty 50"), "timeframe": tf,
            "asof": snap.get("asof"), "dates": _path_dates(dates, tf), "stock": stock_entry, "sector": sec_entry}
