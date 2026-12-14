"""
scripts/update_bse_snapshot.py
Saves the latest close of BSE indices to bse_indices.json (end-of-day values).

Yahoo Finance carries only some BSE indices, and its tickers are not documented, so every index has a
list of candidate tickers. The first one that returns at least two daily closes is used. The log lists
what was tried so missing indices can be fixed by adding a ticker below. No keys are used.

Usage: python scripts/update_bse_snapshot.py --out /tmp/bse_indices.json --log /tmp/bse_indices.log
"""
import argparse
import json
import sys
from datetime import datetime, timezone

# Display name -> candidate Yahoo tickers, in the order tried.
INDICES = [
    ("BSE SENSEX 50", ["SENSEX50.BO", "^BSESN50"]),
    ("BSE SENSEX Next 50", ["BSESNXT50.BO", "SNXT50.BO"]),
    ("BSE SENSEX Next 30", []),
    ("BSE SENSEX Sixty", []),
    ("BSE India 150", []),
    ("BSE 100", ["BSE-100.BO", "^BSE100"]),
    ("BSE 200", ["BSE-200.BO", "^BSE200"]),
    ("BSE 500", ["BSE-500.BO", "^BSE500"]),
    ("BSE 1000", []),
    ("BSE Total Market", []),
    ("BSE AllCap", ["BSE-ALLCAP.BO"]),
    ("BSE LargeCap", ["BSE-LCAP.BO", "BSE-LARGECAP.BO"]),
    ("BSE MidCap", ["BSE-MIDCAP.BO", "^BSEMD"]),
    ("BSE SmallCap", ["BSE-SMLCAP.BO", "^BSESMLCAP"]),
    ("BSE 150 MidCap", []),
    ("BSE 250 SmallCap", []),
    ("BSE 250 LargeMidCap", []),
    ("BSE 400 MidSmallCap", []),
    ("BSE 250 MicroCap", []),
    ("BSE BANKEX", ["BSE-BANK.BO", "BANKEX.BO"]),
    ("BSE Information Technology", ["BSE-IT.BO"]),
    ("BSE TECK", ["BSE-TECK.BO"]),
    ("BSE Healthcare", ["BSE-HC.BO"]),
    ("BSE Auto", ["BSE-AUTO.BO"]),
    ("BSE Fast Moving Consumer Goods", ["BSE-FMCG.BO"]),
    ("BSE Consumer Durables", ["BSE-CD.BO"]),
    ("BSE Consumer Discretionary", ["BSE-CDIS.BO"]),
    ("BSE Capital Goods", ["BSE-CG.BO"]),
    ("BSE Industrials", ["BSE-IND.BO", "BSE-INDUS.BO"]),
    ("BSE Metal", ["BSE-METAL.BO"]),
    ("BSE Oil & Gas", ["BSE-OIL&GAS.BO", "BSE-OILGAS.BO"]),
    ("BSE Energy", ["BSE-ENERGY.BO"]),
    ("BSE Power", ["BSE-POWER.BO"]),
    ("BSE Utilities", ["BSE-UTIL.BO"]),
    ("BSE Realty", ["BSE-REALTY.BO"]),
    ("BSE Financial Services", ["BSE-FINSER.BO", "BSE-FIN.BO"]),
    ("BSE Insurance", []),
    ("BSE Housing Finance", []),
    ("BSE Hospitals", []),
    ("BSE Telecommunication", ["BSE-TELCOM.BO", "BSE-TELE.BO"]),
    ("BSE Commodities", ["BSE-COMMOD.BO"]),
    ("BSE Services", ["BSE-SERVICES.BO"]),
]


def closes(ticker):
    import yfinance as yf
    hist = yf.Ticker(ticker).history(period="10d", interval="1d")
    vals = [float(v) for v in hist["Close"].dropna().tolist()] if hist is not None and len(hist) else []
    return vals


def _norm(name):
    t = str(name or "").lower().replace("s&p", " ").replace("&", " and ")
    t = "".join(c if c.isalnum() else " " for c in t)
    return " ".join(w for w in t.split() if w not in ("bse", "index", "the", "tmc"))


def _num(v):
    try:
        f = float(str(v).replace(",", ""))
        return f if f == f else None
    except (TypeError, ValueError):
        return None


def _field(rec, want, avoid=()):
    """First value whose key contains every word in `want` and none in `avoid` (case-insensitive)."""
    for k, v in rec.items():
        kl = str(k).lower()
        if all(w in kl for w in want) and not any(a in kl for a in avoid):
            n = _num(v)
            if n is not None:
                return n
    return None


def from_bse(log):
    """All BSE indices for the latest session via the unofficial `bse` package (BSE's own endpoint)."""
    try:
        import tempfile
        from datetime import date, timedelta
        from bse import BSE
    except Exception as e:
        log.append(f"BSE source unavailable: {type(e).__name__}: {str(e)[:80]}")
        return {}
    def flatten(res):
        out = []
        if isinstance(res, dict):
            for v in res.values():
                if isinstance(v, list):
                    out += [r for r in v if isinstance(r, dict)]
        elif isinstance(res, list):
            out = [r for r in res if isinstance(r, dict)]
        return out

    recs, d = [], None
    try:
        with BSE(download_folder=tempfile.mkdtemp()) as b:
            for back in range(0, 10):
                day = date.today() - timedelta(days=back)
                if day.weekday() >= 5:
                    continue
                try:
                    got = flatten(b.fetchAllIndicesDataByDate(day))
                except Exception as e:
                    log.append(f"BSE source {day}: {type(e).__name__}: {str(e)[:80]}")
                    continue
                if got:
                    recs, d = got, day
                    break
                log.append(f"BSE source {day}: no records yet")
    except Exception as e:
        log.append(f"BSE source failed: {type(e).__name__}: {str(e)[:80]}")
        return {}
    if not recs:
        log.append("BSE source returned nothing")
        return {}
    log.append(f"BSE source {d}: {len(recs)} records")
    if recs:
        log.append("BSE sample record: " + json.dumps(recs[0], default=str)[:400])
    out, seen = {}, []
    for r in recs:
        name = next((str(v) for k, v in r.items() if "name" in str(k).lower() and isinstance(v, str)), None)
        last = _field(r, ("close",), ("prev",)) or _field(r, ("ltp",)) or _field(r, ("current",)) or _field(r, ("value",))
        prev = _field(r, ("prev", "close")) or _field(r, ("previous",))
        if name:
            seen.append(name)
        if name and last and last > 0:
            out[_norm(name)] = (last, prev)
    log.append("BSE index names seen: " + "; ".join(seen)[:1500])
    return out


def build(indices=INDICES, fetch=closes, bse=None):
    bse = bse or {}
    data, log = [], []
    for name, cands in indices:
        hit = bse.get(_norm(name))
        if hit:
            last, prev = hit
            chg = round(last - prev, 2) if prev else 0.0
            data.append({"name": name, "ticker": "bseindia", "last": round(last, 2), "change": chg,
                         "changePct": round(chg / prev * 100, 2) if prev else 0.0})
            log.append(f"{name}: BSE OK {last:.2f}")
            continue
        if not cands:
            log.append(f"{name}: no candidate ticker")
            continue
        for t in cands:
            try:
                v = fetch(t)
            except Exception as e:
                log.append(f"{name}: {t} failed ({type(e).__name__}: {str(e)[:60]})")
                continue
            if len(v) >= 2 and v[-1] > 0 and v[-2] > 0:
                chg = round(v[-1] - v[-2], 2)
                data.append({"name": name, "ticker": t, "last": round(v[-1], 2), "change": chg,
                             "changePct": round(chg / v[-2] * 100, 2)})
                log.append(f"{name}: {t} OK {v[-1]:.2f}")
                break
            log.append(f"{name}: {t} no data")
    return data, log


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--log")
    a = ap.parse_args()
    log = []
    data, log2 = build(bse=from_bse(log))
    log += log2
    log.append(f"resolved {len(data)} of {len(INDICES)} indices")
    print("\n".join(log))
    if a.log:
        with open(a.log, "w", encoding="utf-8") as f:
            f.write("\n".join(log) + "\n")
    if not data:
        sys.exit("no BSE index resolved; leaving the previous file in place")
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump({"asOf": datetime.now(timezone.utc).isoformat(timespec="seconds"), "data": data}, f)


if __name__ == "__main__":
    main()
