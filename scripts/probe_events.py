"""One-off probe 3: annual reports feed + what document-type announcements exist (presentations, transcripts, audio). No keys."""
import json, re, time, collections, urllib.request, urllib.error, http.cookiejar

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
H = {"User-Agent": UA, "Accept": "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9", "Referer": "https://www.nseindia.com/"}
out = []

def session():
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    try: op.open(urllib.request.Request("https://www.nseindia.com/", headers={**H, "Accept": "text/html"}), timeout=15).read(500)
    except Exception: pass
    return op

def get(url, tries=4):
    last = None
    for i in range(tries):
        op = session(); time.sleep(2 + i * 2)
        try:
            with op.open(urllib.request.Request(url, headers=H), timeout=25) as r:
                return json.loads(r.read(8_000_000).decode("utf-8", "replace"))
        except Exception as e:
            last = f"{type(e).__name__}: {str(e)[:80]}"
    raise RuntimeError(last)

def recs(j):
    if isinstance(j, dict): j = j.get("data")
    return [r for r in j if isinstance(r, dict)] if isinstance(j, list) else []

for sym in ("COFORGE", "ABB"):
    try:
        j = get(f"https://www.nseindia.com/api/annual-reports?index=equities&symbol={sym}")
        r = recs(j)
        out.append(f"== {sym} annual-reports: {len(r)} records; first 3:\n" + json.dumps(r[:3], indent=1)[:1800])
    except Exception as e:
        out.append(f"== {sym} annual-reports: FAILED {e}")

for sym in ("COFORGE", "ABB"):
    try:
        a = recs(get(f"https://www.nseindia.com/api/corporate-announcements?index=equities&symbol={sym}"))
    except Exception as e:
        out.append(f"== {sym} announcements FAILED {e}"); continue
    dates = sorted(x.get("sort_date", "")[:10] for x in a if x.get("sort_date"))
    out.append(f"== {sym} announcements: {len(a)} records, {dates[0] if dates else '?'} .. {dates[-1] if dates else '?'}")
    ext = collections.Counter((x.get("attchmntFile") or "none").rsplit(".", 1)[-1].lower()[:5] for x in a)
    out.append("   attachment types: " + str(dict(ext)))
    cats = collections.Counter(x.get("desc") for x in a)
    out.append("   top desc: " + str(cats.most_common(14)))
    def pick(label, pred, n=4):
        m = [x for x in a if pred(((x.get("desc") or "") + " | " + (x.get("attchmntText") or "")).lower())]
        out.append(f"   {label}: {len(m)} matches")
        for x in m[:n]:
            out.append(f"     {x.get('sort_date','')[:10]} | {x.get('desc')} | {(x.get('attchmntText') or '')[:130]} | {(x.get('attchmntFile') or '')[-60:]}")
    pick("presentation", lambda t: "presentation" in t)
    pick("transcript", lambda t: "transcript" in t)
    pick("audio/recording", lambda t: "audio" in t or "recording" in t)
    pick("earnings-call words", lambda t: "earnings call" in t or "con. call" in t or "conference call" in t, 3)
    urls = [x for x in a if re.search(r"https?://", (x.get("attchmntText") or ""))]
    out.append(f"   announcements whose text contains a link: {len(urls)}")
    for x in urls[:3]: out.append("     " + (x.get("attchmntText") or "")[:200])
open("events_probe.txt", "w", encoding="utf-8").write("\n".join(out) + "\n")
print("\n".join(out))
