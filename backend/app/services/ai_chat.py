import os
import time
import requests
from groq import Groq
from app.services.trade_engine import get_holdings, get_cash, get_orders
from app.services.data_fetcher import get_live_price
from app.routers.stock_router import get_overview

client = Groq(api_key=os.getenv("GROQ_API_KEY"))
MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")

SYSTEM_PROMPT = """You are DalalStreet AI — an expert Indian stock market assistant
built for NSE and BSE traders.

CRITICAL RULE: You MUST use ONLY the live price data provided in the system context.
NEVER quote prices from your training data. If a user asks about a stock price,
use ONLY the price shown in the "LIVE MARKET DATA" section below.

You help users:
- Analyse NSE/BSE stocks using the live prices provided
- Review their virtual portfolio and P&L
- Suggest buy/sell decisions based on live market context
- Explain market concepts in simple terms

Rules:
- Always use Indian formatting: ₹, Lakhs (L), Crores (Cr)
- Be concise — max 4-5 sentences unless asked for detail
- Always remind users this is a VIRTUAL DEMO — not real financial advice
- Reference the user's actual portfolio and LIVE prices when relevant
- NEVER use prices from memory — only use prices from the context below"""


def _log_to_central_tracker(feature_name, prompt_tokens, completion_tokens,
                             latency_ms, success, error_message=None):
    """
    Reports this Groq call to the shared cross-app usage dashboard (a
    separate Convex project, llm-usage-tracker). Best-effort only — if the
    tracker is unreachable, misconfigured, or rejects the request, we print
    a warning and move on rather than let it break an actual chat response.
    """
    url = os.getenv("USAGE_TRACKER_URL", "")
    secret = os.getenv("USAGE_LOG_SECRET", "")

    if not url or not secret:
        return

    try:
        resp = requests.post(
            f"{url}/logUsage",
            headers={
                "Content-Type": "application/json",
                "x-usage-secret": secret,
            },
            json={
                "appName": "dalal-street-ai",
                "feature": feature_name,
                "model": MODEL,
                "promptTokens": prompt_tokens,
                "completionTokens": completion_tokens,
                "totalTokens": prompt_tokens + completion_tokens,
                "latencyMs": latency_ms,
                "success": success,
                "errorMessage": error_message,
            },
            timeout=5,
        )
        if resp.status_code != 200:
            print(f"⚠️  Usage tracker returned {resp.status_code}: {resp.text}")
    except Exception as e:
        print(f"⚠️  Failed to log to central usage tracker: {e}")


def _build_live_context() -> str:
    """Build live market + portfolio context injected into every message."""
    lines = ["\n═══ LIVE MARKET DATA (use ONLY these prices) ═══"]

    # Live prices for all watchlist stocks
    symbols = [
        "RELIANCE","TCS","INFY","HDFCBANK","ITC",
        "SBIN","BHARTIARTL","KOTAKBANK","WIPRO","TATAMOTORS"
    ]
    for sym in symbols:
        try:
            d = get_live_price(sym)
            arrow = "▲" if d["changePct"] >= 0 else "▼"
            lines.append(
                f"  {sym}: ₹{d['price']:.2f} {arrow}{abs(d['changePct']):.2f}% "
                f"| H:₹{d['high']:.2f} L:₹{d['low']:.2f}"
            )
        except Exception:
            pass

    # Portfolio snapshot
    lines.append("\n═══ USER PORTFOLIO (virtual) ═══")
    try:
        holdings = get_holdings()
        cash     = get_cash()
        lines.append(f"  Cash: ₹{cash:,.2f}")

        if not holdings:
            lines.append("  Holdings: None")
        else:
            total_invested = 0
            total_current  = 0
            for h in holdings:
                try:
                    live     = get_live_price(h["symbol"])
                    ltp      = live["price"]
                    invested = h["qty"] * h["avg_price"]
                    current  = h["qty"] * ltp
                    pnl      = current - invested
                    pnl_pct  = (pnl / invested * 100) if invested else 0
                    total_invested += invested
                    total_current  += current
                    lines.append(
                        f"  {h['symbol']}: {h['qty']} shares | "
                        f"Avg ₹{h['avg_price']:.2f} | LTP ₹{ltp:.2f} | "
                        f"P&L ₹{pnl:+.2f} ({pnl_pct:+.2f}%)"
                    )
                except Exception:
                    lines.append(f"  {h['symbol']}: {h['qty']} @ ₹{h['avg_price']:.2f}")

            total_pnl = total_current - total_invested
            lines.append(
                f"  Total P&L: ₹{total_pnl:+.2f} | "
                f"Portfolio: ₹{(cash + total_current):,.2f}"
            )

        orders = get_orders(limit=3)
        if orders:
            lines.append(f"  Last trade: {orders[0]['side']} "
                        f"{orders[0]['qty']} {orders[0]['symbol']} "
                        f"@ ₹{orders[0]['price']:.2f}")
    except Exception as e:
        lines.append(f"  Portfolio unavailable: {e}")

    lines.append("═══════════════════════════════════════")
    return "\n".join(lines)


def chat(message: str, history: list = [], feature: str = "chat") -> str:
    """Send message to Groq with injected live prices.

    `feature` distinguishes regular chat from analyse_stock() calls (which
    route through this same function) for the usage dashboard — pass an
    explicit value from callers that aren't plain user chat.
    """
    live_context = _build_live_context()
    system       = SYSTEM_PROMPT + live_context

    messages = [
        {"role": "system",  "content": system},
        *history[-8:],
        {"role": "user",    "content": message},
    ]

    start_time = time.time()

    try:
        resp = client.chat.completions.create(
            model       = MODEL,
            messages    = messages,
            max_tokens  = 512,
            temperature = 0.3,   # lower = more factual, less hallucination
        )
        latency_ms = int((time.time() - start_time) * 1000)

        usage = getattr(resp, "usage", None)
        prompt_tokens = usage.prompt_tokens if usage else 0
        completion_tokens = usage.completion_tokens if usage else 0

        _log_to_central_tracker(
            feature, prompt_tokens, completion_tokens, latency_ms, success=True,
        )

        return resp.choices[0].message.content
    except Exception as e:
        latency_ms = int((time.time() - start_time) * 1000)
        _log_to_central_tracker(
            feature, 0, 0, latency_ms, success=False, error_message=str(e),
        )
        return f"AI error: {str(e)}. Check your GROQ_API_KEY."


def analyse_stock(symbol: str) -> str:
    try:
        live = get_live_price(symbol)
        price = live.get("price")
        change = live.get("change")
        change_pct = live.get("changePct")
        day_low = live.get("low")
        day_high = live.get("high")
        week52_low = live.get("week52_low")
        week52_high = live.get("week52_high")

        # Fetch overview for fundamentals and additional range data
        overview = {}
        try:
            overview = get_overview(symbol)
        except Exception:
            pass

        # Use overview ranges if live didn't provide them
        if day_low is None:
            day_low = overview.get("day_low")
        if day_high is None:
            day_high = overview.get("day_high")
        if week52_low is None:
            week52_low = overview.get("week52_low")
        if week52_high is None:
            week52_high = overview.get("week52_high")

        # Fundamentals from overview
        trailing_pe = overview.get("trailingPE")
        price_to_book = overview.get("priceToBook")
        roe = overview.get("returnOnEquity")
        profit_margins = overview.get("profitMargins")
        operating_margins = overview.get("operatingMargins")
        debt_to_equity = overview.get("debtToEquity")
        dividend_yield = overview.get("dividendYield")
        market_cap = overview.get("marketCap")

        # Compute derived metrics
        facts = []
        facts.append(f"Symbol: {symbol.upper()}")
        if price is not None:
            facts.append(f"Current price: ₹{price:.2f}")
        if change is not None and change_pct is not None:
            arrow = "▲" if change >= 0 else "▼"
            facts.append(f"Change: {arrow}₹{abs(change):.2f} ({arrow}{abs(change_pct):.2f}%)")

        # Day range position
        if price is not None and day_low is not None and day_high is not None and day_high != day_low:
            day_pos = ((price - day_low) / (day_high - day_low)) * 100
            facts.append(f"Day range position: {day_pos:.1f}% (low ₹{day_low:.2f}, high ₹{day_high:.2f})")
        elif day_low is not None and day_high is not None:
            facts.append(f"Day range: ₹{day_low:.2f} – ₹{day_high:.2f}")

        # 52-week range position
        if price is not None and week52_low is not None and week52_high is not None and week52_high != week52_low:
            week52_pos = ((price - week52_low) / (week52_high - week52_low)) * 100
            facts.append(f"52-week range position: {week52_pos:.1f}% (low ₹{week52_low:.2f}, high ₹{week52_high:.2f})")
        elif week52_low is not None and week52_high is not None:
            facts.append(f"52-week range: ₹{week52_low:.2f} – ₹{week52_high:.2f}")

        # Distance from 52-week high/low
        if price is not None and week52_high is not None and week52_high != 0:
            dist_high = ((week52_high - price) / week52_high) * 100
            facts.append(f"Below 52-week high: {dist_high:.1f}%")
        if price is not None and week52_low is not None and week52_low != 0:
            dist_low = ((price - week52_low) / week52_low) * 100
            facts.append(f"Above 52-week low: {dist_low:.1f}%")

        # Fundamentals
        if trailing_pe is not None:
            facts.append(f"Trailing P/E: {trailing_pe:.2f}")
        if price_to_book is not None:
            facts.append(f"Price/Book: {price_to_book:.2f}")
        if roe is not None:
            facts.append(f"ROE: {roe * 100:.2f}%")
        if profit_margins is not None:
            facts.append(f"Profit margin: {profit_margins * 100:.2f}%")
        if operating_margins is not None:
            facts.append(f"Operating margin: {operating_margins * 100:.2f}%")
        if debt_to_equity is not None:
            facts.append(f"Debt/Equity: {debt_to_equity / 100:.2f}x")
        if dividend_yield is not None:
            facts.append(f"Dividend yield: {dividend_yield:.2f}%")
        if market_cap is not None:
            if market_cap >= 1e12:
                facts.append(f"Market cap: ₹{market_cap / 1e12:.2f} lakh Cr")
            elif market_cap >= 1e9:
                facts.append(f"Market cap: ₹{market_cap / 1e9:.2f} Cr")
            else:
                facts.append(f"Market cap: ₹{market_cap:,.0f}")

        facts_block = "\n".join(f"- " + f for f in facts)

        system_prompt = (
            "You are DalalStreet AI — an expert Indian stock market assistant.\n"
            "Use ONLY the numbers in the FACTS block below. Do not do your own arithmetic. "
            "Never mention support/resistance levels, moving averages, or any figure not in the facts. "
            "Do not compare with peers, sectors or the market, and do not state reasons or causes "
            "(such as pricing power, growth or sentiment) that are not in the facts block. "
            "Describe only what the numbers show. "
            "Never suggest buying, selling, adding to or holding a position and never mention position sizing. "
            "Write 3–5 short sentences. Say what is notable (valuation, profitability, where the price sits in its ranges) "
            "and what data is not available. "
            "End with exactly one sentence: \"This is a virtual demo analysis, not investment advice.\""
        )

        prompt = f"FACTS for {symbol.upper()}:\n{facts_block}\n\nAnalyse this stock using only these facts."

        return chat(prompt, feature="analyseStock")
    except Exception as e:
        return f"Could not analyse {symbol}: {e}"
