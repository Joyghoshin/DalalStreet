"use client";
import { useEffect, useState, useRef } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

interface Candle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const WIDTH = 220;
const HEIGHT = 64;
const PAD = { top: 8, right: 8, bottom: 8, left: 8 };

function isNum(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

function isValidCandle(c: unknown): c is Candle {
  if (!c || typeof c !== "object") return false;
  const x = c as Record<string, unknown>;
  return typeof x.date === "string" && isNum(x.close) && isNum(x.high) && isNum(x.low);
}

export default function StockSparkline({ symbol }: { symbol: string }) {
  const [candles, setCandles] = useState<Candle[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const res = await fetch(`${API}/api/chart/ohlc/${encodeURIComponent(symbol)}?period=1mo`);
        if (!res.ok) throw new Error(`No chart data for ${symbol}`);
        const data = await res.json();
        const raw: unknown[] = Array.isArray(data?.candles) ? data.candles : [];
        const list = raw.filter(isValidCandle);
        if (!cancelled) {
          setCandles(list);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not load sparkline");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [symbol]);

  const chart = candles.length > 1 ? (() => {
    const closes = candles.map((c) => c.close);
    const rawMin = Math.min(...closes);
    const rawMax = Math.max(...closes);
    const span = rawMax - rawMin;
    const pad = span > 0 ? span * 0.1 : Math.max(Math.abs(rawMax) * 0.05, 0.5);
    const minP = rawMin - pad;
    const maxP = rawMax + pad;
    const rangeP = maxP - minP;

    const innerW = WIDTH - PAD.left - PAD.right;
    const innerH = HEIGHT - PAD.top - PAD.bottom;
    const n = candles.length;
    const toX = (i: number) => PAD.left + (i / (n - 1)) * innerW;
    const toY = (p: number) => PAD.top + ((maxP - p) / rangeP) * innerH;

    const positive = closes[n - 1] >= closes[0];
    const lineColor = positive ? "var(--color-profit, #4ade80)" : "var(--color-loss, #f87171)";

    let line = "";
    for (let i = 0; i < n; i++) {
      line += `${i === 0 ? "M" : " L"}${toX(i).toFixed(1)},${toY(closes[i]).toFixed(1)}`;
    }
    const baseY = PAD.top + innerH;
    const area = `${line} L${toX(n - 1).toFixed(1)},${baseY} L${toX(0).toFixed(1)},${baseY} Z`;

    return { line, area, lineColor, positive };
  })() : null;

  if (loading && candles.length === 0) {
    return (
      <div style={{ width: WIDTH, height: HEIGHT, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{
          width: 16, height: 16, borderRadius: "50%",
          border: "2px solid var(--color-surface-border)",
          borderTopColor: "var(--color-accent)",
          animation: "sparkline-spin 0.8s linear infinite",
        }} />
        <style>{`@keyframes sparkline-spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  if (error && candles.length === 0) {
    return (
      <div style={{ width: WIDTH, height: HEIGHT, display: "flex", alignItems: "center", justifyContent: "center", color: "#f87171", fontSize: 10, fontFamily: "monospace" }}>
        No data
      </div>
    );
  }

  if (!chart) {
    return (
      <div style={{ width: WIDTH, height: HEIGHT, display: "flex", alignItems: "center", justifyContent: "center", color: "#6b7280", fontSize: 10, fontFamily: "monospace" }}>
        No data
      </div>
    );
  }

  return (
    <svg
      ref={svgRef}
      width={WIDTH}
      height={HEIGHT}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={`${symbol} 30-day sparkline`}
      style={{ display: "block", background: "transparent" }}
    >
      <path d={chart.area} fill={chart.lineColor} fillOpacity={0.15} />
      <path d={chart.line} fill="none" stroke={chart.lineColor} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
