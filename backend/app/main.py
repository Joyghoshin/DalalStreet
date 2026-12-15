from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
import time
import logging
import os

from app.routers import market, portfolio, chat
from app.routers import backtest_router
from app.routers import chart_router
from app.routers import stock_router
from app.routers import technicals_router
from app.routers import financials_router
from app.routers import segments_router
from app.routers import peers_router
from app.routers import ownership_router
from app.routers import earnings_router
from app.routers import events_router
from app.routers import documents_router
from app.routers import profile_router
from app.routers import sector_router
from app.routers import bse_router
from app.routers import toolkit_router
from app.routers import rrg_router
from app.routers.sector_router import NIFTY50
from app.services.data_fetcher import warm_cache
from app.services import usage_tracker
from app.routers.market import DEFAULT_WATCHLIST, INDICES

app = FastAPI(title="DalalStreet AI API", version="2.0")

# Usage tracking: outside calls (Yahoo, GitHub, News) are timed by install(); our own endpoints by the middleware.
# Both are no-ops unless USAGE_TRACKER_URL and USAGE_LOG_SECRET are set.
usage_tracker.install()
app.add_middleware(usage_tracker.ApiTimingMiddleware)

allowed_origins_env = os.getenv("ALLOWED_ORIGINS")
if allowed_origins_env:
    allow_origins = [origin.strip() for origin in allowed_origins_env.split(",") if origin.strip()]
else:
    allow_origins = [
        "http://localhost:3000",
        "https://dalalstreet-y333.onrender.com",
        "https://dalal-street-ai-pmpn.vercel.app",
    ]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allow_origins,
    allow_origin_regex=r"https://.*\.vercel\.app",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def add_process_time_header(request: Request, call_next):
    start_time = time.perf_counter()
    response = await call_next(request)
    process_time_ms = int((time.perf_counter() - start_time) * 1000)
    response.headers["X-Process-Time"] = str(process_time_ms)
    if process_time_ms > 500:
        logging.warning(f"Slow endpoint: {request.method} {request.url.path} took {process_time_ms}ms")
    return response

@app.on_event("startup")
async def _warm_cache_on_startup():
    try:
        warm_cache(NIFTY50, INDICES)
    except Exception:
        pass

app.include_router(market.router,          prefix="/api/market",    tags=["Market"])
app.include_router(portfolio.router,       prefix="/api/portfolio", tags=["Portfolio"])
app.include_router(chat.router,            prefix="/api/chat",      tags=["AI Chat"])
app.include_router(backtest_router.router, prefix="/api/backtest",  tags=["Backtest"])
app.include_router(chart_router.router)    # prefix already set to /api/chart inside
app.include_router(stock_router.router)    # prefix already set to /api/stock inside
app.include_router(technicals_router.router)  # /api/stock/{symbol}/technicals
app.include_router(financials_router.router)  # /api/stock/{symbol}/financials
app.include_router(segments_router.router)  # /api/stock/{symbol}/segments
app.include_router(peers_router.router)  # /api/stock/{symbol}/peers
app.include_router(ownership_router.router)  # /api/stock/{symbol}/ownership
app.include_router(earnings_router.router)  # /api/stock/{symbol}/earnings
app.include_router(events_router.router)  # /api/stock/{symbol}/events
app.include_router(documents_router.router)  # /api/stock/{symbol}/documents
app.include_router(sector_router.router)  # /api/market/sector-indices, /api/market/nifty50
app.include_router(toolkit_router.router)  # /api/stock/{symbol}/toolkit/*, /api/market/logos
app.include_router(rrg_router.router)  # /api/rrg/sectors, /api/rrg/stocks, /api/rrg/stock/{symbol}
app.include_router(bse_router.router)  # /api/market/bse-indices
app.include_router(profile_router.router)  # /api/stock/{symbol}/profile

@app.get("/")
def root():
    return {"status": "DalalStreet AI Backend Running 🇮🇳", "version": "2.0"}
