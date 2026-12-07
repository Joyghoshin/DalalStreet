"use client";
import { useEffect, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

// Large caps shown in the moving strip. Change this list freely.
const TICKER_SYMBOLS = [
  "RELIANCE", "TCS", "HDFCBANK", "INFY", "ICICIBANK",
  "SBIN", "ITC", "BHARTIARTL", "LT", "WIPRO",
];

const REFRESH_MS = 5 * 60 * 1000;

interface Quote {
  symbol: string;
  price: number;
  change: number;
  changePct: number;
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

async function fetchQuote(symbol: string): Promise<Quote | null> {
  try {
    const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/overview`);
    if (!res.ok) return null;
    const d = await res.json();
    if (!isNum(d?.price) || !isNum(d?.change_pct)) return null;
    return { symbol, price: d.price, change: isNum(d.change) ? d.change : 0, changePct: d.change_pct };
  } catch {
    return null;
  }
}

export default function StockTicker({ onSelect }: { onSelect?: (symbol: string) => void }) {
  const [quotes, setQuotes] = useState<Quote[]>([]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const results = await Promise.all(TICKER_SYMBOLS.map(fetchQuote));
      const ok = results.filter((q): q is Quote => q !== null);
      // Keep the previous strip if a refresh comes back empty.
      if (!cancelled && ok.length > 0) setQuotes(ok);
    };
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  if (quotes.length === 0) return null;

  // Two copies back to back; the track slides by exactly one copy for a seamless loop.
  const renderItems = (copy: number) =>
    quotes.map((q) => {
      const up = q.changePct >= 0;
      const color = up ? "var(--color-profit, #22c55e)" : "var(--color-loss, #ef4444)";
      return (
        <button
          key={`${copy}-${q.symbol}`}
          type="button"
          onClick={() => onSelect?.(q.symbol)}
          aria-hidden={copy === 1}
          tabIndex={copy === 1 ? -1 : 0}
          title={`Open ${q.symbol}`}
          style={{
            display: "inline-flex",
            alignItems: "baseline",
            gap: 8,
            padding: "0 22px",
            background: "none",
            border: "none",
            borderRight: "1px solid var(--color-surface-border)",
            cursor: onSelect ? "pointer" : "default",
            fontFamily: SANS,
            fontSize: 13,
            color: "#e5e7eb",
            whiteSpace: "nowrap",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          <span style={{ fontWeight: 700, color: "#fff" }}>{q.symbol}</span>
          <span>{q.price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
          <span style={{ color, fontWeight: 600, fontSize: 12 }}>
            {up ? "▲" : "▼"} {Math.abs(q.changePct).toFixed(2)}%
          </span>
        </button>
      );
    });

  return (
    <div
      className="stock-ticker"
      style={{
        overflow: "hidden",
        borderBottom: "1px solid var(--color-surface-border)",
        background: "var(--color-surface)",
        padding: "10px 0",
      }}
    >
      <div className="stock-ticker-track">
        {renderItems(0)}
        {renderItems(1)}
      </div>
      <style>{`
        .stock-ticker-track { display: inline-flex; width: max-content; animation: stock-ticker-scroll ${Math.max(30, quotes.length * 5)}s linear infinite; }
        .stock-ticker:hover .stock-ticker-track { animation-play-state: paused; }
        @keyframes stock-ticker-scroll { from { transform: translateX(0); } to { transform: translateX(-50%); } }
        @media (prefers-reduced-motion: reduce) { .stock-ticker { overflow-x: auto; } .stock-ticker-track { animation: none; } }
      `}</style>
    </div>
  );
}
