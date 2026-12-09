"""
app/services/technicals.py
Technical indicators from daily price bars. Pure functions: bars in, plain numbers out.
No network, no state, so every formula can be tested on its own.

Conventions (the usual textbook ones):
  RSI, ATR, ADX use Wilder's smoothing (alpha = 1/n).
  MACD is the 12/26 EMA difference with a 9 EMA signal line.
  Stochastic is the slow %K (14, smoothed over 3).
  Pivots are the classic floor-trader levels from one completed day.
Nothing here says "buy" or "sell". Each indicator is labelled with what its value means.
"""
from __future__ import annotations

import math
from datetime import datetime
from typing import Optional

import pandas as pd

MIN_BARS = 60
MA_PERIODS = (20, 50, 100, 200, 300)
PRICE_CHANGE_WINDOWS = (("1M", 30), ("3M", 91), ("6M", 182), ("1Y", 365))
BETA_WINDOWS = (("1M", 21), ("3M", 63), ("6M", 126), ("1Y", 252))
VOLUME_BARS = 30
MARKET_CLOSE_HOUR_IST = 16  # a bar dated today is still forming before this hour


def _num(x, nd: int = 2) -> Optional[float]:
    """A finite number rounded to nd places, or None. Never NaN or inf (they break JSON)."""
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return round(v, nd) if math.isfinite(v) else None


def _wilder(s: pd.Series, n: int) -> pd.Series:
    return s.ewm(alpha=1.0 / n, adjust=False, min_periods=n).mean()


def rsi(close: pd.Series, n: int = 14) -> pd.Series:
    delta = close.diff()
    gain = _wilder(delta.clip(lower=0), n)
    loss = _wilder((-delta).clip(lower=0), n)
    rs = gain / loss
    out = 100 - 100 / (1 + rs)
    # No losses at all in the window means RSI 100; pandas gives inf/NaN there.
    return out.where(~((loss == 0) & (gain > 0)), 100.0)


def macd(close: pd.Series, fast: int = 12, slow: int = 26, signal: int = 9):
    line = close.ewm(span=fast, adjust=False).mean() - close.ewm(span=slow, adjust=False).mean()
    sig = line.ewm(span=signal, adjust=False).mean()
    return line, sig


def true_range(high: pd.Series, low: pd.Series, close: pd.Series) -> pd.Series:
    prev = close.shift(1)
    return pd.concat([high - low, (high - prev).abs(), (low - prev).abs()], axis=1).max(axis=1)


def atr(high: pd.Series, low: pd.Series, close: pd.Series, n: int = 14) -> pd.Series:
    return _wilder(true_range(high, low, close), n)


def adx(high: pd.Series, low: pd.Series, close: pd.Series, n: int = 14):
    up = high.diff()
    down = -low.diff()
    plus_dm = ((up > down) & (up > 0)) * up
    minus_dm = ((down > up) & (down > 0)) * down
    tr_n = _wilder(true_range(high, low, close), n)
    plus_di = 100 * _wilder(plus_dm.astype(float), n) / tr_n
    minus_di = 100 * _wilder(minus_dm.astype(float), n) / tr_n
    dx = 100 * (plus_di - minus_di).abs() / (plus_di + minus_di)
    return _wilder(dx.fillna(0.0), n), plus_di, minus_di


def stochastic_k(high: pd.Series, low: pd.Series, close: pd.Series, n: int = 14, smooth: int = 3) -> pd.Series:
    lowest = low.rolling(n).min()
    highest = high.rolling(n).max()
    raw = 100 * (close - lowest) / (highest - lowest)
    return raw.rolling(smooth).mean()


def cci(high: pd.Series, low: pd.Series, close: pd.Series, n: int = 20) -> pd.Series:
    tp = (high + low + close) / 3
    ma = tp.rolling(n).mean()
    mad = tp.rolling(n).apply(lambda w: abs(w - w.mean()).mean(), raw=True)
    return (tp - ma) / (0.015 * mad)


def williams_r(high: pd.Series, low: pd.Series, close: pd.Series, n: int = 14) -> pd.Series:
    highest = high.rolling(n).max()
    lowest = low.rolling(n).min()
    return -100 * (highest - close) / (highest - lowest)


def roc(close: pd.Series, n: int = 12) -> pd.Series:
    return (close / close.shift(n) - 1) * 100


def pivots_classic(high: float, low: float, close: float) -> dict:
    p = (high + low + close) / 3
    return {
        "s3": low - 2 * (high - p),
        "s2": p - (high - low),
        "s1": 2 * p - high,
        "p": p,
        "r1": 2 * p - low,
        "r2": p + (high - low),
        "r3": high + 2 * (p - low),
    }


# ---------------------------------------------------------------------------------------------
# Labels. tone drives the colour and the counts: bullish (green), bearish (red), neutral (grey).
# ---------------------------------------------------------------------------------------------
def _zone(value: float, high_at: float, low_at: float) -> tuple[str, str]:
    if value >= high_at:
        return "OVERBOUGHT", "bearish"
    if value <= low_at:
        return "OVERSOLD", "bullish"
    return "NEUTRAL", "neutral"


def _indicator_rows(h: pd.Series, l: pd.Series, c: pd.Series) -> list[dict]:
    rows: list[dict] = []

    def add(key, label, value, signal, tone, nd=2):
        v = _num(value, nd)
        if v is not None:
            rows.append({"key": key, "label": label, "value": v, "signal": signal, "tone": tone})

    r = rsi(c).iloc[-1]
    if math.isfinite(r):
        s, t = _zone(r, 70, 30)
        add("rsi", "RSI (14)", r, s, t, 1)

    line, sig = macd(c)
    if math.isfinite(line.iloc[-1]) and math.isfinite(sig.iloc[-1]):
        up = line.iloc[-1] > sig.iloc[-1]
        add("macd", "MACD", line.iloc[-1], "BULLISH" if up else "BEARISH", "bullish" if up else "bearish")

    a, pdi, mdi = adx(h, l, c)
    if math.isfinite(a.iloc[-1]):
        av = a.iloc[-1]
        if av < 20:
            s, t = "NO TREND", "neutral"
        elif av < 25:
            s, t = "DEVELOPING", "neutral"
        elif pdi.iloc[-1] > mdi.iloc[-1]:
            s, t = "UPTREND", "bullish"
        else:
            s, t = "DOWNTREND", "bearish"
        add("adx", "ADX (14)", av, s, t, 1)

    at = atr(h, l, c)
    if math.isfinite(at.iloc[-1]):
        recent = at.iloc[-20:].mean()
        add("atr", "ATR (14)", at.iloc[-1], "EXPANDING" if at.iloc[-1] > recent else "CONTRACTING", "neutral")

    k = stochastic_k(h, l, c).iloc[-1]
    if math.isfinite(k):
        s, t = _zone(k, 80, 20)
        add("stoch", "Stochastic %K", k, s, t, 1)

    cc = cci(h, l, c).iloc[-1]
    if math.isfinite(cc):
        s, t = _zone(cc, 100, -100)
        add("cci", "CCI (20)", cc, s, t, 0)

    w = williams_r(h, l, c).iloc[-1]
    if math.isfinite(w):
        s, t = _zone(w, -20, -80)
        add("willr", "Williams %R", w, s, t, 1)

    ro = roc(c).iloc[-1]
    if math.isfinite(ro):
        if ro > 0:
            s, t = "BULLISH", "bullish"
        elif ro < 0:
            s, t = "BEARISH", "bearish"
        else:
            s, t = "NEUTRAL", "neutral"
        add("roc", "ROC (12)", ro, s, t, 1)
    return rows


def _summary(rows: list[dict]) -> dict:
    bull = sum(1 for r in rows if r["tone"] == "bullish")
    bear = sum(1 for r in rows if r["tone"] == "bearish")
    neut = sum(1 for r in rows if r["tone"] == "neutral")
    total = len(rows)
    # Where the marker sits on the red-to-green bar: all bearish = 0, all bullish = 100.
    position = (bull + 0.5 * neut) / total * 100 if total else 50.0
    return {"bullish": bull, "bearish": bear, "neutral": neut, "total": total, "position": round(position, 1)}


def _moving_averages(c: pd.Series, price: float) -> list[dict]:
    out = []
    for n in MA_PERIODS:
        if len(c) < n:
            out.append({"period": n, "sma": None, "ema": None, "vs_price": None})
            continue
        sma = _num(c.rolling(n).mean().iloc[-1])
        ema = _num(c.ewm(span=n, adjust=False).mean().iloc[-1])
        above = [price > v for v in (sma, ema) if v is not None]
        if not above:
            vs = None
        elif all(above):
            vs = "ABOVE"
        elif not any(above):
            vs = "BELOW"
        else:
            vs = "MIXED"
        out.append({"period": n, "sma": sma, "ema": ema, "vs_price": vs})
    return out


def _price_change(df: pd.DataFrame, dates: pd.DatetimeIndex, price: float) -> list[dict]:
    last = dates[-1]
    out = []
    for label, days in PRICE_CHANGE_WINDOWS:
        cutoff = last - pd.Timedelta(days=days)
        earlier = df[dates <= cutoff]
        if earlier.empty:
            continue  # not enough history for this window
        window = df[dates > cutoff]
        base = float(earlier["Close"].iloc[-1])
        if base <= 0 or window.empty:
            continue
        out.append({
            "period": label,
            "change_pct": _num((price / base - 1) * 100),
            "low": _num(window["Low"].min()),
            "high": _num(window["High"].max()),
        })
    return out


def _beta(close: pd.Series, dates: pd.DatetimeIndex, index_close: Optional[pd.Series]) -> list[dict]:
    if index_close is None or len(index_close) < 60:
        return []
    stock = pd.Series(close.values, index=dates)
    stock = stock[~stock.index.duplicated(keep="last")]
    idx = index_close.copy()
    idx.index = pd.to_datetime(idx.index).tz_localize(None).normalize() if getattr(idx.index, "tz", None) else pd.to_datetime(idx.index).normalize()
    idx = idx[~idx.index.duplicated(keep="last")]
    both = pd.concat([stock, idx], axis=1, join="inner").dropna()
    rets = both.pct_change().dropna()
    out = []
    windows = list(BETA_WINDOWS) + [("2Y", len(rets))]
    for label, n in windows:
        if label == "2Y" and len(rets) <= 252:
            continue  # same data as 1Y
        if len(rets) < n or n < 15:
            continue
        w = rets.iloc[-n:]
        var = w.iloc[:, 1].var()
        if not var or not math.isfinite(var):
            continue
        b = _num(w.iloc[:, 0].cov(w.iloc[:, 1]) / var)
        if b is not None:
            out.append({"period": label, "value": b})
    return out


def _volume(df: pd.DataFrame, dates: pd.DatetimeIndex) -> Optional[dict]:
    vol = df["Volume"].fillna(0)
    if len(vol) < 22 or float(vol.iloc[-30:].sum()) <= 0:
        return None
    avg20 = float(vol.iloc[-21:-1].mean())
    last = float(vol.iloc[-1])
    tail = df.iloc[-VOLUME_BARS:]
    prev_close = df["Close"].shift(1).iloc[-VOLUME_BARS:]
    bars = [
        {"date": str(d.date()), "volume": int(v), "up": bool(c >= (p if math.isfinite(p) else c))}
        for d, v, c, p in zip(dates[-VOLUME_BARS:], tail["Volume"].fillna(0), tail["Close"], prev_close)
    ]
    return {
        "last": int(last),
        "avg20": int(avg20),
        "ratio": _num(last / avg20) if avg20 > 0 else None,
        "bars": bars,
    }


def compute_technicals(
    df: pd.DataFrame,
    index_close: Optional[pd.Series] = None,
    now_ist: Optional[datetime] = None,
) -> dict:
    """df: daily bars with High, Low, Close, Volume columns, oldest first. Raises ValueError when short."""
    need = ["High", "Low", "Close"]
    bars = df.dropna(subset=need).copy()
    if len(bars) < MIN_BARS:
        raise ValueError(f"need at least {MIN_BARS} daily bars, got {len(bars)}")
    if "Volume" not in bars:
        bars["Volume"] = 0.0
    idx = pd.to_datetime(bars.index)
    if getattr(idx, "tz", None) is not None:
        idx = idx.tz_localize(None)
    dates = idx.normalize()
    bars.index = dates

    h, l, c = bars["High"].astype(float), bars["Low"].astype(float), bars["Close"].astype(float)
    price = float(c.iloc[-1])

    rows = _indicator_rows(h, l, c)

    # Pivots come from a finished day. If the last bar is today and the market is still open, use the one before.
    pivot_pos = -1
    if now_ist is not None and dates[-1].date() == now_ist.date() and now_ist.hour < MARKET_CLOSE_HOUR_IST:
        pivot_pos = -2
    piv = pivots_classic(float(h.iloc[pivot_pos]), float(l.iloc[pivot_pos]), float(c.iloc[pivot_pos]))
    pivots = {k: _num(v) for k, v in piv.items()}
    pivots["basis_date"] = str(dates[pivot_pos].date())

    return {
        "as_of": str(dates[-1].date()),
        "price": _num(price),
        "summary": _summary(rows),
        "indicators": rows,
        "moving_averages": _moving_averages(c, price),
        "pivots": pivots,
        "price_change": _price_change(bars, dates, price),
        "beta": _beta(c, dates, index_close),
        "volume": _volume(bars, dates),
    }
