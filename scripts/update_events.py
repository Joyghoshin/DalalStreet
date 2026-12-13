"""
scripts/update_events.py

Builds events.json for the Events Timeline: recent exchange announcements, corporate actions and insider trades
for each stock, from NSE's public JSON feeds (no key needed).

    python scripts/update_events.py --symbols-from /tmp/fundamentals.json --out /tmp/events.json \
        [--previous /tmp/previous_events.json] [--max-minutes 45] [--log /tmp/events.log]

Documents (--docs-out): the same announcements also yield investor presentations and earnings-call documents
(transcripts, audio/video recording links), and NSE's annual-reports list gives the annual reports:
    {"symbols": {"COFORGE": {"fetched": "...", "ar_fetched": "...",
        "annual": [{"label": "FY26", "date": "2026-08-02", "url": "..."}],
        "presentations": [{"label": "Q2 FY27 deck", "date": "2026-10-23", "url": "..."}],
        "calls": [{"label": "Q2 FY27 · Transcript", "kind": "transcript", "date": "...", "url": "..."}]}}}
The annual-reports list is requested only when a stock has none yet or its copy is over 30 days old.

Output:
    {"generated_utc": "...", "count": N, "symbols": {"COFORGE": {"fetched": "2026-12-13", "events": [
        {"ts": "2026-12-11 11:53", "type": "filings", "title": "...", "detail": "...", "url": "https://..."}, ...]}}}
    (newest first; type is results | filings | corporate_actions | insider | ratings)

* announcements -> results / ratings / filings (by keywords); corporate actions feed -> corporate_actions; insider
  trading disclosures (PIT) -> insider. Bulk/block deals are not available from the feed, so there is no deals type.
* NSE blocks fast clients: requests are spaced out, a blocked answer (an HTML page) is retried with a fresh session,
  and 15 failures in a row stop the run. A stock whose announcements could not be fetched keeps its previous events;
  corporate actions and insider trades are kept per type the same way. Stalest stocks go first and the run stops
  after --max-minutes, so every stock refreshes over a few nights at worst.
"""
import argparse
import http.cookiejar
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/124.0 Safari/537.36")
HEADERS = {"User-Agent": UA, "Accept": "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9",
           "Referer": "https://www.nseindia.com/"}
BASE = "https://www.nseindia.com/api"
FEEDS = {
    "ann": BASE + "/corporate-announcements?index=equities&symbol={s}",
    "ca": BASE + "/corporates-corporateActions?index=equities&symbol={s}",
    "pit": BASE + "/corporates-pit?index=equities&symbol={s}",
    "ar": BASE + "/annual-reports?index=equities&symbol={s}",
}
MAX_ANN, MAX_CA, MAX_PIT = 80, 20, 25
ANN_DAYS = 400
STOP_AFTER_FAILURES = 15
GENERIC = {"general updates", "updates", "general"}
ALLOWED_HOSTS = ("nsearchives.nseindia.in", "nsearchives.nseindia.com", "www.nseindia.com", "archives.nseindia.com")
TYPES = ("results", "filings", "corporate_actions", "insider", "ratings")


AR_DAYS = 30
MAX_PRES, MAX_CALLS, MAX_AR = 30, 40, 20
SKIP = object()          # "not requested this run" (different from None = "requested and failed")


class Blocked(Exception):
    """NSE answered with a block page / error after all retries."""


class Nse:
    def __init__(self, sleep=2.0):
        self.sleep = sleep
        self._new_session()

    def _new_session(self):
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        try:
            self.op.open(urllib.request.Request("https://www.nseindia.com/", headers={**HEADERS, "Accept": "text/html"}), timeout=15).read(1000)
        except Exception:
            pass   # the home page may answer 403 yet still set the cookies the API wants

    def get(self, url):
        last = "?"
        for attempt in range(3):
            time.sleep(self.sleep * (1 + attempt))
            try:
                with self.op.open(urllib.request.Request(url, headers=HEADERS), timeout=25) as r:
                    return json.loads(r.read(6_000_000).decode("utf-8", "replace"))
            except Exception as e:
                last = f"{type(e).__name__}: {str(e)[:80]}"
                self._new_session()
                time.sleep(3 * (attempt + 1))
        raise Blocked(last)


def records(j):
    if isinstance(j, dict):
        j = j.get("data")
    return [r for r in j if isinstance(r, dict)] if isinstance(j, list) else []


def _s(v, limit):
    return re.sub(r"\s+", " ", v).strip()[:limit] if isinstance(v, str) and v.strip() and v.strip() != "-" else ""


def _dt(text, fmts):
    for f in fmts:
        try:
            return datetime.strptime(str(text).strip(), f)
        except ValueError:
            pass
    return None


def _url(v):
    if isinstance(v, str):
        p = urllib.parse.urlparse(v.strip())
        if p.scheme == "https" and p.netloc in ALLOWED_HOSTS:
            return v.strip()[:300]
    return ""


def classify(desc: str, text: str) -> str:
    t = f"{desc} {text}".lower()
    if "credit rating" in t or "rating action" in t:
        return "ratings"
    d = desc.lower()
    if "financial result" in t or ("outcome of board meeting" in d and "result" in t) or "integrated filing" in d:
        return "results"
    return "filings"


def money(v):
    try:
        n = float(v)
    except (TypeError, ValueError):
        return ""
    if n >= 1e7:
        return f"₹{n / 1e7:.2f} Cr"
    if n >= 1e5:
        return f"₹{n / 1e5:.2f} L"
    return f"₹{n:,.0f}" if n > 0 else ""


def from_announcement(r):
    d = _dt(r.get("sort_date") or r.get("an_dt"), ("%Y-%m-%d %H:%M:%S", "%d-%b-%Y %H:%M:%S"))
    if d is None:
        return None
    desc, text = _s(r.get("desc"), 160), _s(r.get("attchmntText"), 240)
    summary = _s(r.get("voiceSummary"), 170)
    if not desc and not text:
        return None
    generic = desc.lower() in GENERIC or not desc
    title = text if generic and text else desc
    detail = "" if generic and text else (summary or text)
    if detail and detail.lower() == title.lower():
        detail = ""
    return {"ts": d.strftime("%Y-%m-%d %H:%M"), "type": classify(desc, text), "title": title, "detail": detail,
            "url": _url(r.get("attchmntFile"))}


def from_action(r):
    d = _dt(r.get("exDate"), ("%d-%b-%Y",)) or _dt(r.get("recDate"), ("%d-%b-%Y",))
    subject = _s(r.get("subject"), 160)
    if d is None or not subject:
        return None
    bits = []
    if _s(r.get("exDate"), 20):
        bits.append(f"Ex-date {r['exDate']}")
    if _s(r.get("recDate"), 20):
        bits.append(f"Record date {r['recDate']}")
    return {"ts": d.strftime("%Y-%m-%d 00:00"), "type": "corporate_actions", "title": subject, "detail": " · ".join(bits), "url": ""}


def from_insider(r):
    d = _dt(r.get("date"), ("%d-%b-%Y %H:%M", "%d-%b-%Y")) or _dt(r.get("intimDt"), ("%d-%b-%Y",))
    name = _s(r.get("acqName"), 60)
    if d is None or not name:
        return None
    kind = _s(r.get("tdpTransactionType"), 20)
    verb = {"buy": "bought", "sell": "sold"}.get(kind.lower(), kind.lower() or "traded")
    try:
        qty = f"{int(float(r.get('secAcq'))):,} shares"
    except (TypeError, ValueError):
        qty = "shares"
    bits = [b for b in (_s(r.get("personCategory"), 50), _s(r.get("acqMode"), 40), money(r.get("secVal"))) if b]
    return {"ts": d.strftime("%Y-%m-%d %H:%M"), "type": "insider", "title": f"{name} {verb} {qty}",
            "detail": " · ".join(bits), "url": ""}


def build_events(ann, ca, pit, today: date):
    cutoff = (today - timedelta(days=ANN_DAYS)).strftime("%Y-%m-%d")
    out = {"ann": [], "ca": [], "pit": []}
    for key, rows, fn, cap in (("ann", ann, from_announcement, MAX_ANN), ("ca", ca, from_action, MAX_CA), ("pit", pit, from_insider, MAX_PIT)):
        if rows is None:
            out[key] = None
            continue
        evs, seen = [], set()
        for r in rows:
            e = fn(r)
            if not e or (key == "ann" and e["ts"][:10] < cutoff):
                continue
            k = (e["ts"], e["title"], e["url"])
            if k not in seen:
                seen.add(k)
                evs.append(e)
        evs.sort(key=lambda e: e["ts"], reverse=True)
        out[key] = evs[:cap]
    return out


def quarter_label(d: date):
    """"SEP'26" (the quarter end) for a filing made 7-60 days after a quarter end, else None.
    Quarter ends, not "Q2 FY27", so companies with a calendar-year financial year are labelled correctly too."""
    y = d.year
    for e in (date(y, 12, 31), date(y, 9, 30), date(y, 6, 30), date(y, 3, 31), date(y - 1, 12, 31)):
        if 7 <= (d - e).days <= 60:
            return f"{e.strftime('%b').upper()}'{e.year % 100:02d}"
    return None


def _nice(d: date):
    return d.strftime("%d %b %y")


def doc_kind(desc: str, text: str, url: str):
    """('presentation' | 'transcript' | 'audio' | 'video' | 'recording' | None) for an announcement."""
    dl, t = desc.lower(), f"{desc} {text}".lower()
    if "press release" in dl or "fact sheet" in t:
        return None
    if dl == "investor presentation" or any(k in t for k in (
            "investor presentation", "analyst presentation", "earnings presentation", "results presentation",
            "about presentation", "analyst/investor presentation")):
        return "presentation"
    if "transcript" in t:
        return "transcript"
    if "recording" in t or "audio" in t or "video" in t:
        u = url.lower()
        if "audio" in t or "audio" in u:
            return "audio"
        if "video" in t or "video" in u:
            return "video"
        return "recording"
    return None


def build_call_docs(rows):
    pres, calls, seen = [], [], set()
    for r in rows:
        d = _dt(r.get("sort_date") or r.get("an_dt"), ("%Y-%m-%d %H:%M:%S", "%d-%b-%Y %H:%M:%S"))
        url = _url(r.get("attchmntFile"))
        if d is None or not url or url in seen:
            continue
        kind = doc_kind(_s(r.get("desc"), 160), _s(r.get("attchmntText"), 240), url)
        if kind is None:
            continue
        seen.add(url)
        day, q = d.date(), quarter_label(d.date())
        if kind == "presentation":
            pres.append({"label": f"{q} deck" if q else f"Presentation · {_nice(day)}", "date": day.isoformat(), "url": url})
        else:
            name = {"transcript": "Transcript", "audio": "Audio recording", "video": "Video recording", "recording": "Recording"}[kind]
            calls.append({"label": f"{q} · {name}" if q else f"{name} · {_nice(day)}", "kind": kind, "date": day.isoformat(), "url": url})
    key = lambda x: x["date"]
    return sorted(pres, key=key, reverse=True)[:MAX_PRES], sorted(calls, key=key, reverse=True)[:MAX_CALLS]


def build_annual(rows):
    best = {}
    for r in rows:
        url = _url(r.get("fileName"))
        to_yr = _s(r.get("toYr"), 4)
        if not url or not to_yr.isdigit():
            continue
        d = _dt(r.get("broadcast_dttm"), ("%d-%b-%Y %H:%M:%S",)) or _dt(r.get("disseminationDateTime"), ("%d-%b-%Y %H:%M:%S",))
        item = {"year": int(to_yr), "label": f"FY{int(to_yr) % 100:02d}", "date": d.strftime("%Y-%m-%d") if d else "", "url": url}
        old = best.get(item["label"])
        if old is None or (old["url"].endswith(".zip") and not url.endswith(".zip")) or (
                item["date"] > old["date"] and old["url"].endswith(".zip") == url.endswith(".zip")):
            best[item["label"]] = item
    return sorted(best.values(), key=lambda x: x["year"], reverse=True)[:MAX_AR]


def merge(parts, prev_events):
    """New events per feed; a feed that failed keeps its previous events (matched by type)."""
    prev = prev_events or []
    ann_types, ca_t, pit_t = ("results", "filings", "ratings"), "corporate_actions", "insider"
    keep = []
    if parts["ann"] is None:
        keep += [e for e in prev if e.get("type") in ann_types]
    if parts["ca"] is None:
        keep += [e for e in prev if e.get("type") == ca_t]
    if parts["pit"] is None:
        keep += [e for e in prev if e.get("type") == pit_t]
    events = keep + sum((parts[k] or [] for k in ("ann", "ca", "pit")), [])
    events.sort(key=lambda e: e["ts"], reverse=True)
    return events


def load_json(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def main(argv=None, fetch=None, today=None, clock=time.time) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols-from", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--previous")
    ap.add_argument("--max-minutes", type=float, default=45)
    ap.add_argument("--sleep", type=float, default=2.0)
    ap.add_argument("--log")
    ap.add_argument("--docs-out", help="also write documents.json (annual reports, presentations, call documents)")
    ap.add_argument("--docs-previous")
    args = ap.parse_args(argv)

    today = today or datetime.now(timezone.utc).date()
    snap = load_json(args.symbols_from)
    syms = snap.get("symbols") if isinstance(snap, dict) else None
    if not isinstance(syms, dict) or not syms:
        raise SystemExit(f"No symbols found in {args.symbols_from}")
    prev = load_json(args.previous) if args.previous else None
    prev_syms = prev.get("symbols") if isinstance(prev, dict) and isinstance(prev.get("symbols"), dict) else {}
    result = {s: e for s, e in prev_syms.items() if s in syms and isinstance(e, dict) and isinstance(e.get("events"), list)}

    dprev = load_json(args.docs_previous) if args.docs_previous else None
    dsyms = dprev.get("symbols") if isinstance(dprev, dict) and isinstance(dprev.get("symbols"), dict) else {}
    docs = {s: e for s, e in dsyms.items() if s in syms and isinstance(e, dict)}

    def need_ar(sym):
        try:
            return (today - date.fromisoformat(docs[sym]["ar_fetched"])).days >= AR_DAYS
        except Exception:
            return True

    if fetch is None:
        client = Nse(args.sleep)
        fetch = client.get
    def done_today(s):
        events_ok = result.get(s, {}).get("fetched") == today.isoformat()
        return events_ok and (not args.docs_out or docs.get(s, {}).get("fetched") == today.isoformat())

    # stocks with no documents yet first (when documents are wanted), then the stalest events
    todo = sorted(syms, key=lambda s: (bool(args.docs_out) and s in docs, s in result, result.get(s, {}).get("fetched", ""), s))
    todo = [s for s in todo if not done_today(s)]

    start, deadline = clock(), clock() + args.max_minutes * 60
    done = fails = streak = 0
    errors = []
    for sym in todo:
        if clock() > deadline:
            print("Time budget used up; the rest refresh next run.")
            break
        parts = {}
        q = urllib.parse.quote(sym, safe="-")
        want_ar = bool(args.docs_out) and need_ar(sym)
        parts["ar"] = SKIP
        for key in ("ann", "ca", "pit") + (("ar",) if want_ar else ()):
            try:
                parts[key] = records(fetch(FEEDS[key].format(s=q)))
                streak = 0
            except Exception as e:
                parts[key] = None
                streak += 1
                fails += 1
                if len(errors) < 12:
                    errors.append(f"{sym} {key}: {type(e).__name__}: {str(e)[:200]}")
            if streak >= STOP_AFTER_FAILURES:
                break
        if streak >= STOP_AFTER_FAILURES:
            print("Too many blocked answers in a row: stopping; keeping previous data for the rest.")
            break
        if parts["ann"] is None and parts["ca"] is None and parts["pit"] is None:
            print(f"{sym}: all feeds failed")
            continue
        built = build_events(parts["ann"], parts["ca"], parts["pit"], today)
        merged = merge(built, result.get(sym, {}).get("events"))
        full = all(parts[k] is not None for k in ("ann", "ca", "pit"))
        result[sym] = {"fetched": today.isoformat() if full else result.get(sym, {}).get("fetched", "1970-01-01"), "events": merged}
        pd = docs.get(sym, {})
        if parts["ann"] is not None:
            pres, calls = build_call_docs(parts["ann"])
        else:
            pres, calls = pd.get("presentations", []), pd.get("calls", [])
        ar_ok = parts["ar"] is not SKIP and parts["ar"] is not None
        docs[sym] = {"fetched": today.isoformat() if parts["ann"] is not None else pd.get("fetched", "1970-01-01"),
                     "ar_fetched": today.isoformat() if ar_ok else pd.get("ar_fetched", "1970-01-01"),
                     "annual": build_annual(parts["ar"]) if ar_ok else pd.get("annual", []),
                     "presentations": pres, "calls": calls}
        done += 1
        print(f"{sym}: {len(merged)} events" + ("" if full else " (partial)"))

    if args.log:
        with open(args.log, "w", encoding="utf-8") as f:
            f.write(f"run {today.isoformat()}: stocks updated {done}, failed requests {fails}, previous symbols {len(prev_syms)}, "
                    f"result symbols {len(result)}, {clock() - start:.0f}s\n" + "\n".join(errors) + ("\n" if errors else ""))
    if not result:
        print("No events at all; not writing a file.", file=sys.stderr)
        return 1
    with_events = sum(1 for e in result.values() if e["events"])
    payload = {"generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "count": with_events, "symbols": result}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    if args.docs_out and docs:
        with_docs = sum(1 for e in docs.values() if e["annual"] or e["presentations"] or e["calls"])
        with open(args.docs_out, "w", encoding="utf-8") as f:
            json.dump({"generated_utc": payload["generated_utc"], "count": with_docs, "symbols": docs}, f,
                      separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    print(f"Wrote {len(result)} symbols ({with_events} with events); {done} updated this run")
    return 0


if __name__ == "__main__":
    sys.exit(main())
