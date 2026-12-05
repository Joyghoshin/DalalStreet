"use client";
import { useEffect, useState, useRef, useCallback } from "react";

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

function formatINR(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

function formatDate(dateStr: string, period: Period): string {
  const date = new Date(dateStr);
  if (period === "1d" || period === "1w") {
    return date.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
}

export default function StockPriceChart({ symbol }: { symbol: string }) {
  const [candles, setCandles] = useState<Candle[]>([]);
  const [period, setPeriod] = useState<Period>("1mo");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [svgRef, setSvgRef] = useState<SVGSVGElement | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const prevCandlesRef = useRef<Candle[]>([]);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API}/api/chart/ohlc/${symbol}?period=${period}`);
      if (!res.ok) throw new Error(`No chart data for ${symbol}`);
      const data = await res.json();
      const newCandles = data.candles || [];
      setCandles(newCandles);
      prevCandlesRef.current = newCandles;
    } catch (e: any) {
      setError(e.message);
    }
    setLoading(false);
  }, [symbol, period]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    if (!svgRef || !containerRef.current) return;
    const container = containerRef.current;
    const width = container.clientWidth;
    const height = 300;
    const PAD = { top: 20, right: 60, bottom: 40, left: 50 };
    const chartWidth = width - PAD.left - PAD.right;
    const chartHeight = height - PAD.top - PAD.bottom;

    const displayCandles = candles.length > 0 ? candles : prevCandlesRef.current;
    if (!displayCandles.length) return;

    const highs = displayCandles.map(c => c.high);
    const lows = displayCandles.map(c => c.low);
    const closes = displayCandles.map(c => c.close);
    const maxP = Math.max(...highs) * 1.02;
    const minP = Math.min(...lows) * 0.98;
    const rangeP = maxP - minP || 1;

    const firstClose = closes[0];
    const lastClose = closes[closes.length - 1];
    const isPositive = lastClose >= firstClose;
    const lineColor = isPositive ? "#4ade80" : "#f87171";
    const fillColor = isPositive ? "rgba(74,222,128,0.15)" : "rgba(248,113,113,0.15)";

    const toX = (i: number) => PAD.left + (i / Math.max(displayCandles.length - 1, 1)) * chartWidth;
    const toY = (p: number) => PAD.top + ((maxP - p) / rangeP) * chartHeight;

    // Y-axis ticks
    const tickCount = 5;
    const tickValues: number[] = [];
    const tickLabels: string[] = [];
    for (let i = 0; i <= tickCount; i++) {
      const price = maxP - (i / tickCount) * rangeP;
      tickValues.push(price);
      tickLabels.push(formatINR(price));
    }

    // X-axis labels
    const xLabelCount = 6;
    const xLabelIndices: number[] = [];
    const xLabelTexts: string[] = [];
    for (let i = 0; i < displayCandles.length; i += Math.max(1, Math.floor(displayCandles.length / xLabelCount))) {
      xLabelIndices.push(i);
      xLabelTexts.push(formatDate(displayCandles[i].date, period));
    }
    if (xLabelIndices[xLabelIndices.length - 1] !== displayCandles.length - 1) {
      xLabelIndices.push(displayCandles.length - 1);
      xLabelTexts.push(formatDate(displayCandles[displayCandles.length - 1].date, period));
    }

    // Path data
    let pathData = `M${toX(0)},${toY(closes[0])}`;
    for (let i = 1; i < closes.length; i++) {
      pathData += ` L${toX(i)},${toY(closes[i])}`;
    }
    const areaPathData = pathData + ` L${toX(closes.length - 1)},${PAD.top + chartHeight} L${toX(0)},${PAD.top + chartHeight} Z`;

    // Hover
    let hoverLineX = 0;
    let hoverLineY1 = PAD.top;
    let hoverLineY2 = PAD.top + chartHeight;
    let hoverCircleX = 0;
    let hoverCircleY = 0;
    let hoverPrice = 0;
    let hoverDate = "";
    let showHover = false;

    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < displayCandles.length) {
      showHover = true;
      hoverLineX = toX(hoverIdx);
      hoverCircleX = hoverLineX;
      hoverCircleY = toY(closes[hoverIdx]);
      hoverPrice = closes[hoverIdx];
      hoverDate = formatDate(displayCandles[hoverIdx].date, period);
    }

    // Clear and rebuild SVG
    svgRef.innerHTML = "";
    const ns = "http://www.w3.org/2000/svg";

    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", String(height));
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.style.overflow = "visible";

    // Background grid
    const gridGroup = document.createElementNS(ns, "g");
    gridGroup.setAttribute("stroke", "#1f2937");
    gridGroup.setAttribute("stroke-width", "1");

    // Horizontal grid lines
    for (let i = 0; i <= tickCount; i++) {
      const y = PAD.top + (i / tickCount) * chartHeight;
      const line = document.createElementNS(ns, "line");
      line.setAttribute("x1", String(PAD.left));
      line.setAttribute("y1", String(y));
      line.setAttribute("x2", String(width - PAD.right));
      line.setAttribute("y2", String(y));
      gridGroup.appendChild(line);
    }

    // Vertical grid lines (sparse)
    for (const idx of xLabelIndices) {
      const x = toX(idx);
      const line = document.createElementNS(ns, "line");
      line.setAttribute("x1", String(x));
      line.setAttribute("y1", String(PAD.top));
      line.setAttribute("x2", String(x));
      line.setAttribute("y2", String(PAD.top + chartHeight));
      gridGroup.appendChild(line);
    }
    svg.appendChild(gridGroup);

    // Area fill
    const areaPath = document.createElementNS(ns, "path");
    areaPath.setAttribute("d", areaPathData);
    areaPath.setAttribute("fill", fillColor);
    svg.appendChild(areaPath);

    // Line
    const linePath = document.createElementNS(ns, "path");
    linePath.setAttribute("d", pathData);
    linePath.setAttribute("stroke", lineColor);
    linePath.setAttribute("stroke-width", "2");
    linePath.setAttribute("fill", "none");
    svg.appendChild(linePath);

    // Hover crosshair
    if (showHover) {
      const crosshairGroup = document.createElementNS(ns, "g");
      crosshairGroup.setAttribute("stroke", "#6b7280");
      crosshairGroup.setAttribute("stroke-width", "1");
      crosshairGroup.setAttribute("stroke-dasharray", "4,4");

      const vLine = document.createElementNS(ns, "line");
      vLine.setAttribute("x1", String(hoverLineX));
      vLine.setAttribute("y1", String(hoverLineY1));
      vLine.setAttribute("x2", String(hoverLineX));
      vLine.setAttribute("y2", String(hoverLineY2));
      crosshairGroup.appendChild(vLine);

      const hLine = document.createElementNS(ns, "line");
      hLine.setAttribute("x1", String(PAD.left));
      hLine.setAttribute("y1", String(hoverCircleY));
      hLine.setAttribute("x2", String(width - PAD.right));
      hLine.setAttribute("y2", String(hoverCircleY));
      crosshairGroup.appendChild(hLine);

      svg.appendChild(crosshairGroup);

      // Hover circle
      const circle = document.createElementNS(ns, "circle");
      circle.setAttribute("cx", String(hoverCircleX));
      circle.setAttribute("cy", String(hoverCircleY));
      circle.setAttribute("r", "5");
      circle.setAttribute("fill", lineColor);
      circle.setAttribute("stroke", "#111827");
      circle.setAttribute("stroke-width", "2");
      svg.appendChild(circle);
    }

    // Y-axis labels
    const yLabelGroup = document.createElementNS(ns, "g");
    yLabelGroup.setAttribute("font-size", "10");
    yLabelGroup.setAttribute("font-family", "monospace");
    yLabelGroup.setAttribute("fill", "#6b7280");
    yLabelGroup.setAttribute("text-anchor", "end");
    for (let i = 0; i <= tickCount; i++) {
      const y = PAD.top + (i / tickCount) * chartHeight;
      const text = document.createElementNS(ns, "text");
      text.setAttribute("x", String(PAD.left - 8));
      text.setAttribute("y", String(y + 3));
      text.textContent = tickLabels[i];
      yLabelGroup.appendChild(text);
    }
    svg.appendChild(yLabelGroup);

    // X-axis labels
    const xLabelGroup = document.createElementNS(ns, "g");
    xLabelGroup.setAttribute("font-size", "9");
    xLabelGroup.setAttribute("font-family", "monospace");
    xLabelGroup.setAttribute("fill", "#6b7280");
    xLabelGroup.setAttribute("text-anchor", "middle");
    for (let i = 0; i < xLabelIndices.length; i++) {
      const idx = xLabelIndices[i];
      const x = toX(idx);
      const text = document.createElementNS(ns, "text");
      text.setAttribute("x", String(x));
      text.setAttribute("y", String(PAD.top + chartHeight + 18));
      text.textContent = xLabelTexts[i];
      xLabelGroup.appendChild(text);
    }
    svg.appendChild(xLabelGroup);

    svgRef.appendChild(svg);
  }, [svgRef, candles, period, hoverIdx]);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef || !containerRef.current) return;
    const displayCandles = candles.length > 0 ? candles : prevCandlesRef.current;
    if (!displayCandles.length) return;

    const rect = svgRef.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const width = containerRef.current.clientWidth;
    const PAD_L = 50;
    const PAD_R = 60;
    const chartWidth = width - PAD_L - PAD_R;
    const frac = (mouseX - PAD_L) / chartWidth;
    const idx = Math.round(Math.max(0, Math.min(displayCandles.length - 1, frac * (displayCandles.length - 1))));
    setHoverIdx(idx);
  };

  const handleMouseLeave = () => {
    setHoverIdx(null);
  };

  const handleRetry = () => {
    fetchData();
  };

  if (error && !candles.length && !prevCandlesRef.current.length) {
    return (
      <div style={{
        width: "100%", height: 300,
        display: "flex", flexDirection: "column",
        alignItems: "center", justifyContent: "center",
        gap: 12, padding: 16,
        background: "var(--color-surface-elevated)",
        border: "1px solid var(--color-surface-border)",
        borderRadius: 12,
      }}>
        <div style={{ color: "#f87171", fontSize: 13, fontFamily: "monospace" }}>
          ⚠️ {error}
        </div>
        <button
          onClick={handleRetry}
          style={{
            padding: "8px 16px", borderRadius: 8, border: "none",
            background: "var(--color-accent)", color: "#fff",
            fontSize: 12, fontWeight: 600, fontFamily: "monospace",
            cursor: "pointer",
          }}
        >
          Retry
        </button>
      </div>
    );
  }

  const displayCandles = candles.length > 0 ? candles : prevCandlesRef.current;
  const isLoading = loading && displayCandles.length === 0;

  return (
    <div
      ref={containerRef}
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
      <div style={{
        padding: "12px 16px 8px",
        borderBottom: "1px solid var(--color-surface-border)",
        display: "flex", gap: 6, flexWrap: "wrap",
      }}>
        {PERIODS.map(p => (
          <button
            key={p.key}
            onClick={() => setPeriod(p.key)}
            disabled={loading}
            style={{
              padding: "4px 10px", borderRadius: 6, border: "none",
              fontSize: 11, fontWeight: 600, fontFamily: "monospace",
              cursor: loading ? "not-allowed" : "pointer",
              background: period === p.key ? "var(--color-accent)" : "var(--color-surface-card)",
              color: period === p.key ? "#fff" : "#6b7280",
              transition: "all 0.15s",
              opacity: loading ? 0.6 : 1,
            }}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* Chart area */}
      <div
        style={{
          width: "100%", height: 300, position: "relative",
          opacity: isLoading ? 0.5 : 1,
          transition: "opacity 0.2s",
        }}
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
      >
        <svg ref={setSvgRef} style={{ width: "100%", height: "100%", display: "block" }} />

        {isLoading && (
          <div style={{
            position: "absolute", inset: 0,
            display: "flex", flexDirection: "column",
            alignItems: "center", justifyContent: "center", gap: 10,
            background: "var(--color-surface-elevated)",
          }}>
            <div style={{
              width: 24, height: 24, borderRadius: "50%",
              border: "3px solid var(--color-surface-border)",
              borderTopColor: "var(--color-accent)",
              animation: "spin 0.8s linear infinite",
            }} />
            <span style={{ fontSize: 11, color: "#6b7280", fontFamily: "monospace" }}>
              Loading {symbol} {period}…
            </span>
            <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
          </div>
        )}

        {!isLoading && !displayCandles.length && !error && (
          <div style={{
            position: "absolute", inset: 0,
            display: "flex", alignItems: "center", justifyContent: "center",
            color: "#6b7280", fontSize: 13, fontFamily: "monospace",
          }}>
            No chart data for this period
          </div>
        )}

        {showHover && hoverIdx !== null && hoverIdx < displayCandles.length && (
          <div style={{
            position: "absolute",
            left: 0, top: 0, right: 0, bottom: 0,
            pointerEvents: "none",
          }}>
            <div style={{
              position: "absolute",
              left: 0, top: 0,
              transform: `translateX(${svgRef ? (() => {
                const width = containerRef.current?.clientWidth || 0;
                const PAD_L = 50;
                const PAD_R = 60;
                const chartWidth = width - PAD_L - PAD_R;
                const frac = hoverIdx / Math.max(displayCandles.length - 1, 1);
                return PAD_L + frac * chartWidth;
              })() : 0)}px)`,
            }}>
              <div style={{
                position: "absolute",
                left: 8, top: 8,
                background: "#111827", border: "1px solid #374151",
                borderRadius: 6, padding: "6px 10px",
                fontSize: 11, fontFamily: "monospace", color: "#e5e7eb",
                whiteSpace: "nowrap", boxShadow: "0 4px 16px rgba(0,0,0,0.5)",
                zIndex: 10,
              }}>
                <div style={{ color: "#9ca3af", marginBottom: 2 }}>{hoverDate}</div>
                <div style={{ color: "#4ade80", fontWeight: 700 }}>
                  {formatINR(displayCandles[hoverIdx].close)}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
