"""Probe 7 (name matching + XBRL): one company's rating history from NSE's feed, and whether the XBRL file has the instrument table.
Public exchange data only. No keys. Prints a plain report."""
import http.cookiejar, json, re, time, urllib.request, collections

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
H = {"User-Agent": UA, "Accept": "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9", "Referer": "https://www.nseindia.com/"}
op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

def fetch(url, accept=None):
    h = dict(H)
    if accept: h["Accept"] = accept
    try:
        r = op.open(urllib.request.Request(url, headers=h), timeout=45)
        return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception as e:
        return 0, f"{type(e).__name__}: {str(e)[:80]}"

fetch("https://www.nseindia.com/", "text/html"); time.sleep(2)
code, body = fetch("https://www.nseindia.com/api/corporate-credit-rating?index=equities&from_date=01-01-2025&to_date=15-12-2026")
print("feed:", code, len(body))
rows = json.loads(body) if code == 200 else []
print("records:", len(rows), "| with Symbol:", sum(1 for r in rows if r.get("Symbol")), "| distinct symbols:", len({r.get("Symbol") for r in rows if r.get("Symbol")}))
bysym = collections.defaultdict(list)
for r in rows:
    if r.get("Symbol"): bysym[r["Symbol"]].append(r)
print("XbrlFileName present:", sum(1 for r in rows if r.get("XbrlFileName")), "| sample names:", [r.get("XbrlFileName") for r in rows[:3]])

def parse_d(s):
    try:
        d, m, y = (s or "").split("-"); return (int(y), int(m), int(d))
    except Exception:
        return (0, 0, 0)

names = collections.Counter(r.get("CompanyName") for r in rows)
print("distinct company names:", len(names), "| records with no Symbol:", sum(1 for r in rows if not r.get("Symbol")))
print("symbols present:", sorted(bysym))
TOKENS = {"COFORGE": "coforge", "INFY": "infosys", "TCS": "tata consultancy", "RELIANCE": "reliance industries",
          "HDFCBANK": "hdfc bank", "BAJFINANCE": "bajaj finance", "SWIGGY": "swiggy", "ITC": "itc limited", "LT": "larsen"}
for sym, tok in TOKENS.items():
    rs = sorted([r for r in rows if tok in str(r.get("CompanyName", "")).lower()], key=lambda r: parse_d(r.get("DateofCR")), reverse=True)
    bysym[sym + "#name"] = rs
    print(f"\n-- {sym} (name contains '{tok}'): {len(rs)} records; names {sorted({r.get('CompanyName') for r in rs})[:4]}; agencies {sorted({r.get('NameOfCRAgency') for r in rs})}; dates {[r.get('DateofCR') for r in rs[:6]]}")
    for r in rs[:2]:
        print("   ", json.dumps({k: v for k, v in r.items() if v not in (None, "", "-")})[:1100])
print("\nsample of company names:", [n for n, _ in names.most_common(15)])

tried = 0
picks = []
for sym in TOKENS:
    rs = [r for r in bysym.get(sym + "#name", []) if r.get("XbrlFileName")]
    if rs: picks.append((sym, rs[0]))
if not picks and rows:
    picks.append(("first record in feed", rows[0]))
for sym, rec in picks[:3]:
    name = rec["XbrlFileName"]
    cands = [name] if name.startswith("http") else ["https://nsearchives.nseindia.in/corporate/xbrl/" + name]
    print(f"\n== XBRL for {sym}: {name}")
    for u in cands:
        c, t = fetch(u, "*/*")
        print("  ", c, len(t), u)
        if c == 200 and t:
            kw = {k: len(re.findall(k, t, re.I)) for k in ("Amount", "Instrument", "Facility", "Rated", "Crore", "Lakh", "Rating")}
            print("   keyword counts:", kw)
            print("   first 2500 chars:", re.sub(r"\s+", " ", t)[:2500])
