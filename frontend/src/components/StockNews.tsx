"use client";
import { useState, useEffect, useRef } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

interface NewsItem {
  title: string;
  link: string;
  published: string;
  source: string;
}

interface NewsResponse {
  items: NewsItem[];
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

  function formatRelativeTime(published: string): string | null {
    const date = new Date(published);
    if (Number.isNaN(date.getTime())) return null;
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffSec = Math.floor(diffMs / 1000);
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
      const u = new URL(url);
      return u.protocol === "https:";
    } catch {
      return false;
    }
  }

  const handleRetry = () => {
    setRetryKey((k) => k + 1);
  };

  const displayItems = items.slice(0, 8);

  return (
    <div
      style={{
        background: "var(--color-surface-card)",
        border: "1px solid var(--color-surface-border)",
        borderRadius: 12,
        overflow: "hidden",
        opacity: loading && items.length > 0 ? 0.5 : 1,
        transition: "opacity 0.2s",
      }}
    >
      <div
        style={{
          padding: "16px 20px",
          borderBottom: "1px solid var(--color-surface-border)",
        }}
      >
        <h3 style={{ margin: 0, fontSize: 12, fontWeight: 600, color: "#9ca3af", textTransform: "uppercase", letterSpacing: "0.05em" }}>
          Latest News
        </h3>
      </div>

      {loading && items.length === 0 && (
        <div style={{ padding: "32px", textAlign: "center", color: "#6b7280", fontSize: 13 }}>
          Loading news…
        </div>
      )}

      {error && items.length === 0 && (
        <div style={{ padding: "24px", textAlign: "center" }}>
          <div style={{ color: "#f87171", fontSize: 13, fontFamily: "monospace", marginBottom: 12 }}>
            {error}
          </div>
          <button
            onClick={handleRetry}
            style={{
              padding: "8px 16px",
              borderRadius: 8,
              border: "none",
              background: "var(--color-accent)",
              color: "#fff",
              fontSize: 12,
              fontWeight: 600,
              fontFamily: "monospace",
              cursor: "pointer",
            }}
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !error && displayItems.length === 0 && (
        <div style={{ padding: "32px", textAlign: "center", color: "#6b7280", fontSize: 13 }}>
          No recent news found
        </div>
      )}

      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {displayItems.map((item, idx) => (
          <li
            key={idx}
            style={{
              padding: "12px 20px",
              borderBottom: idx < displayItems.length - 1 ? "1px solid var(--color-surface-border)" : "none",
            }}
          >
            {isValidHttpsUrl(item.link) ? (
              <a
                href={item.link}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  textDecoration: "none",
                  color: "#fff",
                  display: "block",
                  lineHeight: 1.5,
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 4 }}>
                  {item.title}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: "#6b7280", fontFamily: "monospace" }}>
                  <span>{item.source}</span>
                  {formatRelativeTime(item.published) && (
                    <>
                      <span style={{ color: "#374151" }}>·</span>
                      <span>{formatRelativeTime(item.published)}</span>
                    </>
                  )}
                </div>
              </a>
            ) : (
              <div>
                <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 4, color: "#fff" }}>
                  {item.title}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: "#6b7280", fontFamily: "monospace" }}>
                  <span>{item.source}</span>
                  {formatRelativeTime(item.published) && (
                    <>
                      <span style={{ color: "#374151" }}>·</span>
                      <span>{formatRelativeTime(item.published)}</span>
                    </>
                  )}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
