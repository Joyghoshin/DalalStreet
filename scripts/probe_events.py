"""One-off probe 2: full sample records from the NSE feeds + a burst test. No keys involved."""
import json, time, urllib.request, urllib.error, http.cookiejar

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
H = {"User-Agent": UA, "Accept": "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9", "Referer": "https://www.nseindia.com/"}
out = []
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

def get(url, timeout=25):
    with op.open(urllib.request.Request(url, headers=H), timeout=timeout) as r:
        return r.status, r.read(2_000_000).decode("utf-8", "replace")

def records(body):
    j = json.loads(body)
    return j.get("data") if isinstance(j, dict) and isinstance(j.get("data"), list) else (j if isinstance(j, list) else [])

try: get("https://www.nseindia.com/", 15)
except Exception as e: out.append(f"home: {type(e).__name__} {str(e)[:80]}")

feeds = {
  "announcements": "https://www.nseindia.com/api/corporate-announcements?index=equities&symbol={s}",
  "corporate_actions": "https://www.nseindia.com/api/corporates-corporateActions?index=equities&symbol={s}",
  "insider_pit": "https://www.nseindia.com/api/corporates-pit?index=equities&symbol={s}",
  "board_meetings": "https://www.nseindia.com/api/corporate-board-meetings?index=equities&symbol={s}",
  "bulk_deals": "https://www.nseindia.com/api/historical/bulk-deals?symbol={s}&from=01-11-2026&to=13-12-2026",
  "block_deals": "https://www.nseindia.com/api/historical/block-deals?symbol={s}&from=01-11-2026&to=13-12-2026",
  "large_deals_snapshot": "https://www.nseindia.com/api/snapshot-capital-market-largedeals",
}
for name, url in feeds.items():
    try:
        st, body = get(url.format(s="COFORGE"))
        try:
            recs = records(body)
            if name == "large_deals_snapshot":
                j = json.loads(body); recs = [{k: (v[:1] if isinstance(v, list) else v)} for k, v in j.items()][:4]
            out.append(f"== {name}: HTTP {st}, {len(recs)} records; first 2 in full:\n" + json.dumps(recs[:2], indent=1)[:2600])
        except Exception:
            out.append(f"== {name}: HTTP {st}, not JSON: {body[:160]!r}")
    except Exception as e:
        out.append(f"== {name}: {type(e).__name__} {str(e)[:150]}")
    time.sleep(1)

syms = "RELIANCE TCS INFY HDFCBANK ICICIBANK SBIN ITC LT AXISBANK MARUTI TITAN WIPRO ONGC NTPC ADANIENT".split()
codes, t0 = [], time.time()
for s in syms:
    try:
        st, body = get(feeds["announcements"].format(s=s)); codes.append(f"{s}:{st}:{len(records(body))}")
    except urllib.error.HTTPError as e: codes.append(f"{s}:HTTP{e.code}")
    except Exception as e: codes.append(f"{s}:{type(e).__name__}")
    time.sleep(0.7)
out.append(f"== burst of {len(syms)} announcement calls in {time.time()-t0:.0f}s: " + " ".join(codes))
open("events_probe.txt", "w", encoding="utf-8").write("\n\n".join(out) + "\n")
print("\n\n".join(out))
