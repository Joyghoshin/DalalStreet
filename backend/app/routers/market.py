import asyncio, json, re
from concurrent.futures import ThreadPoolExecutor
from fastapi import APIRouter
from sse_starlette.sse import EventSourceResponse
from app.services.data_fetcher import get_live_price, get_index, fetch_indices_parallel, warm_cache

router = APIRouter()

# NSE and BSE index tickers
INDICES = {
    "NIFTY 50":   "^NSEI",
    "SENSEX":     "^BSESN",
    "NIFTY BANK": "^NSEBANK",
}

DEFAULT_WATCHLIST = ["RELIANCE","TCS","INFY","HDFCBANK","ITC"]

_pool = ThreadPoolExecutor(max_workers=8)
_SYM_RE = re.compile(r"^[A-Za-z0-9&\-]{1,20}$")

@router.get("/stream/prices")
async def stream_prices(symbols: str = "RELIANCE,TCS,INFY,HDFCBANK,ITC"):
    symbol_list = [s.strip() for s in symbols.split(",") if _SYM_RE.match(s.strip())][:60]

    def one(sym):
        try:
            return get_live_price(sym)
        except Exception as e:
            print(f"Error {sym}: {e}")
            return None

    async def generator():
        loop = asyncio.get_running_loop()
        while True:
            # Fetch the symbols side by side so a 50-stock list does not take 50 round trips
            results = await asyncio.gather(*[loop.run_in_executor(_pool, one, s) for s in symbol_list])
            batch = [r for r in results if r]
            yield {"event": "price_update", "data": json.dumps(batch)}
            await asyncio.sleep(5)

    return EventSourceResponse(generator())

@router.get("/stream/indices")
async def stream_indices():
    async def generator():
        while True:
            try:
                indices = await asyncio.to_thread(fetch_indices_parallel, INDICES)
            except Exception as e:
                print(f"[stream/indices] {e}")
                indices = []
            yield {"event": "index_update", "data": json.dumps(indices)}
            await asyncio.sleep(5)
    return EventSourceResponse(generator())

@router.get("/indices")
def get_indices():
    return fetch_indices_parallel(INDICES)

# Both /quote/{symbol} and /price/{symbol} work — Watchlist uses /price/
@router.get("/quote/{symbol}")
@router.get("/price/{symbol}")
def get_quote(symbol: str, exchange: str = "NSE"):
    return get_live_price(symbol, exchange)
