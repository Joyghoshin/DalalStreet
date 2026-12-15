"""Probe: which NSE sector indices have usable daily history?

Tries two sources per index and prints one table:
  Yahoo  - yfinance, several candidate tickers per index
  NSE    - niftyindices.com historical endpoint (official index provider)
Usable = at least 200 daily closes in the last ~13 months, last close within 7 days.
Public market data only. No keys involved.
"""
import json, sys, time, datetime as dt
import requests

NAMES = [
    "NIFTY 50", "NIFTY AUTO", "NIFTY BANK", "NIFTY CHEMICALS", "NIFTY FINANCIAL SERVICES",
    "NIFTY FMCG", "NIFTY HEALTHCARE INDEX", "NIFTY IT", "NIFTY MEDIA", "NIFTY METAL",
    "NIFTY PHARMA", "NIFTY PRIVATE BANK", "NIFTY PSU BANK", "NIFTY REALTY",
    "NIFTY CONSUMER DURABLES", "NIFTY OIL & GAS", "NIFTY COMMODITIES", "NIFTY CONSUMPTION",
    "NIFTY ENERGY", "NIFTY INFRASTRUCTURE", "NIFTY MNC", "NIFTY PSE", "NIFTY SERVICES SECTOR",
    "NIFTY INDIA DEFENCE", "NIFTY INDIA DIGITAL", "NIFTY INDIA MANUFACTURING",
    "NIFTY CAPITAL MARKETS", "NIFTY MOBILITY", "NIFTY TRANSPORTATION & LOGISTICS",
    "NIFTY HOUSING", "NIFTY INDIA CONSUMPTION", "NIFTY TELECOMMUNICATION",
    "NIFTY INDIA TOURISM", "NIFTY CORE HOUSING", "NIFTY REITS & INVITS",
]

YAHOO = {
    "NIFTY 50": ["^NSEI"],
    "NIFTY AUTO": ["^CNXAUTO"],
    "NIFTY BANK": ["^NSEBANK"],
    "NIFTY CHEMICALS": ["NIFTY_CHEMICALS.NS"],
    "NIFTY FINANCIAL SERVICES": ["NIFTY_FIN_SERVICE.NS", "^CNXFIN"],
    "NIFTY FMCG": ["^CNXFMCG"],
    "NIFTY HEALTHCARE INDEX": ["NIFTY_HEALTHCARE.NS"],
    "NIFTY IT": ["^CNXIT"],
    "NIFTY MEDIA": ["^CNXMEDIA"],
    "NIFTY METAL": ["^CNXMETAL"],
    "NIFTY PHARMA": ["^CNXPHARMA"],
    "NIFTY PRIVATE BANK": ["NIFTY_PVT_BANK.NS"],
    "NIFTY PSU BANK": ["^CNXPSUBANK"],
    "NIFTY REALTY": ["^CNXREALTY"],
    "NIFTY CONSUMER DURABLES": ["NIFTY_CONSR_DURBL.NS"],
    "NIFTY OIL & GAS": ["NIFTY_OIL_AND_GAS.NS"],
    "NIFTY COMMODITIES": ["^CNXCMDT"],
    "NIFTY CONSUMPTION": ["^CNXCONSUM"],
    "NIFTY ENERGY": ["^CNXENERGY"],
    "NIFTY INFRASTRUCTURE": ["^CNXINFRA"],
    "NIFTY MNC": ["^CNXMNC"],
    "NIFTY PSE": ["^CNXPSE"],
    "NIFTY SERVICES SECTOR": ["^CNXSERVICE"],
    "NIFTY INDIA DEFENCE": ["NIFTY_IND_DEFENCE.NS"],
    "NIFTY INDIA DIGITAL": ["NIFTY_IND_DIGITAL.NS"],
    "NIFTY INDIA MANUFACTURING": ["NIFTY_INDIA_MFG.NS"],
    "NIFTY CAPITAL MARKETS": ["NIFTY_CAPITAL_MKT.NS"],
    "NIFTY MOBILITY": ["NIFTY_MOBILITY.NS"],
    "NIFTY TRANSPORTATION & LOGISTICS": ["NIFTY_TRANS_LOGIS.NS"],
    "NIFTY HOUSING": ["NIFTY_HOUSING.NS"],
    "NIFTY INDIA CONSUMPTION": ["NIFTY_IND_CONSUMPTION.NS"],
    "NIFTY TELECOMMUNICATION": ["NIFTY_TELECOM.NS"],
    "NIFTY INDIA TOURISM": ["NIFTY_IND_TOURISM.NS"],
    "NIFTY CORE HOUSING": ["NIFTY_CORE_HOUSING.NS"],
    "NIFTY REITS & INVITS": ["NIFTY_REITS_INVITS.NS"],
}

def judge(dates):
    if not dates:
        return False, 0, "-", "-"
    n = len(dates)
    last = max(dates)
    age = (dt.date.today() - last).days
    return (n >= 200 and age <= 7), n, str(min(dates)), str(last)

def yahoo(name):
    import yfinance as yf
    best = (False, 0, "-", "-", "")
    for t in YAHOO.get(name, []):
        try:
            h = yf.Ticker(t).history(period="13mo", interval="1d", auto_adjust=False)
            dates = [d.date() for d in h.index[h["Close"].notna()]]
        except Exception as e:
            dates = []
        ok, n, a, b = judge(dates)
        if n >= best[1]:
            best = (ok, n, a, b, t)
        if ok:
            break
    return best

def nse(name, sess):
    end = dt.date.today()
    start = end - dt.timedelta(days=395)
    f = lambda d: d.strftime("%d-%b-%Y")
    cinfo = "{'name':'%s','startDate':'%s','endDate':'%s','indexName':'%s'}" % (name, f(start), f(end), name)
    try:
        r = sess.post("https://www.niftyindices.com/Backpage.aspx/getHistoricaldatatabletoString",
                      data=json.dumps({"cinfo": cinfo}), timeout=40,
                      headers={"Content-Type": "application/json; charset=UTF-8",
                               "Referer": "https://www.niftyindices.com/reports/historical-data",
                               "Origin": "https://www.niftyindices.com",
                               "X-Requested-With": "XMLHttpRequest"})
        rows = json.loads(r.json()["d"])
        dates = [dt.datetime.strptime(x["HistoricalDate"], "%d %b %Y").date() for x in rows]
    except Exception as e:
        return (False, 0, "-", "-", "err:" + type(e).__name__)
    ok, n, a, b = judge(dates)
    return (ok, n, a, b, "")

def main():
    sess = requests.Session()
    sess.headers["User-Agent"] = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36"
    try:
        sess.get("https://www.niftyindices.com/reports/historical-data", timeout=30)
    except Exception:
        pass
    print(f"Probe run {dt.datetime.utcnow():%Y-%m-%d %H:%M} UTC\n")
    print(f"{'Index':34} {'YAHOO':22} {'NSE (niftyindices)':30}")
    ok_y = ok_n = ok_any = 0
    for nm in NAMES:
        y = yahoo(nm); time.sleep(0.4)
        n = nse(nm, sess); time.sleep(0.6)
        ok_y += y[0]; ok_n += n[0]; ok_any += (y[0] or n[0])
        ys = f"{'OK' if y[0] else 'no'} {y[1]:>3}d {y[4] or ''}"
        ns = f"{'OK' if n[0] else 'no'} {n[1]:>3}d {n[3]} {n[4]}"
        print(f"{nm:34} {ys:22} {ns:30}")
    print(f"\nUsable: Yahoo {ok_y}, NSE {ok_n}, either {ok_any} of {len(NAMES)}")
    # stocks
    import yfinance as yf
    print("\nStock sample (Yahoo .NS):")
    for s in ["INFY", "TCS", "HDFCBANK", "RELIANCE", "COFORGE", "OFSS", "PERSISTENT", "TECHM"]:
        try:
            h = yf.Ticker(s + ".NS").history(period="13mo", interval="1d")
            print(f"  {s:12} {len(h)} days, last {h.index[-1].date() if len(h) else '-'}")
        except Exception as e:
            print(f"  {s:12} error {type(e).__name__}")

main()
