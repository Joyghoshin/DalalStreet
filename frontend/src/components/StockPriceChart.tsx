"use client";
import { useEffect, useMemo, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

interface Candle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

type Period = "1d" | "1w" | "1mo" | "3mo" | "1y" | "5y";

const PERIODS: { key: Period; label: string }[] = [
  { key: "1d", label: "1D" },
  { key: "1w", label: "1W" },
  { key: "1mo", label: "1M" },
  { key: "3mo", label: "3M" },
  { key: "1y", label: "1Y" },
  { key: "5y", label: "5Y" },
];

const HEIGHT = 300;
const PAD = { top: 20, right: 60, bottom: 40, left: 56 };
const DEFAULT_PERIOD: Period = "1mo";

function isNum(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

function isValidCandle(c: unknown): c is Candle {
  if (!c || typeof c !== "object") return false;
  const x = c as Record<string, unknown>;
  return typeof x.date === "string" && isNum(x.close) && isNum(x.high) && isNum(x.low);
}

function formatINR(amount: number, decimals: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(amount);
}

function isIntraday(period: Period): boolean {
  return period === "1d" || period === "1w";
}

function formatAxisLabel(dateStr: string, period: Period): string {
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return "";
  if (period === "1d") {
    return date.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  if (period === "1w") {
    return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
  }
  if (period === "5y") {
    return date.toLocaleDateString("en-IN", { month: "short", year: "2-digit" });
  }
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
}

function formatTooltipDate(dateStr: string, period: Period): string {
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return "";
  if (isIntraday(period)) {
    return date.toLocaleString("en-IN", {
      day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false,
    });
  }
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export default function StockPriceChart({ symbol }: { symbol: string }) {
  const [loaded, setLoaded] = useState<{ symbol: string; list: Candle[] } | null>(null);
  const [period, setPeriod] = useState<Period>(DEFAULT_PERIOD);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [width, setWidth] = useState(600);
  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null);

  // Candles belong to one symbol; never show another symbol's data while loading.
  const candles: Candle[] = loaded && loaded.symbol === symbol ? loaded.list : [];

  // New symbol: back to the default period.
  useEffect(() => {
    setPeriod(DEFAULT_PERIOD);
    setHoverIdx(null);
  }, [symbol]);

  // Track the container width.
  useEffect(() => {
    if (!wrapEl) return;
    const update = () => setWidth(Math.max(280, wrapEl.clientWidth));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(wrapEl);
    return () => ro.disconnect();
  }, [wrapEl]);

  // Fetch candles (the same endpoint the chart modal uses).
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const res = await fetch(`${API}/api/chart/ohlc/${encodeURIComponent(symbol)}?period=${period}`);
        if (!res.ok) throw new Error(`No chart data for ${symbol}`);
        const data = await res.json();
        const raw: unknown[] = Array.isArray(data?.candles) ? data.candles : [];
        const list = raw.filter(isValidCandle);
        if (!cancelled) {
          setLoaded({ symbol, list });
          setHoverIdx(null);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not load the chart");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol, period, reloadKey]);

  const chart = useMemo(() => {
    if (!candles.length) return null;
    const closes = candles.map((c) => c.close);
    const rawMin = Math.min(...closes);
    const rawMax = Math.max(...closes);
    const span = rawMax - rawMin;
    const pad = span > 0 ? span * 0.08 : Math.max(Math.abs(rawMax) * 0.02, 1);
    const minP = rawMin - pad;
    const maxP = rawMax + pad;
    const rangeP = maxP - minP;

    const innerW = width - PAD.left - PAD.right;
    const innerH = HEIGHT - PAD.top - PAD.bottom;
    const n = candles.length;
    const toX = (i: number) => PAD.left + (n > 1 ? (i / (n - 1)) * innerW : innerW / 2);
    const toY = (p: number) => PAD.top + ((maxP - p) / rangeP) * innerH;

    const positive = closes[n - 1] >= closes[0];

    let line = "";
    for (let i = 0; i < n; i++) {
      line += `${i === 0 ? "M" : " L"}${toX(i).toFixed(1)},${toY(closes[i]).toFixed(1)}`;
    }
    const baseY = PAD.top + innerH;
    const area = `${line} L${toX(n - 1).toFixed(1)},${baseY} L${toX(0).toFixed(1)},${baseY} Z`;

    const tickCount = 5;
    const decimals = rangeP < 20 ? 2 : 0;
    const ticks = Array.from({ length: tickCount + 1 }, (_, i) => {
      const value = maxP - (i / tickCount) * rangeP;
      return { y: PAD.top + (i / tickCount) * innerH, label: formatINR(value, decimals) };
    });

    const labelCount = Math.min(n, 6);
    const xLabels: { x: number; label: string }[] = [];
    const seen = new Set<number>();
    for (let k = 0; k < labelCount; k++) {
      const idx = labelCount > 1 ? Math.round((k / (labelCount - 1)) * (n - 1)) : 0;
      if (seen.has(idx)) continue;
      seen.add(idx);
      xLabels.push({ x: toX(idx), label: formatAxisLabel(candles[idx].date, period) });
    }

    return { closes, toX, toY, positive, line, area, ticks, xLabels, innerW, innerH, baseY, n };
  }, [candles, width, period]);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!chart || chart.n === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const frac = chart.n > 1 ? (mouseX - PAD.left) / chart.innerW : 0;
    const idx = Math.round(Math.max(0, Math.min(1, frac)) * (chart.n - 1));
    setHoverIdx(idx);
  };

  const handleMouseLeave = () => setHoverIdx(null);

  const showHover = chart !== null && hoverIdx !== null && hoverIdx >= 0 && hoverIdx < candles.length;
  const hoverX = showHover && chart ? chart.toX(hoverIdx as number) : 0;
  const hoverY = showHover && chart ? chart.toY(chart.closes[hoverIdx as number]) : 0;
  const hoverCandle = showHover ? candles[hoverIdx as number] : null;
  const tooltipLeft = hoverX > width - 150 ? hoverX - 140 : hoverX + 12;

  const lineColor = chart && !chart.positive ? "var(--color-loss, #f87171)" : "var(--color-profit, #4ade80)";
  const showSpinner = loading && candles.length === 0;
  const showHardError = !!error && candles.length === 0;
  const showEmpty = !loading && !error && candles.length === 0;

  return (
    <div
      ref={setWrapEl}
      style={{
        width: "100%",
        position: "relative",
        background: "var(--color-surface-elevated)",
        border: "1px solid var(--color-surface-border)",
        borderRadius: 12,
        overflow: "hidden",
      }}
    >
      {/* Period selector */}
      <div
        style={{
          padding: "12px 16px 8px",
          borderBottom: "1px solid var(--color-surface-border)",
          display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center",
        }}
      >
        {PERIODS.map((p) => (
          <button
            key={p.key}
            onClick={() => setPeriod(p.key)}
            aria-pressed={period === p.key}
            style={{
              padding: "4px 10px", borderRadius: 6, border: "none",
              fontSize: 11, fontWeight: 600, fontFamily: "monospace",
              cursor: "pointer",
              background: period === p.key ? "var(--color-accent)" : "var(--color-surface-card)",
              color: period === p.key ? "#fff" : "#6b7280",
              transition: "all 0.15s",
            }}
          >
            {p.label}
          </button>
        ))}
        {error && candles.length > 0 && (
          <span style={{ marginLeft: 8, fontSize: 11, color: "#f87171", fontFamily: "monospace" }}>
            Could not refresh: {error}
          </span>
        )}
      </div>

      {/* Chart area */}
      <div
        style={{
          width: "100%", height: HEIGHT, position: "relative",
          opacity: loading && candles.length > 0 ? 0.5 : 1,
          transition: "opacity 0.2s",
        }}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
      >
        {chart && (
          <svg
            width={width}
            height={HEIGHT}
            viewBox={`0 0 ${width} ${HEIGHT}`}
            role="img"
            aria-label={`${symbol} price chart, ${PERIODS.find((p) => p.key === period)?.label ?? ""}`}
            style={{ display: "block" }}
          >
            {/* Horizontal grid and Y labels */}
            {chart.ticks.map((t, i) => (
              <g key={`y${i}`}>
                <line
                  x1={PAD.left} x2={width - PAD.right} y1={t.y} y2={t.y}
                  stroke="var(--color-surface-border, #1f2937)" strokeWidth={1} opacity={0.6}
                />
                <text
                  x={PAD.left - 8} y={t.y + 3} textAnchor="end"
                  fontSize={10} fontFamily="monospace" fill="#6b7280"
                >
                  {t.label}
                </text>
              </g>
            ))}

            {/* X labels */}
            {chart.xLabels.map((l, i) => (
              <text
                key={`x${i}`} x={l.x} y={chart.baseY + 18} textAnchor="middle"
                fontSize={9} fontFamily="monospace" fill="#6b7280"
              >
                {l.label}
              </text>
            ))}

            {/* Area and line */}
            <path d={chart.area} fill={lineColor} fillOpacity={0.12} />
            <path d={chart.line} fill="none" stroke={lineColor} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

            {/* Hover crosshair */}
            {showHover && (
              <g>
                <line
                  x1={hoverX} x2={hoverX} y1={PAD.top} y2={chart.baseY}
                  stroke="#6b7280" strokeWidth={1}
                />
                <circle cx={hoverX} cy={hoverY} r={5} fill={lineColor} stroke="#111827" strokeWidth={2} />
              </g>
            )}
          </svg>
        )}

        {showSpinner && (
          <div
            style={{
              position: "absolute", inset: 0,
              display: "flex", flexDirection: "column",
              alignItems: "center", justifyContent: "center", gap: 10,
            }}
          >
            <div
              style={{
                width: 24, height: 24, borderRadius: "50%",
                border: "3px solid var(--color-surface-border)",
                borderTopColor: "var(--color-accent)",
                animation: "stockchart-spin 0.8s linear infinite",
              }}
            />
            <span style={{ fontSize: 11, color: "#6b7280", fontFamily: "monospace" }}>
              Loading {symbol}…
            </span>
            <style>{`@keyframes stockchart-spin { to { transform: rotate(360deg); } }`}</style>
          </div>
        )}

        {showHardError && (
          <div
            style={{
              position: "absolute", inset: 0,
              display: "flex", flexDirection: "column",
              alignItems: "center", justifyContent: "center", gap: 12, padding: 16,
            }}
          >
            <div style={{ color: "#f87171", fontSize: 13, fontFamily: "monospace", textAlign: "center" }}>
              {error}
            </div>
            <button
              onClick={() => setReloadKey((k) => k + 1)}
              style={{
                padding: "8px 16px", borderRadius: 8, border: "none",
                background: "var(--color-accent)", color: "#fff",
                fontSize: 12, fontWeight: 600, fontFamily: "monospace", cursor: "pointer",
              }}
            >
              Retry
            </button>
          </div>
        )}

        {showEmpty && (
          <div
            style={{
              position: "absolute", inset: 0,
              display: "flex", alignItems: "center", justifyContent: "center",
              color: "#6b7280", fontSize: 13, fontFamily: "monospace",
            }}
          >
            No chart data for this period
          </div>
        )}

        {/* Tooltip */}
        {showHover && hoverCandle && (
          <div
            style={{
              position: "absolute",
              left: tooltipLeft, top: 8,
              background: "#111827", border: "1px solid #374151",
              borderRadius: 6, padding: "6px 10px",
              fontSize: 11, fontFamily: "monospace", color: "#e5e7eb",
              whiteSpace: "nowrap", boxShadow: "0 4px 16px rgba(0,0,0,0.5)",
              pointerEvents: "none", zIndex: 10,
            }}
          >
            <div style={{ color: "#9ca3af", marginBottom: 2 }}>
              {formatTooltipDate(hoverCandle.date, period)}
            </div>
            <div style={{ color: "#e5e7eb", fontWeight: 700 }}>
              {formatINR(hoverCandle.close, 2)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}