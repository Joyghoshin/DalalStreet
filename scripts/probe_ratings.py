"""Probe 5: what does NSE's credit-rating feed hold, and can we pick out one company's ratings?
Public exchange data only. No keys. Prints a plain report."""
import http.cookiejar, json, time, urllib.request, collections

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
H = {"User-Agent": UA, "Accept": "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9", "Referer": "https://www.nseindia.com/"}

def get(url):
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    try:
        op.open(urllib.request.Request("https://www.nseindia.com/", headers={**H, "Accept": "text/html"}), timeout=20).read(500)
    except Exception as e:
        print("  warm-up failed:", type(e).__name__)
    time.sleep(2)
    try:
        r = op.open(urllib.request.Request(url, headers=H), timeout=40)
        return json.loads(r.read().decode("utf-8", "replace"))
    except Exception as e:
        return f"ERR {type(e).__name__}: {str(e)[:100]}"

BASE = "https://www.nseindia.com/api/corporate-credit-rating?index=equities"
variants = {
    "plain": BASE,
    "symbol=COFORGE": BASE + "&symbol=COFORGE",
    "symbol=INFY": BASE + "&symbol=INFY",
    "dates 2026": BASE + "&from_date=01-01-2026&to_date=15-12-2026",
    "dates 2024-26": BASE + "&from_date=01-01-2024&to_date=15-12-2026",
}
data = {}
for name, url in variants.items():
    d = get(url)
    data[name] = d
    print(f"== {name}: " + (f"{len(d)} records" if isinstance(d, list) else str(d)[:160]))

main = next((d for d in data.values() if isinstance(d, list) and d), [])
if main:
    print("\nFIELDS:", sorted(main[0].keys()))
    print("distinct companies:", len({r.get('CompanyName') for r in main}))
    dates = [r.get("DateofCR") for r in main if r.get("DateofCR")]
    print("DateofCR sample (first/last):", dates[:2], dates[-2:])
    for k in ("Subject", "RatingAction", "NameOfCRAgency", "Outlook"):
        print(k, dict(collections.Counter(r.get(k) for r in main).most_common(8)))
    print("records with a Symbol:", sum(1 for r in main if r.get("Symbol")))
    for token in ("coforge", "infosys", "reliance industries", "hdfc bank", "bajaj finance", "tata consultancy", "swiggy"):
        m = [r for r in main if token in str(r.get("CompanyName", "")).lower()]
        print(f"\n-- {token}: {len(m)} records")
        for r in m[:2]:
            print("   ", json.dumps({k: v for k, v in r.items() if v not in (None, "", "-")})[:900])
