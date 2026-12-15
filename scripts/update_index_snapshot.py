"""
scripts/update_index_snapshot.py
Saves NSE's allIndices feed and the current Nifty 50 members to indices.json.
The live app uses this file when NSE blocks its own server. No keys are used.

Usage: python scripts/update_index_snapshot.py --out /tmp/indices.json
"""
import argparse
import http.cookiejar
import json
import sys
import time
import urllib.request
from datetime import datetime, timezone

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
HEADERS = {"User-Agent": UA, "Accept": "application/json, text/plain, */*",
           "Accept-Language": "en-US,en;q=0.9", "Referer": "https://www.nseindia.com/"}


def get(url, tries=4):
    last = "?"
    for i in range(tries):
        op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        try:
            op.open(urllib.request.Request("https://www.nseindia.com/", headers={**HEADERS, "Accept": "text/html"}), timeout=15).read(500)
        except Exception:
            pass
        time.sleep(2 + 2 * i)
        try:
            with op.open(urllib.request.Request(url, headers=HEADERS), timeout=25) as r:
                return json.loads(r.read(4_000_000).decode("utf-8", "replace"))
        except Exception as e:
            last = f"{type(e).__name__}: {str(e)[:80]}"
    raise RuntimeError(last)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    rows = get("https://www.nseindia.com/api/allIndices").get("data")
    if not isinstance(rows, list) or not rows:
        sys.exit("allIndices returned no rows")
    keep = ("index", "indexSymbol", "last", "variation", "percentChange", "previousClose", "oneWeekAgo", "oneMonthAgo", "oneYearAgo", "perChange30d", "perChange365d", "advances", "declines")
    data = [{k: r.get(k) for k in keep} for r in rows if isinstance(r, dict) and r.get("index")]

    nifty50 = []
    try:
        members = get("https://www.nseindia.com/api/equity-stockIndices?index=NIFTY%2050").get("data", [])
        nifty50 = [m["symbol"] for m in members
                   if isinstance(m, dict) and m.get("symbol") and m.get("priority") in (0, "0", None)
                   and not str(m.get("symbol")).upper().startswith("NIFTY")]
        if not 45 <= len(nifty50) <= 55:
            print(f"Nifty 50 member list looked wrong ({len(nifty50)}), leaving it out")
            nifty50 = []
    except Exception as e:
        print(f"Nifty 50 members unavailable: {e}")

    out = {"asOf": datetime.now(timezone.utc).isoformat(timespec="seconds"), "data": data, "nifty50": nifty50}
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(out, f)
    print(f"{len(data)} indices, {len(nifty50)} Nifty 50 members")


if __name__ == "__main__":
    main()
