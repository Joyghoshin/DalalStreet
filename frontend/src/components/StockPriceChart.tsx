"use client";
import { useEffect, useMemo, useRef, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

interface Candle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

type Period = "1d" | "1w" | "1mo" | "3mo" | "1y" | "5y";
type ChartType = "candle" | "bar" | "line";

const PERIODS: { key: Period; label: string }[] = [
  { key: "1d", label: "1D" },
  { key: "1w", label: "1W" },
  { key: "1mo", label: "1M" },
  { key: "3mo", label: "3M" },
  { key: "1y", label: "1Y" },
  { key: "5y", label: "5Y" },
];

const CHART_TYPES: { key: ChartType; label: string }[] = [
  { key: "candle", label: "Candles" },
  { key: "bar", label: "Bars" },
  { key: "line", label: "Line" },
];

const PAD = { top: 20, right: 64, bottom: 40, left: 8 };
const MIN_VISIBLE = 8; // the most you can zoom in: this many candles
const ZOOM_STEP = 1.25; // one click on + or -

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Chart height follows the width: shorter on phones, taller on wide screens. */
function chartHeight(width: number): number {
  return Math.round(clamp(width * 0.42, 240, 460));
}
const DEFAULT_PERIOD: Period = "1mo";
const DEFAULT_TYPE: ChartType = "candle";
const UP = "var(--color-profit, #22c55e)";
const DOWN = "var(--color-loss, #ef4444)";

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
  const [chartType, setChartType] = useState<ChartType>(DEFAULT_TYPE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [width, setWidth] = useState(600);
  const [wrapEl, setWrapEl] = useState<HTMLDivElement | null>(null);
  const [areaEl, setAreaEl] = useState<HTMLDivElement | null>(null);
  // Zoom window: which candles are on screen. null = everything.
  const [view, setView] = useState<{ start: number; count: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ x: number; start: number } | null>(null);
  const geomRef = useRef({ n: 0, count: 0, start: 0, innerW: 1 });
  const HEIGHT = chartHeight(width);

  // Candles belong to one symbol; never show another symbol's data while loading.
  const candles: Candle[] = loaded && loaded.symbol === symbol ? loaded.list : [];

  // New symbol: back to the default period (the chart type is kept).
  useEffect(() => {
    setPeriod(DEFAULT_PERIOD);
    setHoverIdx(null);
    setView(null);
  }, [symbol]);

  // A new period brings new candles, so start fully zoomed out.
  useEffect(() => {
    setView(null);
  }, [period]);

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

  // The slice of candles on screen.
  const total = candles.length;
  const minCount = Math.min(MIN_VISIBLE, total);
  const count = view ? clamp(Math.round(view.count), minCount, total) : total;
  const start = view ? clamp(Math.round(view.start), 0, Math.max(0, total - count)) : 0;
  const zoomed = total > 0 && count < total;
  const visible = useMemo(() => candles.slice(start, start + count), [candles, start, count]);
  const innerWNow = width - PAD.left - PAD.right;

  // Latest geometry for the wheel handler (which is attached once, outside React).
  useEffect(() => {
    geomRef.current = { n: total, count, start, innerW: Math.max(1, innerWNow) };
  });

  const zoomTo = (newCount: number, anchorFrac: number) => {
    const g = geomRef.current;
    if (g.n < 2) return;
    const lo = Math.min(MIN_VISIBLE, g.n);
    const c = clamp(Math.round(newCount), lo, g.n);
    if (c >= g.n) {
      setView(null);
      return;
    }
    const anchor = g.start + anchorFrac * g.count;
    setView({ start: clamp(Math.round(anchor - anchorFrac * c), 0, g.n - c), count: c });
  };
  const zoomBy = (factor: number) => zoomTo(geomRef.current.count / factor, 0.5);

  // Mouse wheel zooms around the pointer. Attached natively so it can stop the page scrolling.
  useEffect(() => {
    if (!areaEl) return;
    const onWheel = (e: WheelEvent) => {
      const g = geomRef.current;
      if (g.n < 2) return;
      const zoomIn = e.deltaY < 0;
      const lo = Math.min(MIN_VISIBLE, g.n);
      // At the limit, let the page scroll instead of trapping the wheel.
      if ((zoomIn && g.count <= lo) || (!zoomIn && g.count >= g.n)) return;
      e.preventDefault();
      const rect = areaEl.getBoundingClientRect();
      const frac = clamp((e.clientX - rect.left - PAD.left) / g.innerW, 0, 1);
      const factor = Math.exp((Math.min(Math.abs(e.deltaY), 120) / 120) * 0.2);
      let next = Math.round(zoomIn ? g.count / factor : g.count * factor);
      if (next === g.count) next += zoomIn ? -1 : 1;
      zoomTo(next, frac);
    };
    areaEl.addEventListener("wheel", onWheel, { passive: false });
    return () => areaEl.removeEventListener("wheel", onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areaEl]);

  const chart = useMemo(() => {
    if (!visible.length) return null;
    const candles = visible;
    const closes = candles.map((c) => c.close);
    const opens = candles.map((c, i) => (isNum(c.open) ? c.open : i > 0 ? candles[i - 1].close : c.close));
    const lows = chartType === "line" ? closes : candles.map((c, i) => Math.min(c.low, c.high, c.close, opens[i]));
    const highs = chartType === "line" ? closes : candles.map((c, i) => Math.max(c.low, c.high, c.close, opens[i]));
    const rawMin = Math.min(...lows);
    const rawMax = Math.max(...highs);
    const span = rawMax - rawMin;
    const pad = span > 0 ? span * 0.08 : Math.max(Math.abs(rawMax) * 0.02, 1);
    const minP = rawMin - pad;
    const maxP = rawMax + pad;
    const rangeP = maxP - minP;

    const innerW = width - PAD.left - PAD.right;
    const innerH = HEIGHT - PAD.top - PAD.bottom;
    const n = candles.length;
    // Each candle owns an equal slot, so the first and last candles are not cut off.
    const slot = innerW / n;
    const toX = (i: number) => PAD.left + (i + 0.5) * slot;
    const toY = (p: number) => PAD.top + ((maxP - p) / rangeP) * innerH;
    const bodyW = Math.max(1, Math.min(30, slot * 0.64));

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

    const labelCount = Math.max(2, Math.min(n, Math.floor(innerW / 90)));
    const xLabels: { x: number; label: string }[] = [];
    const seen = new Set<number>();
    for (let k = 0; k < labelCount; k++) {
      const idx = labelCount > 1 ? Math.round((k / (labelCount - 1)) * (n - 1)) : 0;
      if (seen.has(idx)) continue;
      seen.add(idx);
      xLabels.push({ x: toX(idx), label: formatAxisLabel(candles[idx].date, period) });
    }

    const lastY = toY(closes[n - 1]);
    return {  closes, opens, toX, toY, positive, line, area, ticks, xLabels, innerW, innerH, baseY, n, slot, bodyW, lastY, decimals };
  }, [visible, width, HEIGHT, period, chartType]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!zoomed || (e.pointerType === "mouse" && e.button !== 0)) return;
    dragRef.current = { x: e.clientX, start };
    setDragging(true);
    setHoverIdx(null);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!chart || chart.n === 0) return;
    const drag = dragRef.current;
    if (drag) {
      // Dragging right moves back in time, like grabbing the chart.
      const moved = Math.round((e.clientX - drag.x) / chart.slot);
      setView({ start: clamp(drag.start - moved, 0, total - count), count });
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const idx = Math.floor((e.clientX - rect.left - PAD.left) / chart.slot);
    setHoverIdx(clamp(idx, 0, chart.n - 1));
  };

  const endDrag = () => {
    dragRef.current = null;
    setDragging(false);
  };

  const handleMouseLeave = () => setHoverIdx(null);

  const showHover = chart !== null && hoverIdx !== null && hoverIdx >= 0 && hoverIdx < visible.length;
  const hoverX = showHover && chart ? chart.toX(hoverIdx as number) : 0;
  const hoverY = showHover && chart ? chart.toY(chart.closes[hoverIdx as number]) : 0;
  const hoverCandle = showHover ? visible[hoverIdx as number] : null;
  const hoverOpen = showHover && chart ? chart.opens[hoverIdx as number] : 0;
  const tooltipLeft = hoverX > width - 190 ? hoverX - 170 : hoverX + 14;

  const lineColor = chart && !chart.positive ? DOWN : UP;
  const showSpinner = loading && candles.length === 0;
  const rangeLabel =
    zoomed && visible.length > 1
      ? `${formatAxisLabel(visible[0].date, period)} – ${formatAxisLabel(visible[visible.length - 1].date, period)}`
      : "";
  const showHardError = !!error && candles.length === 0;
  const showEmpty = !loading && !error && candles.length === 0;

  const pill = (active: boolean): React.CSSProperties => ({
    padding: "6px 12px",
    borderRadius: 6,
    border: "none",
    fontSize: 12,
    fontWeight: 600,
    fontFamily: SANS,
    cursor: "pointer",
    background: active ? "var(--color-accent)" : "transparent",
    color: active ? "#fff" : "#9ca3af",
    transition: "all 0.15s",
  });

  // The last-price tag only makes sense when the newest candle is on screen.
  const atLatest = start + count >= total;
  const lastClose = chart && atLatest ? chart.closes[chart.n - 1] : null;

  return (
    <div
      ref={setWrapEl}
      style={{
        width: "100%",
        position: "relative",
        fontFamily: SANS,
        background: "var(--color-surface-elevated)",
        border: "1px solid var(--color-surface-border)",
        borderRadius: 14,
        overflow: "hidden",
      }}
    >
      {/* Toolbar: period on the left, chart type on the right */}
      <div
        style={{
          padding: "10px 14px",
          borderBottom: "1px solid var(--color-surface-border)",
          display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between",
        }}
      >
        <div role="group" aria-label="Time period" style={{ display: "flex", gap: 2, flexWrap: "wrap", alignItems: "center" }}>
          {PERIODS.map((p) => (
            <button key={p.key} onClick={() => setPeriod(p.key)} aria-pressed={period === p.key} style={pill(period === p.key)}>
              {p.label}
            </button>
          ))}
          {error && candles.length > 0 && (
            <span style={{ marginLeft: 8, fontSize: 12, color: "#f87171" }}>Could not refresh: {error}</span>
          )}
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <div
          role="group"
          aria-label="Zoom"
          style={{
            display: "flex", gap: 2, padding: 3, borderRadius: 8,
            background: "var(--color-surface-card)", border: "1px solid var(--color-surface-border)",
          }}
        >
          <button type="button" aria-label="Zoom out" title="Zoom out" disabled={!zoomed} onClick={() => zoomBy(1 / ZOOM_STEP)}
            style={{ ...pill(false), padding: "6px 10px", opacity: zoomed ? 1 : 0.4, cursor: zoomed ? "pointer" : "default" }}>−</button>
          <button type="button" aria-label="Zoom in" title="Zoom in" disabled={total <= MIN_VISIBLE || count <= minCount} onClick={() => zoomBy(ZOOM_STEP)}
            style={{ ...pill(false), padding: "6px 10px", opacity: total > MIN_VISIBLE && count > minCount ? 1 : 0.4, cursor: total > MIN_VISIBLE && count > minCount ? "pointer" : "default" }}>+</button>
          <button type="button" aria-label="Reset zoom" title="Reset zoom" disabled={!zoomed} onClick={() => setView(null)}
            style={{ ...pill(false), opacity: zoomed ? 1 : 0.4, cursor: zoomed ? "pointer" : "default" }}>Reset</button>
        </div>
        <div
          role="group"
          aria-label="Chart type"
          style={{
            display: "flex", gap: 2, padding: 3, borderRadius: 8,
            background: "var(--color-surface-card)", border: "1px solid var(--color-surface-border)",
          }}
        >
          {CHART_TYPES.map((t) => (
            <button key={t.key} onClick={() => setChartType(t.key)} aria-pressed={chartType === t.key} style={pill(chartType === t.key)}>
              {t.label}
            </button>
          ))}
        </div>
        </div>
      </div>

      {/* Chart area */}
      <div
        ref={setAreaEl}
        style={{
          width: "100%", height: HEIGHT, position: "relative",
          opacity: loading && candles.length > 0 ? 0.5 : 1,
          transition: "opacity 0.2s",
          cursor: zoomed ? (dragging ? "grabbing" : "grab") : "crosshair",
          touchAction: "pan-y", // vertical swipes still scroll the page; horizontal ones pan the chart
          userSelect: "none",
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onMouseLeave={handleMouseLeave}
        onDoubleClick={() => setView(null)}
      >
        {chart && (
          <svg
            width={width}
            height={HEIGHT}
            viewBox={`0 0 ${width} ${HEIGHT}`}
            role="img"
            aria-label={`${symbol} ${chartType} chart, ${PERIODS.find((p) => p.key === period)?.label ?? ""}`}
            style={{ display: "block" }}
          >
            {/* Horizontal grid and Y labels (prices on the right, like a trading chart) */}
            {chart.ticks.map((t, i) => (
              <g key={`y${i}`}>
                <line
                  x1={PAD.left} x2={width - PAD.right} y1={t.y} y2={t.y}
                  stroke="var(--color-surface-border, #1f2937)" strokeWidth={1} opacity={0.6}
                />
                {Math.abs(t.y - chart.lastY) > 14 && (
                  <text x={width - PAD.right + 8} y={t.y + 4} textAnchor="start" fontSize={11} fontFamily={SANS} fill="#8b95a5">
                    {t.label}
                  </text>
                )}
              </g>
            ))}

            {/* X labels */}
            {chart.xLabels.map((l, i) => (
              <text key={`x${i}`} x={l.x} y={chart.baseY + 20} textAnchor="middle" fontSize={11} fontFamily={SANS} fill="#8b95a5">
                {l.label}
              </text>
            ))}

            {/* Series */}
            {chartType === "line" && (
              <>
                <path d={chart.area} fill={lineColor} fillOpacity={0.12} />
                <path d={chart.line} fill="none" stroke={lineColor} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              </>
            )}

            {chartType === "candle" &&
              visible.map((c, i) => {
                const o = chart.opens[i];
                const up = c.close >= o;
                const color = up ? UP : DOWN;
                const x = chart.toX(i);
                const top = chart.toY(Math.max(o, c.close));
                const bottom = chart.toY(Math.min(o, c.close));
                return (
                  <g key={i}>
                    <line x1={x} x2={x} y1={chart.toY(Math.max(c.high, o, c.close))} y2={chart.toY(Math.min(c.low, o, c.close))} stroke={color} strokeWidth={1} />
                    <rect x={x - chart.bodyW / 2} y={top} width={chart.bodyW} height={Math.max(1, bottom - top)} fill={color} />
                  </g>
                );
              })}

            {chartType === "bar" &&
              visible.map((c, i) => {
                const o = chart.opens[i];
                const color = c.close >= o ? UP : DOWN;
                const x = chart.toX(i);
                const tick = Math.max(2, chart.bodyW / 2);
                return (
                  <g key={i} stroke={color} strokeWidth={chart.slot > 6 ? 1.5 : 1} strokeLinecap="round">
                    <line x1={x} x2={x} y1={chart.toY(Math.max(c.high, o, c.close))} y2={chart.toY(Math.min(c.low, o, c.close))} />
                    <line x1={x - tick} x2={x} y1={chart.toY(o)} y2={chart.toY(o)} />
                    <line x1={x} x2={x + tick} y1={chart.toY(c.close)} y2={chart.toY(c.close)} />
                  </g>
                );
              })}

            {/* Last price line and tag */}
            {lastClose !== null && (
              <g>
                <line
                  x1={PAD.left} x2={width - PAD.right} y1={chart.lastY} y2={chart.lastY}
                  stroke={lineColor} strokeWidth={1} strokeDasharray="3 3" opacity={0.7}
                />
                <rect x={width - PAD.right + 2} y={chart.lastY - 10} width={PAD.right - 4} height={20} rx={4} fill={lineColor} />
                <text x={width - PAD.right + PAD.right / 2} y={chart.lastY + 4} textAnchor="middle" fontSize={11} fontWeight={700} fontFamily={SANS} fill="#0b0f17">
                  {new Intl.NumberFormat("en-IN", { minimumFractionDigits: chart.decimals, maximumFractionDigits: chart.decimals }).format(lastClose)}
                </text>
              </g>
            )}

            {/* Hover crosshair */}
            {showHover && (
              <g>
                <line x1={hoverX} x2={hoverX} y1={PAD.top} y2={chart.baseY} stroke="#6b7280" strokeWidth={1} strokeDasharray="2 3" />
                {chartType === "line" && (
                  <circle cx={hoverX} cy={hoverY} r={5} fill={lineColor} stroke="#111827" strokeWidth={2} />
                )}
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
            <span style={{ fontSize: 12, color: "#8b95a5" }}>Loading {symbol}…</span>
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
            <div style={{ color: "#f87171", fontSize: 13, textAlign: "center" }}>{error}</div>
            <button
              onClick={() => setReloadKey((k) => k + 1)}
              style={{
                padding: "8px 16px", borderRadius: 8, border: "none",
                background: "var(--color-accent)", color: "#fff",
                fontSize: 12, fontWeight: 600, fontFamily: SANS, cursor: "pointer",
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
              color: "#8b95a5", fontSize: 13,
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
              borderRadius: 8, padding: "8px 12px",
              fontSize: 12, fontFamily: SANS, color: "#e5e7eb",
              whiteSpace: "nowrap", boxShadow: "0 4px 16px rgba(0,0,0,0.5)",
              pointerEvents: "none", zIndex: 10,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            <div style={{ color: "#9ca3af", marginBottom: 4 }}>{formatTooltipDate(hoverCandle.date, period)}</div>
            {chartType === "line" ? (
              <div style={{ fontWeight: 700 }}>{formatINR(hoverCandle.close, 2)}</div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "auto auto", columnGap: 14, rowGap: 2 }}>
                <span style={{ color: "#9ca3af" }}>Open</span><span style={{ textAlign: "right" }}>{formatINR(hoverOpen, 2)}</span>
                <span style={{ color: "#9ca3af" }}>High</span><span style={{ textAlign: "right" }}>{formatINR(hoverCandle.high, 2)}</span>
                <span style={{ color: "#9ca3af" }}>Low</span><span style={{ textAlign: "right" }}>{formatINR(hoverCandle.low, 2)}</span>
                <span style={{ color: "#9ca3af" }}>Close</span><span style={{ textAlign: "right", fontWeight: 700 }}>{formatINR(hoverCandle.close, 2)}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {chart && total > MIN_VISIBLE && (
        <div style={{ padding: "6px 14px 8px", fontSize: 11, color: "#6b7280", display: "flex", gap: 8, justifyContent: "space-between", flexWrap: "wrap" }}>
          <span>{zoomed ? `Showing ${rangeLabel}` : "Scroll to zoom in"}</span>
          <span>{zoomed ? "Drag to pan · double-click to reset" : "Then drag to pan"}</span>
        </div>
      )}
    </div>
  );
}
