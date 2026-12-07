"use client";
import { useEffect, useState, useId } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

interface Candle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

const WIDTH = 150;
const HEIGHT = 56;
const PAD = { top: 6, right: 4, bottom: 6, left: 4 };

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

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
  const gradId = useId().replace(/:/g, "");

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
        if (!cancelled) setCandles(list);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not load sparkline");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol]);

  const chart =
    candles.length > 1
      ? (() => {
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
          const color = positive ? "var(--color-profit, #22c55e)" : "var(--color-loss, #ef4444)";

          let line = "";
          for (let i = 0; i < n; i++) {
            line += `${i === 0 ? "M" : " L"}${toX(i).toFixed(1)},${toY(closes[i]).toFixed(1)}`;
          }
          const baseY = PAD.top + innerH;
          const area = `${line} L${toX(n - 1).toFixed(1)},${baseY} L${toX(0).toFixed(1)},${baseY} Z`;
          return { line, area, color, lastX: toX(n - 1), lastY: toY(closes[n - 1]) };
        })()
      : null;

  const box: React.CSSProperties = {
    width: WIDTH,
    height: HEIGHT,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontFamily: SANS,
  };

  let body: React.JSX.Element;
  if (loading && candles.length === 0) {
    body = (
      <div style={box}>
        <div
          style={{
            width: 16,
            height: 16,
            borderRadius: "50%",
            border: "2px solid var(--color-surface-border)",
            borderTopColor: "var(--color-accent)",
            animation: "sparkline-spin 0.8s linear infinite",
          }}
        />
        <style>{`@keyframes sparkline-spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  } else if (!chart) {
    body = (
      <div style={{ ...box, color: error ? "#f87171" : "#6b7280", fontSize: 11 }}>No chart data</div>
    );
  } else {
    body = (
      <svg
        width={WIDTH}
        height={HEIGHT}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`${symbol} 30-day price trend`}
        style={{ display: "block", overflow: "visible" }}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={chart.color} stopOpacity={0.28} />
            <stop offset="100%" stopColor={chart.color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <path d={chart.area} fill={`url(#${gradId})`} />
        <path d={chart.line} fill="none" stroke={chart.color} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={chart.lastX} cy={chart.lastY} r={2.5} fill={chart.color} />
      </svg>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 2 }}>
      {body}
      <span style={{ fontFamily: SANS, fontSize: 11, color: "#6b7280", paddingLeft: 4 }}>30D</span>
    </div>
  );
}
