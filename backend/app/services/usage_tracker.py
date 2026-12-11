"""
app/services/usage_tracker.py

Reports usage to the shared llm-usage-tracker Convex project, without ever slowing a request down:

  * LLM calls (chat and the AI stock summary)       -> POST /logUsage      (one event each)
  * Our own endpoints (route, status, latency)      -> POST /logApiCalls   (batched)
  * Outside services we call (Yahoo, GitHub, News)  -> POST /logApiCalls   (batched)

Everything goes into a queue and a background thread sends it, so a slow or dead tracker costs the user
nothing. If the tracker is unreachable, events are dropped (best effort, never an error).

Settings (environment):
    USAGE_TRACKER_URL, USAGE_LOG_SECRET   required; without both, tracking is silently off
    USAGE_TRACKING=off                    switch it off without removing the keys
    USAGE_ENDPOINT_SAMPLE=0.25            keep 25% of endpoint events (default 1.0 = all)

Call install() once at startup (main.py does) and add ApiTimingMiddleware to the app.
"""
import atexit
import json
import os
import queue
import random
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

APP_NAME = "dalal-street-ai"
FLUSH_SECONDS = 20
BATCH_MAX = 100  # the tracker accepts at most 100 events per request
QUEUE_MAX = 3000
SKIP_PATHS = {"/", "/docs", "/openapi.json", "/redoc", "/favicon.ico"}
SKIP_PREFIXES = ("/api/market/stream",)  # long-lived price stream: its "latency" is just how long it stayed open

HOST_SERVICES = (
    ("yahoo.com", "yahoo"),
    ("raw.githubusercontent.com", "github-snapshot"),
    ("news.google.com", "google-news"),
    ("indianapi.in", "indianapi"),
)

_queue: "queue.Queue[tuple]" = queue.Queue(maxsize=QUEUE_MAX)
_start_lock = threading.Lock()
_worker = None
_local = threading.local()  # depth counter so nested calls count once; "busy" marks the tracker's own traffic
_dropped = 0


# --- settings ------------------------------------------------------------------------------

def _base_url() -> str:
    return os.getenv("USAGE_TRACKER_URL", "").strip().rstrip("/")


def enabled() -> bool:
    return (
        bool(_base_url())
        and bool(os.getenv("USAGE_LOG_SECRET", "").strip())
        and os.getenv("USAGE_TRACKING", "on").strip().lower() != "off"
    )


def _endpoint_sample() -> float:
    try:
        return min(1.0, max(0.0, float(os.getenv("USAGE_ENDPOINT_SAMPLE", "1"))))
    except ValueError:
        return 1.0


# --- queue and sender ------------------------------------------------------------------------

def _post(path: str, payload: dict) -> None:
    """Send one request to the tracker. Never raises."""
    _local.busy = True  # the install_http() hook must not log the tracker's own traffic
    try:
        req = urllib.request.Request(
            f"{_base_url()}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "x-usage-secret": os.getenv("USAGE_LOG_SECRET", "")},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            resp.read()
    except Exception as e:
        print(f"[usage] tracker call to {path} failed: {type(e).__name__}")
    finally:
        _local.busy = False


def _drain(api_buf: list, force: bool) -> list:
    while api_buf and (force or len(api_buf) >= BATCH_MAX):
        batch, api_buf = api_buf[:BATCH_MAX], api_buf[BATCH_MAX:]
        _post("/logApiCalls", {"appName": APP_NAME, "events": batch})
    return api_buf


def _run() -> None:
    api_buf: list = []
    last_flush = time.time()
    while True:
        try:
            kind, payload = _queue.get(timeout=1.0)
        except queue.Empty:
            kind = payload = None
        if kind == "llm":
            _post("/logUsage", payload)
        elif kind == "api":
            api_buf.append(payload)
        if api_buf and time.time() - last_flush >= FLUSH_SECONDS:
            api_buf = _drain(api_buf, force=True)
            last_flush = time.time()
        else:
            api_buf = _drain(api_buf, force=False)


def _enqueue(kind: str, payload: dict) -> None:
    global _worker, _dropped
    with _start_lock:
        if _worker is None:
            _worker = threading.Thread(target=_run, name="usage-tracker", daemon=True)
            _worker.start()
    try:
        _queue.put_nowait((kind, payload))
    except queue.Full:
        _dropped += 1


def flush(timeout: float = 5.0) -> None:
    """Send everything queued right now (used at shutdown and in tests)."""
    api_buf: list = []
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            kind, payload = _queue.get_nowait()
        except queue.Empty:
            break
        if kind == "llm":
            _post("/logUsage", payload)
        else:
            api_buf.append(payload)
    _drain(api_buf, force=True)


atexit.register(lambda: flush(3.0) if enabled() else None)


# --- recording ---------------------------------------------------------------------------------

def record_llm(feature: str, model: str, prompt_tokens: int, completion_tokens: int,
               latency_ms: int, success: bool, error_message=None) -> None:
    if not enabled():
        return
    _enqueue("llm", {
        "appName": APP_NAME,
        "feature": feature,
        "model": model,
        "promptTokens": int(prompt_tokens),
        "completionTokens": int(completion_tokens),
        "totalTokens": int(prompt_tokens) + int(completion_tokens),
        "latencyMs": int(latency_ms),
        "success": bool(success),
        "errorMessage": (str(error_message)[:300] if error_message else None),
    })


def record_api(kind: str, service: str, operation: str, latency_ms: float, success: bool,
               status=None, error=None) -> None:
    if not enabled():
        return
    if kind == "endpoint":
        sample = _endpoint_sample()
        if sample < 1.0 and random.random() > sample:
            return
    event = {
        "kind": kind,
        "service": service[:60],
        "operation": operation[:160],
        "latencyMs": max(0, int(latency_ms)),
        "success": bool(success),
        "createdAt": int(time.time() * 1000),
    }
    if status is not None:
        event["status"] = int(status)
    if error:
        event["errorMessage"] = str(error)[:300]
    _enqueue("api", event)


def service_for_host(host: str) -> str:
    host = (host or "").lower()
    for suffix, name in HOST_SERVICES:
        if host == suffix or host.endswith("." + suffix):
            return name
    return host or "unknown"


# --- hooks: outside calls ----------------------------------------------------------------------

def _outermost() -> bool:
    return getattr(_local, "depth", 0) == 0


def _timed(service: str, operation: str, fn, empty_is_failure: bool = True):
    """Wrap fn so each call is recorded once (nested calls inside it are not), then behaves as before."""
    def wrapper(*args, **kwargs):
        if not enabled() or not _outermost() or getattr(_local, "busy", False):
            return fn(*args, **kwargs)
        _local.depth = 1
        start = time.perf_counter()
        try:
            result = fn(*args, **kwargs)
        except Exception as e:
            record_api("external", service, operation, (time.perf_counter() - start) * 1000, False, error=type(e).__name__)
            raise
        finally:
            _local.depth = 0
        empty = empty_is_failure and (
            result is None
            or (hasattr(result, "empty") and bool(result.empty))
            or (isinstance(result, (dict, list)) and not result)
        )
        record_api("external", service, operation, (time.perf_counter() - start) * 1000, not empty,
                   error="empty result" if empty else None)
        return result
    wrapper._usage_tracked = True
    wrapper.__wrapped__ = fn
    return wrapper


def install_yfinance() -> None:
    """Time Yahoo history, download and info calls. An empty result counts as a failure (that is how a
    rate-limited Yahoo usually looks)."""
    try:
        import yfinance as yf
    except Exception:
        return
    ticker = yf.Ticker
    hist = getattr(ticker, "history", None)
    if callable(hist) and not getattr(hist, "_usage_tracked", False):
        ticker.history = _timed("yahoo", "history", hist)
    dl = getattr(yf, "download", None)
    if callable(dl) and not getattr(dl, "_usage_tracked", False):
        yf.download = _timed("yahoo", "download", dl)
    info = ticker.__dict__.get("info") if hasattr(ticker, "__dict__") else None
    if isinstance(info, property) and info.fget and not getattr(info.fget, "_usage_tracked", False):
        ticker.info = property(_timed("yahoo", "info", info.fget))


def install_http() -> None:
    """Time every urllib request (GitHub snapshots, Google News RSS, indianapi). Query strings are never logged."""
    orig = urllib.request.OpenerDirector.open
    if getattr(orig, "_usage_tracked", False):
        return

    def open_(self, fullurl, *args, **kwargs):
        url = getattr(fullurl, "full_url", None) or str(fullurl)
        if not enabled() or getattr(_local, "busy", False) or url.startswith(_base_url() or "\0"):
            return orig(self, fullurl, *args, **kwargs)
        parsed = urllib.parse.urlparse(url)
        service = service_for_host(parsed.hostname or "")
        method = getattr(fullurl, "get_method", lambda: "GET")()
        operation = f"{method} {parsed.path or '/'}"
        start = time.perf_counter()
        try:
            resp = orig(self, fullurl, *args, **kwargs)
        except urllib.error.HTTPError as e:
            record_api("external", service, operation, (time.perf_counter() - start) * 1000, False, status=e.code, error=f"HTTP {e.code}")
            raise
        except Exception as e:
            record_api("external", service, operation, (time.perf_counter() - start) * 1000, False, error=type(e).__name__)
            raise
        status = getattr(resp, "status", None) or getattr(resp, "code", None)
        record_api("external", service, operation, (time.perf_counter() - start) * 1000, True, status=status)
        return resp

    open_._usage_tracked = True
    urllib.request.OpenerDirector.open = open_


def install() -> None:
    install_yfinance()
    install_http()


# --- our own endpoints -------------------------------------------------------------------------

class ApiTimingMiddleware:
    """Pure ASGI middleware: one event per request with the route template (not the raw path, so
    /api/stock/TCS/financials and /api/stock/INFY/financials are the same operation), status and latency."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not enabled() or scope.get("method") == "OPTIONS":
            return await self.app(scope, receive, send)
        path = scope.get("path", "")
        if path in SKIP_PATHS or path.startswith(SKIP_PREFIXES):
            return await self.app(scope, receive, send)

        start = time.perf_counter()
        seen = {"status": None}

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                seen["status"] = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception as e:
            record_api("endpoint", "dalalstreet-api", self._operation(scope), (time.perf_counter() - start) * 1000,
                       False, status=500, error=type(e).__name__)
            raise
        status = seen["status"]
        record_api("endpoint", "dalalstreet-api", self._operation(scope), (time.perf_counter() - start) * 1000,
                   status is not None and status < 500, status=status)

    @staticmethod
    def _operation(scope) -> str:
        route = scope.get("route")
        template = getattr(route, "path", None)
        # An unmatched path (a bot probing /wp-admin) would make a new row for every guess.
        return f"{scope.get('method', 'GET')} {template if template else '(unmatched)'}"
