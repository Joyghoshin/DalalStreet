"""
app/routers/toolkit_router.py — the AI Toolkit behind a stock page.

GET /api/stock/{symbol}/toolkit/rotation   where money is moving between sector indices, and where this stock's sector stands
GET /api/stock/{symbol}/toolkit/insights   up to 5 notable updates for the stock
GET /api/stock/{symbol}/toolkit/morning    3 opening-briefing notes for the stock
GET /api/market/logos                      company website domains, used to draw logos

Every number comes from data the app already holds (live quote, peers, earnings, events, ownership snapshots and
NSE's index feed). Rules pick the facts. When the LLM is available it only rewords them, and its answer is thrown
away if it contains a number that was not in the facts, so a stock never gets an invented figure.
"""
import json
import re
import threading
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter

router = APIRouter(prefix="/api", tags=["Toolkit"])

SYMBOL_RE = re.compile(r"^[A-Z0-9&\-]{1,20}$")
IST = timezone(timedelta(hours=5, minutes=30))
BENCH = "NIFTY 50"
CACHE_TTL = 1800
LLM_PER_MINUTE = 20

# ---------------------------------------------------------------- sector mapping
# (words in Yahoo's industry label, NSE index name as shown on the strip). First match wins.
INDUSTRY_RULES = [
    (("bank",), "Nifty Bank"),
    (("insurance",), "Nifty Insurance"),
    (("mortgage", "housing finance"), "Nifty Housing Finance"),
    (("credit services", "asset management", "capital markets", "financial", "nbfc"), "Nifty Financial Services"),
    (("software", "information technology", "it services", "computer", "semiconductor", "internet content"), "Nifty IT"),
    (("auto", "truck", "recreational vehicles"), "Nifty Auto"),
    (("drug", "pharma", "biotech"), "Nifty Pharma"),
    (("medical care", "hospital"), "Nifty Hospitals"),
    (("medical", "healthcare", "diagnostic"), "Nifty Healthcare"),
    (("steel", "aluminum", "copper", "metal", "coal", "mining", "gold"), "Nifty Metal"),
    (("oil", "gas", "petroleum"), "Nifty Oil & Gas"),
    (("utilities", "power", "renewable", "solar"), "Nifty Power"),
    (("food", "beverage", "tobacco", "household", "personal products", "confection", "packaged"), "Nifty FMCG"),
    (("cement", "building materials"), "Nifty Cement"),
    (("chemical", "agricultural inputs", "fertilizer"), "Nifty Chemicals"),
    (("real estate",), "Nifty Realty"),
    (("telecom",), "Nifty Telecommunications"),
    (("media", "entertainment", "broadcasting", "advertising", "publishing"), "Nifty Media"),
    (("engineering", "construction", "infrastructure"), "Nifty Construction"),
    (("electrical", "machinery", "aerospace", "defense", "industrial", "tools", "conglomerate"), "Nifty Capital Goods"),
    (("consumer electronics", "electronic components", "electronic equipment", "electronics"), "Nifty Consumer Durables"),
    (("retail", "department stores", "specialty retail"), "Nifty Retail"),
    (("apparel", "footwear", "luxury", "durables", "furnishings", "appliance", "leisure products"), "Nifty Consumer Durables"),
    (("restaurant", "travel", "airline", "lodging", "gambling", "resorts"), "Nifty Consumer Services"),
    (("marine", "logistics", "trucking", "railroad", "airport", "freight", "shipping"), "Nifty Commercial & Transport Services"),
]
SECTOR_FALLBACK = {
    "technology": "Nifty IT", "financial services": "Nifty Financial Services", "healthcare": "Nifty Healthcare",
    "basic materials": "Nifty Metal", "energy": "Nifty Oil & Gas", "utilities": "Nifty Power",
    "consumer defensive": "Nifty FMCG", "industrials": "Nifty Capital Goods", "real estate": "Nifty Realty",
    "communication services": "Nifty Telecommunications", "consumer cyclical": "Nifty Consumer Services",
}


def map_sector(sector, industry):
    ind, sec = (industry or "").lower(), (sector or "").lower()
    for words, index in INDUSTRY_RULES:
        if any(w in ind for w in words):
            return index
    return SECTOR_FALLBACK.get(sec)


# ---------------------------------------------------------------- small helpers
def _num(v):
    try:
        f = float(str(v).replace(",", ""))
        return f if f == f and abs(f) != float("inf") else None
    except (TypeError, ValueError):
        return None


def _pct(now, then):
    n, t = _num(now), _num(then)
    return round((n / t - 1) * 100, 2) if n and t and t > 0 else None


def _diff(a, b):
    return round(a - b, 2) if a is not None and b is not None else None


def _safe(fn, *a):
    try:
        return fn(*a)
    except Exception as e:
        print(f"[toolkit] {getattr(fn, '__name__', 'call')} failed: {type(e).__name__}: {str(e)[:80]}")
        return None


def _fmt_cr(v):
    return f"₹{v:,.0f} Cr"


# ---------------------------------------------------------------- sector rotation
def _index_rows():
    from app.routers import sector_router as sr
    rows = sr._live_rows()
    if rows:
        return rows
    snap = sr._snapshot()
    return [r for r in (snap.get("data") if isinstance(snap, dict) else None) or [] if isinstance(r, dict)]


def _norm_idx(name):
    return re.sub(r"[^A-Z0-9]", "", str(name or "").upper().replace("&", "AND"))


def _row_metrics(r):
    last = _num(r.get("last"))
    return {
        "last": last,
        "d1": _num(r.get("percentChange")),
        "w1": _pct(last, r.get("oneWeekAgo")),
        "m1": _num(r.get("perChange30d")) if _num(r.get("perChange30d")) is not None else _pct(last, r.get("oneMonthAgo")),
        "y1": _num(r.get("perChange365d")) if _num(r.get("perChange365d")) is not None else _pct(last, r.get("oneYearAgo")),
    }


def _status(rel_1m, rel_1w):
    if rel_1m is None:
        return "unknown"
    if rel_1m >= 2 and (rel_1w is None or rel_1w >= 0):
        return "inflow"
    if rel_1m <= -2 and (rel_1w is None or rel_1w <= 0):
        return "outflow"
    if rel_1m < 0 and rel_1w is not None and rel_1w >= 1:
        return "turning_up"
    if rel_1m > 0 and rel_1w is not None and rel_1w <= -1:
        return "cooling"
    return "neutral"


STATUS_TEXT = {
    "inflow": "Money is flowing in",
    "outflow": "Money is flowing out",
    "turning_up": "Turning up after a weak month",
    "cooling": "Cooling after a strong month",
    "neutral": "In line with the market",
    "unknown": "Not enough history",
}


def build_rotation(rows, index_name):
    from app.routers.sector_router import WANTED, _norm
    by = {_norm_idx(r.get("index")): r for r in rows if isinstance(r, dict)}
    bench_row = by.get(_norm_idx(BENCH))
    if not bench_row:
        return None
    bm = _row_metrics(bench_row)
    out = []
    for display, aliases in WANTED:
        r = next((by[_norm_idx(a)] for a in aliases if _norm_idx(a) in by), None)
        if not r:
            continue
        m = _row_metrics(r)
        if m["last"] is None:
            continue
        rel_w, rel_m, rel_y = _diff(m["w1"], bm["w1"]), _diff(m["m1"], bm["m1"]), _diff(m["y1"], bm["y1"])
        out.append({"name": display, "d1": m["d1"], "w1": m["w1"], "m1": m["m1"], "y1": m["y1"],
                    "rel_w1": rel_w, "rel_m1": rel_m, "rel_y1": rel_y, "status": _status(rel_m, rel_w),
                    "mine": display == index_name})
    out.sort(key=lambda x: (x["rel_m1"] is None, -(x["rel_m1"] or 0)))
    for i, x in enumerate(out, 1):
        x["rank"] = i
    return {"benchmark": {"name": "Nifty 50", "d1": bm["d1"], "w1": bm["w1"], "m1": bm["m1"], "y1": bm["y1"]}, "rows": out}


def rotation_summary(rot, index_name):
    mine = next((x for x in rot["rows"] if x["mine"]), None) if rot else None
    if not mine:
        return None
    n = len(rot["rows"])
    text = f"{mine['name']}: {STATUS_TEXT[mine['status']].lower()}."
    if mine["rel_m1"] is not None:
        side = "ahead of" if mine["rel_m1"] >= 0 else "behind"
        text = f"{mine['name']} is {abs(mine['rel_m1']):.1f} points {side} the Nifty 50 over one month and ranks {mine['rank']} of {n} sector indices."
    return {"headline": STATUS_TEXT[mine["status"]], "text": text, "rank": mine["rank"], "of": n, "status": mine["status"]}


def _stock_sector(sym):
    from app.routers import peers_router
    snap = _safe(peers_router._load_snapshot) or {}
    e = (snap.get("symbols") or {}).get(sym) if isinstance(snap, dict) else None
    if not isinstance(e, dict):
        return None, None, None
    return e.get("sector"), e.get("industry"), e.get("name")


@router.get("/stock/{symbol}/toolkit/rotation")
def rotation(symbol: str):
    sym = symbol.upper().strip()
    if not SYMBOL_RE.match(sym):
        return {"symbol": sym, "available": False}
    sector, industry, _ = _stock_sector(sym)
    index_name = map_sector(sector, industry)
    rows = _safe(_index_rows) or []
    rot = build_rotation(rows, index_name) if rows else None
    if not rot or not rot["rows"]:
        return {"symbol": sym, "available": False, "reason": "Index data is not available right now."}
    return {"symbol": sym, "available": True, "sector": sector, "industry": industry, "index": index_name,
            "summary": rotation_summary(rot, index_name), **rot,
            "note": "Relative strength against the Nifty 50 is a price-based proxy for where money is moving. It is not a record of fund flows."}


# ---------------------------------------------------------------- facts for insights and morning notes
def collect(sym):
    """Everything we know about the stock, already checked: each part may be None."""
    from app.routers import earnings_router, events_router, ownership_router, peers_router
    from app.routers.stock_router import get_overview
    f = {"symbol": sym}
    ov = _safe(get_overview, sym) or {}
    f["name"] = ov.get("longName") or ov.get("shortName") or sym
    for k, src in (("price", "price"), ("change_pct", "change_pct"), ("day_high", "day_high"), ("day_low", "day_low"),
                   ("high52", "week52_high"), ("low52", "week52_low"), ("pe", "trailingPE"), ("roe", "returnOnEquity")):
        f[k] = _num(ov.get(src))
    f["prev_close"] = round(f["price"] - (_num(ov.get("change")) or 0), 2) if f["price"] is not None and _num(ov.get("change")) is not None else None
    f["earnings"] = _safe(earnings_router.get_earnings, sym)
    f["events"] = _safe(events_router.get_events, sym)
    f["peers"] = _safe(peers_router.get_peers, sym)
    f["ownership"] = _safe(ownership_router.get_ownership, sym) if hasattr(ownership_router, "get_ownership") else None
    sector, industry, _ = _stock_sector(sym)
    f["sector"], f["industry"], f["index"] = sector, industry, map_sector(sector, industry)
    rows = _safe(_index_rows) or []
    rot = build_rotation(rows, f["index"]) if rows else None
    f["rotation"] = rotation_summary(rot, f["index"]) if rot else None
    f["rot_mine"] = next((x for x in rot["rows"] if x["mine"]), None) if rot else None
    return f


def _days_ago(ts):
    try:
        t = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        if t.tzinfo is None:
            t = t.replace(tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - t).total_seconds() / 86400
    except Exception:
        return None


def insight_candidates(f):
    """Facts worth a line, best first. Each is {tag, title, body, priority}; body holds only numbers from the data."""
    c = []
    # latest result and the market's reaction
    e = f.get("earnings")
    if isinstance(e, dict) and e.get("available") and e["rows"]:
        r = e["rows"][0]
        age = _days_ago(r["date"] + "T00:00:00")
        bits = []
        if r.get("rev_yoy") is not None:
            bits.append(f"revenue {r['rev_yoy']:+.1f}% year on year")
        if r.get("pat") is not None:
            bits.append(f"profit after tax {_fmt_cr(r['pat'])}")
        if r.get("move") is not None:
            bits.append(f"the stock moved {r['move']:+.1f}% the day after")
        if bits:
            avg = f" Its average move after results is {e['avg_move']:.1f}%." if e.get("avg_move") is not None else ""
            c.append({"tag": "Earnings", "title": f"Quarter ended {r['end']}: results takeaway",
                      "body": "; ".join(bits).capitalize() + "." + avg, "priority": 90 if age is not None and age < 45 else 60})
    # price against the 52-week range
    p, hi, lo = f.get("price"), f.get("high52"), f.get("low52")
    if p and hi and lo and hi > lo:
        off_hi, above_lo = (hi - p) / hi * 100, (p - lo) / lo * 100
        pos = (p - lo) / (hi - lo) * 100
        if off_hi <= 5:
            c.append({"tag": "Price", "title": "Trading near its 52-week high", "priority": 80,
                      "body": f"The stock is {off_hi:.1f}% below its 52-week high of ₹{hi:,.2f} and {above_lo:.0f}% above its low."})
        elif pos <= 15:
            c.append({"tag": "Price", "title": "Close to its 52-week low", "priority": 80,
                      "body": f"The stock is only {above_lo:.1f}% above its 52-week low of ₹{lo:,.2f} and {off_hi:.0f}% below its high."})
        else:
            c.append({"tag": "Price", "title": "Where it sits in the 52-week range", "priority": 40,
                      "body": f"At ₹{p:,.2f} the stock is {off_hi:.0f}% below its 52-week high and {above_lo:.0f}% above its low."})
    # valuation against peers
    pe = f.get("pe")
    pr = f.get("peers")
    med = (pr or {}).get("medians", {}).get("pe") if isinstance(pr, dict) else None
    if pe and med and pe > 0 and med > 0:
        gap = (pe / med - 1) * 100
        word = "premium" if gap >= 0 else "discount"
        c.append({"tag": "Valuation", "title": f"P/E at a {abs(gap):.0f}% {word} to peers", "priority": 70 if abs(gap) >= 20 else 45,
                  "body": f"Price to earnings is {pe:.1f} against a peer median of {med:.1f} in {(pr.get('group_name') or 'its group')}."})
    # recent exchange news
    ev = f.get("events")
    if isinstance(ev, dict) and ev.get("available"):
        recent = [x for x in ev["events"] if (_days_ago(x["ts"]) or 999) <= 30]
        news = [x for x in recent if x["type"] in ("results", "filings", "ratings")]
        if news:
            x = news[0]
            c.append({"tag": "Filings", "title": f"{len(news)} exchange update{'s' if len(news) > 1 else ''} in the last 30 days", "priority": 75,
                      "body": f"Latest: {x['title']}"})
        ins = [x for x in recent if x["type"] == "insider"]
        if ins:
            c.append({"tag": "Insider", "title": f"{len(ins)} insider trade{'s' if len(ins) > 1 else ''} disclosed in 30 days", "priority": 65,
                      "body": f"Latest: {ins[0]['title']}"})
        act = [x for x in recent if x["type"] == "corporate_actions"]
        if act:
            c.append({"tag": "Corporate action", "title": "Recent corporate action", "priority": 62, "body": act[0]["title"]})
    # who owns it: promoter and FII change over the last quarter
    o = f.get("ownership")
    qs = o.get("quarters") if isinstance(o, dict) and o.get("available") else None
    if isinstance(qs, list) and len(qs) >= 2:
        q0, q1 = qs[0], qs[1]
        for key, label in (("promoters", "Promoter"), ("fii", "FII")):
            a_, b_ = _num(q0.get(key)), _num(q1.get(key))
            if a_ is not None and b_ is not None and abs(a_ - b_) >= 0.3:
                c.append({"tag": "Ownership", "title": f"{label} holding {'up' if a_ > b_ else 'down'} {abs(a_ - b_):.1f} points", "priority": 66,
                          "body": f"{label} holding moved from {b_:.1f}% to {a_:.1f}% in the quarter ended {q0['end']}."})
    # sector backdrop
    rot, mine = f.get("rotation"), f.get("rot_mine")
    if rot and mine:
        c.append({"tag": "Sector", "title": f"{f['index']}: {rot['headline'].lower()}", "priority": 68, "body": rot["text"]})
    # today's move
    if f.get("change_pct") is not None and abs(f["change_pct"]) >= 2:
        c.append({"tag": "Price", "title": f"Big move today: {f['change_pct']:+.2f}%", "priority": 85,
                  "body": f"The stock is {'up' if f['change_pct'] > 0 else 'down'} {abs(f['change_pct']):.2f}% at ₹{f['price']:,.2f}."})
    return c


def pick_insights(f, n=5):
    c = sorted(insight_candidates(f), key=lambda x: -x["priority"])
    out, seen = [], set()
    for x in c:
        key = (x["tag"], x["title"][:12])
        if x["tag"] in seen and len(c) > n:
            continue
        seen.add(x["tag"])
        out.append(x)
        if len(out) == n:
            break
    for x in c:                       # not enough different tags: fill from the rest
        if len(out) >= n:
            break
        if x not in out:
            out.append(x)
    return [{k: v for k, v in x.items() if k != "priority"} for x in out]


def morning_notes(f):
    notes = []
    # 1. what happened since the last close
    ev = f.get("events")
    fresh = []
    if isinstance(ev, dict) and ev.get("available"):
        fresh = [x for x in ev["events"] if (_days_ago(x["ts"]) or 999) <= 2 and x["type"] in ("results", "filings", "ratings", "corporate_actions")]
    if fresh:
        notes.append({"tag": "Overnight", "title": f"{len(fresh)} new exchange update{'s' if len(fresh) > 1 else ''} since the last session",
                      "body": f"Latest: {fresh[0]['title']}"})
    else:
        sec = f.get("rotation")
        extra = f" Its sector index, {f['index']}: {sec['headline'].lower()}." if sec and f.get("index") else ""
        notes.append({"tag": "Overnight", "title": "No new exchange filings since the last session",
                      "body": "Nothing new has been filed with NSE in the last two days." + extra})
    # 2. levels from the latest session
    p, h, l, pc = f.get("price"), f.get("day_high"), f.get("day_low"), f.get("prev_close")
    if p and h and l and h >= l:
        pivot = (h + l + p) / 3
        r1, s1 = 2 * pivot - l, 2 * pivot - h
        body = f"Last traded ₹{p:,.2f}. The latest session ranged ₹{l:,.2f} to ₹{h:,.2f}"
        body += f" and the previous close was ₹{pc:,.2f}." if pc else "."
        body += f" Pivot ₹{pivot:,.2f}, resistance ₹{r1:,.2f}, support ₹{s1:,.2f}."
        notes.append({"tag": "Levels", "title": "Key price levels to watch", "body": body})
    elif f.get("high52") and f.get("low52"):
        notes.append({"tag": "Levels", "title": "Key price levels to watch",
                      "body": f"52-week range ₹{f['low52']:,.2f} to ₹{f['high52']:,.2f}."})
    # 3. what to watch at the open
    watch = []
    mine = f.get("rot_mine")
    if mine and mine.get("w1") is not None:
        watch.append(f"{f['index']} is {mine['w1']:+.1f}% over the past week")
    e = f.get("earnings")
    if isinstance(e, dict) and e.get("available") and e.get("avg_move") is not None:
        watch.append(f"the stock usually moves about {e['avg_move']:.1f}% on result days")
    if f.get("change_pct") is not None:
        watch.append(f"it last traded {f['change_pct']:+.2f}% from the previous close")
    if watch:
        notes.append({"tag": "Watch", "title": "What to watch at the open", "body": "; ".join(watch).capitalize() + "."})
    return notes[:3]


# ---------------------------------------------------------------- LLM wording, with a guard
_llm_calls = []
_llm_lock = threading.Lock()
NUM_RE = re.compile(r"\d[\d,]*\.?\d*")


def _digits(text):
    return {n.replace(",", "").rstrip(".") for n in NUM_RE.findall(text or "")}


def _llm_allowed():
    now = time.time()
    with _llm_lock:
        while _llm_calls and now - _llm_calls[0] > 60:
            _llm_calls.pop(0)
        if len(_llm_calls) >= LLM_PER_MINUTE:
            return False
        _llm_calls.append(now)
        return True


def reword(items, kind, name):
    """Ask the LLM for crisper wording. Returns the items unchanged unless every reply passes the checks."""
    if not items or not _llm_allowed():
        return items, "rules"
    try:
        from app.services import ai_chat
        prompt = (
            f"You write short notes for an Indian stock research app. Stock: {name}. Rewrite each note below so it reads "
            "clearly: a title of at most 9 words and a body of one or two plain sentences.\n"
            "Rules: use only facts and numbers that appear in the note. Do not add numbers, forecasts, targets or advice. "
            "Keep the same order and the same count. Reply with only a JSON array of objects with keys title and body.\n\n"
            + json.dumps([{"title": i["title"], "body": i["body"]} for i in items], ensure_ascii=False)
        )
        start = time.time()
        resp = ai_chat.client.chat.completions.create(
            model=ai_chat.MODEL, messages=[{"role": "user", "content": prompt}], max_tokens=700, temperature=0.2)
        usage = getattr(resp, "usage", None)
        ai_chat._log_to_central_tracker(f"toolkit_{kind}", getattr(usage, "prompt_tokens", 0), getattr(usage, "completion_tokens", 0),
                                        int((time.time() - start) * 1000), True)
        text = (resp.choices[0].message.content or "").strip()
        text = re.sub(r"^```(?:json)?|```$", "", text, flags=re.M).strip()
        data = json.loads(text)
        if not isinstance(data, list) or len(data) != len(items):
            return items, "rules"
        out = []
        for old, new in zip(items, data):
            t, b = str(new.get("title", "")).strip(), str(new.get("body", "")).strip()
            allowed = _digits(old["title"] + " " + old["body"])
            if not t or not b or len(t) > 90 or len(b) > 320 or not _digits(t + " " + b) <= allowed:
                return items, "rules"
            out.append({**old, "title": t, "body": b})
        return out, "ai"
    except Exception as e:
        print(f"[toolkit] LLM reword failed: {type(e).__name__}: {str(e)[:100]}")
        return items, "rules"


_cache = {}


def _cached(kind, sym, make):
    key = (kind, sym)
    hit = _cache.get(key)
    now = time.time()
    if hit and now - hit[0] < CACHE_TTL:
        return hit[1]
    value = make()
    if len(_cache) > 400:
        _cache.clear()
    _cache[key] = (now, value)
    return value


def _notes_response(kind, sym, builder):
    def make():
        f = collect(sym)
        items = builder(f)
        if not items:
            return {"symbol": sym, "available": False, "items": []}
        items, source = reword(items, kind, f["name"])
        return {"symbol": sym, "available": True, "name": f["name"], "source": source, "items": items,
                "generated_at": datetime.now(IST).isoformat(timespec="minutes")}
    return _cached(kind, sym, make)


@router.get("/stock/{symbol}/toolkit/insights")
def insights(symbol: str):
    sym = symbol.upper().strip()
    if not SYMBOL_RE.match(sym):
        return {"symbol": sym, "available": False, "items": []}
    return _notes_response("insights", sym, pick_insights)


@router.get("/stock/{symbol}/toolkit/morning")
def morning(symbol: str):
    sym = symbol.upper().strip()
    if not SYMBOL_RE.match(sym):
        return {"symbol": sym, "available": False, "items": []}
    return _notes_response("morning", sym, morning_notes)


# ---------------------------------------------------------------- logos
# Domains for the Nifty 50, so logos work before the profile job has reached every stock.
SEED_DOMAINS = {
    "ADANIENT": "adani.com", "ADANIPORTS": "adaniports.com", "APOLLOHOSP": "apollohospitals.com", "ASIANPAINT": "asianpaints.com",
    "AXISBANK": "axisbank.com", "BAJAJ-AUTO": "bajajauto.com", "BAJAJFINSV": "bajajfinserv.in", "BAJFINANCE": "bajajfinserv.in",
    "BEL": "bel-india.in", "BHARTIARTL": "airtel.in", "CIPLA": "cipla.com", "COALINDIA": "coalindia.in", "DRREDDY": "drreddys.com",
    "EICHERMOT": "eicher.in", "ETERNAL": "zomato.com", "GRASIM": "grasim.com", "HCLTECH": "hcltech.com", "HDFCBANK": "hdfcbank.com",
    "HDFCLIFE": "hdfclife.com", "HINDALCO": "hindalco.com", "HINDUNILVR": "hul.co.in", "ICICIBANK": "icicibank.com",
    "INDIGO": "goindigo.in", "INFY": "infosys.com", "ITC": "itcportal.com", "JIOFIN": "jiofinance.com", "JSWSTEEL": "jsw.in",
    "KOTAKBANK": "kotak.com", "LT": "larsentoubro.com", "M&M": "mahindra.com", "MARUTI": "marutisuzuki.com",
    "MAXHEALTH": "maxhealthcare.in", "NESTLEIND": "nestle.in", "NTPC": "ntpc.co.in", "ONGC": "ongcindia.com",
    "POWERGRID": "powergrid.in", "RELIANCE": "ril.com", "SBILIFE": "sbilife.co.in", "SBIN": "sbi.co.in",
    "SHRIRAMFIN": "shriramfinance.in", "SUNPHARMA": "sunpharma.com", "TATACONSUM": "tataconsumer.com", "TATASTEEL": "tatasteel.com",
    "TCS": "tcs.com", "TECHM": "techmahindra.com", "TITAN": "titancompany.in", "TMPV": "tatamotors.com", "TRENT": "trentlimited.com",
    "ULTRACEMCO": "ultratechcement.com", "WIPRO": "wipro.com",
}
_logo_cache = {"ts": 0.0, "map": None}


@router.get("/market/logos")
def logos():
    now = time.time()
    if _logo_cache["map"] is not None and now - _logo_cache["ts"] < 3600:
        return {"domains": _logo_cache["map"]}
    out = dict(SEED_DOMAINS)
    try:
        from app.routers import profile_router
        snap = profile_router._load_snapshot()
        for sym, e in ((snap or {}).get("symbols") or {}).items():
            site = profile_router._site(e.get("website")) if isinstance(e, dict) else ""
            host = site.replace("https://", "").replace("www.", "") if site else ""
            if host and SYMBOL_RE.match(str(sym)):
                out[sym] = host
    except Exception as ex:
        print(f"[toolkit] logos: {type(ex).__name__}: {str(ex)[:80]}")
    _logo_cache.update(ts=now, map=out)
    return {"domains": out}
