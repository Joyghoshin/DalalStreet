"""One-off probe: can the GitHub runner read exchange announcement / corporate-action feeds? No keys involved."""
import json, sys, urllib.request, urllib.error, http.cookiejar
from datetime import date, timedelta

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
out = []

def show(name, fn):
    try:
        status, body = fn()
        head = body[:350].replace("\n", " ")
        n = ""
        try:
            j = json.loads(body)
            if isinstance(j, dict):
                n = " keys=" + ",".join(list(j)[:8])
                for k in ("Table", "data", "rows"):
                    if isinstance(j.get(k), list):
                        n += f" {k}[{len(j[k])}]"
            elif isinstance(j, list):
                n = f" list[{len(j)}]"
        except Exception:
            pass
        out.append(f"{name}: HTTP {status}{n}\n    {head}")
    except urllib.error.HTTPError as e:
        out.append(f"{name}: HTTP {e.code} {e.reason}")
    except Exception as e:
        out.append(f"{name}: ERROR {type(e).__name__}: {str(e)[:200]}")

def get(url, headers, opener=None, timeout=25):
    req = urllib.request.Request(url, headers=headers)
    with (opener.open(req, timeout=timeout) if opener else urllib.request.urlopen(req, timeout=timeout)) as r:
        return r.status, r.read(400000).decode("utf-8", "replace")

today = date.today(); frm = today - timedelta(days=30)
bse_h = {"User-Agent": UA, "Referer": "https://www.bseindia.com/", "Origin": "https://www.bseindia.com", "Accept": "application/json"}
show("BSE announcements (COFORGE 532541)", lambda: get(
    "https://api.bseindia.com/BseIndiaAPI/api/AnnSubCategoryGetData/w?pageno=1&strCat=-1"
    f"&strPrevDate={frm:%Y%m%d}&strScrip=532541&strSearch=P&strToDate={today:%Y%m%d}&strType=C&subcategory=-1", bse_h))
show("BSE corporate actions (COFORGE)", lambda: get(
    "https://api.bseindia.com/BseIndiaAPI/api/CorporateAction/w?scripcode=532541", bse_h))

jar = http.cookiejar.CookieJar()
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
nse_h = {"User-Agent": UA, "Accept": "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9", "Referer": "https://www.nseindia.com/"}
show("NSE home (cookies)", lambda: get("https://www.nseindia.com/", {**nse_h, "Accept": "text/html"}, op))
show("NSE announcements (COFORGE)", lambda: get("https://www.nseindia.com/api/corporate-announcements?index=equities&symbol=COFORGE", nse_h, op))
show("NSE corporate actions (COFORGE)", lambda: get("https://www.nseindia.com/api/corporates-corporateActions?index=equities&symbol=COFORGE", nse_h, op))
show("NSE bulk/block deals", lambda: get("https://www.nseindia.com/api/historical/bulk-deals?symbol=COFORGE", nse_h, op))
show("NSE insider (PIT)", lambda: get("https://www.nseindia.com/api/corporates-pit?index=equities&symbol=COFORGE", nse_h, op))
open("events_probe.txt", "w", encoding="utf-8").write("\n\n".join(out) + "\n")
print("\n\n".join(out))
