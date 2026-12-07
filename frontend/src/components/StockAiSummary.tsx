"use client";
import { useState, useRef, useEffect } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

interface AnalyseResponse {
  reply: string;
}

/** Turns **bold** into <strong>, without using dangerouslySetInnerHTML. */
function renderInline(text: string): React.ReactNode[] {
  const parts = text.split(/\*\*(.+?)\*\*/g);
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <strong key={i} style={{ color: "#fff", fontWeight: 600 }}>
        {part}
      </strong>
    ) : (
      <span key={i}>{part.replace(/\*/g, "")}</span>
    )
  );
}

/** Minimal markdown: headings (#), bullets (-, *, •), **bold**, paragraphs. */
function renderMarkdown(src: string): React.JSX.Element {
  const lines = src.replace(/\r/g, "").split("\n");
  const blocks: React.JSX.Element[] = [];
  let bullets: string[] = [];

  const flushBullets = () => {
    if (bullets.length === 0) return;
    const items = bullets;
    bullets = [];
    blocks.push(
      <ul key={`ul-${blocks.length}`} style={{ margin: "0 0 10px", paddingLeft: 18, display: "flex", flexDirection: "column", gap: 4 }}>
        {items.map((b, i) => (
          <li key={i} style={{ paddingLeft: 2 }}>
            {renderInline(b)}
          </li>
        ))}
      </ul>
    );
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      flushBullets();
      continue;
    }
    const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (bullet && !/^\*\*/.test(line)) {
      bullets.push(bullet[1]);
      continue;
    }
    flushBullets();
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    const wholeBold = line.match(/^\*\*([^*]+)\*\*:?$/);
    if (heading || wholeBold) {
      blocks.push(
        <div key={`h-${blocks.length}`} style={{ fontSize: 14, fontWeight: 700, color: "#fff", margin: "0 0 8px" }}>
          {(heading ? heading[1] : (wholeBold as RegExpMatchArray)[1]).replace(/\*\*/g, "")}
        </div>
      );
    } else {
      blocks.push(
        <p key={`p-${blocks.length}`} style={{ margin: "0 0 10px" }}>
          {renderInline(line)}
        </p>
      );
    }
  }
  flushBullets();
  return <>{blocks}</>;
}

export default function StockAiSummary({ symbol }: { symbol: string }) {
  const [summary, setSummary] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // New symbol: forget the previous summary and cancel any request in flight.
  useEffect(() => {
    setSummary(null);
    setError(null);
    setLoading(false);
    return () => abortRef.current?.abort();
  }, [symbol]);

  const handleGenerate = async () => {
    if (loading) return;
    setLoading(true);
    setError(null);
    setSummary(null);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const signal = controller.signal;

    try {
      const res = await fetch(`${API}/api/chat/analyse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: symbol.toUpperCase() }),
        signal,
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || `Request failed (${res.status})`);
      }

      const data: AnalyseResponse = await res.json();
      if (!signal.aborted) {
        setSummary(typeof data.reply === "string" ? data.reply : null);
      }
    } catch (e) {
      if (signal.aborted) return;
      setError(e instanceof Error ? e.message : "Failed to generate summary");
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  };

  return (
    <div
      style={{
        fontFamily: SANS,
        background: "var(--color-surface-card)",
        border: "1px solid var(--color-surface-border)",
        borderRadius: 14,
        padding: 20,
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 12 }}>
        <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: "#fff", display: "flex", alignItems: "center", gap: 8 }}>
          <span aria-hidden style={{ color: "var(--color-accent)" }}>✦</span> AI summary
        </h3>
        <button
          onClick={handleGenerate}
          disabled={loading}
          style={{
            padding: "7px 14px",
            borderRadius: 8,
            border: "none",
            cursor: loading ? "not-allowed" : "pointer",
            fontSize: 12,
            fontWeight: 600,
            fontFamily: SANS,
            background: loading ? "#374151" : "var(--color-accent)",
            color: "#fff",
            whiteSpace: "nowrap",
          }}
        >
          {loading ? "Generating…" : summary ? "Regenerate" : "Generate"}
        </button>
      </div>

      <div style={{ flex: 1, minHeight: 0 }}>
        {error && (
          <div
            style={{
              padding: 12,
              background: "#7f1d1d20",
              border: "1px solid #7f1d1d",
              borderRadius: 8,
              color: "#f87171",
              fontSize: 13,
              marginBottom: 12,
            }}
          >
            {error}
          </div>
        )}

        {loading && !summary && (
          <div style={{ padding: "20px 0", color: "#8b95a5", fontSize: 13 }}>Generating summary…</div>
        )}

        {summary && (
          <div style={{ fontSize: 13.5, lineHeight: 1.6, color: "#d1d5db", maxHeight: 250, overflowY: "auto", paddingRight: 4 }}>
            {renderMarkdown(summary)}
          </div>
        )}

        {!loading && !summary && !error && (
          <div style={{ padding: "8px 0", color: "#8b95a5", fontSize: 13.5, lineHeight: 1.6 }}>
            Get a short, plain-language read of this stock based on its price and fundamentals.
          </div>
        )}
      </div>

      <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--color-surface-border)", fontSize: 11, color: "#6b7280", lineHeight: 1.5 }}>
        AI-generated for education only. Not financial advice.
      </div>
    </div>
  );
}
