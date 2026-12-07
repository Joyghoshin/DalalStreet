"use client";
import { useState, useEffect, useRef } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

interface NewsItem {
  title: string;
  link: string;
  published: string;
  source: string;
}

interface NewsResponse {
  items: NewsItem[];
}

function formatRelativeTime(published: string): string | null {
  const date = new Date(published);
  if (Number.isNaN(date.getTime())) return null;
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffSec < 60) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHour < 24) return `${diffHour}h ago`;
  if (diffDay < 7) return `${diffDay}d ago`;
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit" });
}

function isValidHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

export default function StockNews({ symbol }: { symbol: string }) {
  const [items, setItems] = useState<NewsItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const currentSymbolRef = useRef(symbol);

  useEffect(() => {
    currentSymbolRef.current = symbol;
    setLoading(true);
    setError(null);
    let cancelled = false;

    const fetchNews = async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/news`);
        if (!res.ok) {
          throw new Error(`Failed to load news (${res.status})`);
        }
        const data: NewsResponse = await res.json();
        if (!cancelled && currentSymbolRef.current === symbol) {
          setItems(data.items ?? []);
        }
      } catch (e) {
        if (!cancelled && currentSymbolRef.current === symbol) {
          setError(e instanceof Error ? e.message : "Failed to load news");
        }
      } finally {
        if (!cancelled && currentSymbolRef.current === symbol) {
          setLoading(false);
        }
      }
    };

    fetchNews();
    return () => {
      cancelled = true;
    };
  }, [symbol, retryKey]);

  const displayItems = items.slice(0, 8);

  const metaStyle: React.CSSProperties = {
    fontSize: 12,
    color: "#8b95a5",
    marginBottom: 4,
    display: "flex",
    alignItems: "center",
    gap: 6,
  };
  const titleStyle: React.CSSProperties = {
    fontSize: 14,
    fontWeight: 600,
    lineHeight: 1.45,
    color: "#f3f4f6",
  };

  const renderItem = (item: NewsItem, idx: number): React.JSX.Element => {
    const rel = formatRelativeTime(item.published);
    const inner = (
      <>
        <div style={metaStyle}>
          <span style={{ fontWeight: 500 }}>{item.source}</span>
          {rel && (
            <>
              <span style={{ color: "#4b5563" }}>·</span>
              <span>{rel}</span>
            </>
          )}
        </div>
        <div style={titleStyle}>{item.title}</div>
      </>
    );
    const wrap: React.CSSProperties = {
      padding: "14px 20px",
      borderBottom: idx < displayItems.length - 1 ? "1px solid var(--color-surface-border)" : "none",
    };
    return (
      <li key={idx} style={wrap}>
        {isValidHttpsUrl(item.link) ? (
          <a href={item.link} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "none", display: "block" }}>
            {inner}
          </a>
        ) : (
          <div>{inner}</div>
        )}
      </li>
    );
  };

  return (
    <div
      style={{
        fontFamily: SANS,
        background: "var(--color-surface-card)",
        border: "1px solid var(--color-surface-border)",
        borderRadius: 14,
        overflow: "hidden",
        opacity: loading && items.length > 0 ? 0.5 : 1,
        transition: "opacity 0.2s",
      }}
    >
      <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--color-surface-border)" }}>
        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: "#fff" }}>Latest news</h3>
      </div>

      {loading && items.length === 0 && (
        <div style={{ padding: 32, textAlign: "center", color: "#6b7280", fontSize: 13 }}>Loading news…</div>
      )}

      {error && items.length === 0 && (
        <div style={{ padding: 24, textAlign: "center" }}>
          <div style={{ color: "#f87171", fontSize: 13, marginBottom: 12 }}>{error}</div>
          <button
            onClick={() => setRetryKey((k) => k + 1)}
            style={{
              padding: "8px 16px",
              borderRadius: 8,
              border: "none",
              background: "var(--color-accent)",
              color: "#fff",
              fontSize: 12,
              fontWeight: 600,
              fontFamily: SANS,
              cursor: "pointer",
            }}
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !error && displayItems.length === 0 && (
        <div style={{ padding: 32, textAlign: "center", color: "#6b7280", fontSize: 13 }}>No recent news found</div>
      )}

      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>{displayItems.map(renderItem)}</ul>
    </div>
  );
}
