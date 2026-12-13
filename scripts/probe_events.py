"""One-off probe 4: company profile + credit rating sources (NSE feeds, Yahoo profile). No keys."""
import json, time, urllib.request, urllib.error, http.cookiejar

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
H = {"User-Agent": UA, "Accept": "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9", "Referer": "https://www.nseindia.com/"}
out = []

def session():
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    try: op.open(urllib.request.Request("https://www.nseindia.com/", headers={**H, "Accept": "text/html"}), timeout=15).read(500)
    except Exception: pass
    return op

def get(url, tries=3):
    last = None
    for i in range(tries):
        op = session(); time.sleep(2 + i * 2)
        try:
            with op.open(urllib.request.Request(url, headers=H), timeout=25) as r:
                body = r.read(3_000_000).decode("utf-8", "replace")
                return json.loads(body)
        except urllib.error.HTTPError as e:
            last = f"HTTP {e.code}"
            if e.code == 404: break
        except Exception as e:
            last = f"{type(e).__name__}: {str(e)[:60]}"
    raise RuntimeError(last)

def shape(j, depth=0):
    if isinstance(j, dict):
        return {k: (shape(v, depth + 1) if depth < 1 else type(v).__name__ + (f"[{len(v)}]" if isinstance(v, (list, dict)) else "")) for k, v in list(j.items())[:30]}
    if isinstance(j, list):
        return f"list[{len(j)}] of " + (json.dumps(shape(j[0], depth + 1))[:200] if j else "empty")
    return type(j).__name__

S = "COFORGE"
cands = [
  f"/api/corporate-credit-rating?index=equities&symbol={S}",
  f"/api/top-corp-info?symbol={S}&market=equities",
  f"/api/quote-equity?symbol={S}",
  f"/api/corp-info?symbol={S}&corpType=boardofdirectors&market=equities",
  f"/api/corp-info?symbol={S}&corpType=directors&market=equities",
  f"/api/corp-info?symbol={S}&corpType=profile&market=equities",
  f"/api/corporate-governance?index=equities&symbol={S}",
  f"/api/corporates-directors?index=equities&symbol={S}",
]
for path in cands:
    try:
        j = get("https://www.nseindia.com" + path)
        out.append(f"== {path}: OK\n   shape: {json.dumps(shape(j))[:900]}\n   sample: {json.dumps(j)[:700]}")
    except Exception as e:
        out.append(f"== {path}: FAILED {e}")

try:
    import yfinance as yf
    info = yf.Ticker(S + ".NS").info
    keys = ["longBusinessSummary", "companyOfficers", "address1", "city", "state", "country", "website", "fullTimeEmployees", "industry", "sector", "longName"]
    out.append("== yahoo info: " + str(len(info)) + " keys; present: " + str([k for k in keys if info.get(k)]))
    out.append("   summary: " + str(info.get("longBusinessSummary"))[:500])
    out.append("   officers: " + json.dumps(info.get("companyOfficers", [])[:4])[:900])
    out.append("   misc: " + json.dumps({k: info.get(k) for k in ("website", "city", "fullTimeEmployees", "address1")}))
except Exception as e:
    out.append(f"== yahoo info FAILED {type(e).__name__}: {str(e)[:150]}")

open("events_probe.txt", "w", encoding="utf-8").write("\n".join(out) + "\n")
print("\n".join(out))
