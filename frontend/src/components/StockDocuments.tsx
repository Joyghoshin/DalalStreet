"use client";
import { useEffect, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const FIRST = 10;

interface Doc {
  label: string;
  date: string;
  url: string;
}
interface Docs {
  annual: Doc[];
  presentations: Doc[];
  calls: Doc[];
}

function list(x: unknown): Doc[] {
  const out: Doc[] = [];
  for (const d of Array.isArray(x) ? x : []) {
    const o = d as Record<string, unknown> | null;
    if (!o || typeof o.label !== "string" || typeof o.url !== "string" || !o.url.startsWith("https://")) continue;
    out.push({ label: o.label, date: typeof o.date === "string" ? o.date : "", url: o.url });
  }
  return out;
}

function parse(raw: unknown): Docs | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.available !== true) return null;
  const docs = { annual: list(r.annual), presentations: list(r.presentations), calls: list(r.calls) };
  return docs.annual.length + docs.presentations.length + docs.calls.length ? docs : null;
}

function Card({ title, items, empty, footer }: { title: string; items: Doc[]; empty: string; footer?: string }): React.JSX.Element {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, FIRST);
  return (
    <div
      style={{
        background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14,
        padding: "18px 18px 14px", display: "flex", flexDirection: "column", minHeight: 200,
      }}
    >
      <div style={{ fontSize: 14, fontWeight: 500, letterSpacing: 0.4, color: "#b4bcc8", marginBottom: 8 }}>{title}</div>
      {items.length === 0 ? (
        <div style={{ padding: "20px 0", fontSize: 13, color: "#6b7280" }}>{empty}</div>
      ) : (
        <div style={{ flex: 1 }}>
          {shown.map((d, i) => (
            <div
              key={`${d.url}-${i}`}
              style={{
                display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "8px 0",
                borderBottom: "1px solid var(--color-surface-border)", fontSize: 13,
              }}
            >
              <span style={{ color: "#f3f4f6", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={d.date ? `${d.label} · ${d.date}` : d.label}>
                {d.label}
              </span>
              <a href={d.url} target="_blank" rel="noopener noreferrer" aria-label={`View ${d.label}`} style={{ flex: "none", color: "var(--color-profit)", textDecoration: "none", fontWeight: 500 }}>
                View →
              </a>
            </div>
          ))}
        </div>
      )}
      {items.length > FIRST && (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          style={{
            alignSelf: "flex-start", marginTop: 12, padding: 0, fontSize: 14, color: "#d1d5db", cursor: "pointer", background: "transparent",
            border: "none", textDecoration: "underline", textUnderlineOffset: 3,
          }}
        >
          {all ? "Show fewer" : `Show all (${items.length})`}
        </button>
      )}
      {footer && <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--color-surface-border)", fontSize: 12, color: "#8b95a5" }}>{footer}</div>}
    </div>
  );
}

export default function StockDocuments({ symbol }: { symbol: string }): React.JSX.Element {
  const [docs, setDocs] = useState<Docs | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "none">("loading");

  useEffect(() => {
    let alive = true;
    setState("loading");
    setDocs(null);
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/documents`);
        const parsed = res.ok ? parse(await res.json()) : null;
        if (!alive) return;
        setDocs(parsed);
        setState(parsed ? "ready" : "none");
      } catch {
        if (alive) setState("none");
      }
    })();
    return () => { alive = false; };
  }, [symbol]);

  const box: React.CSSProperties = {
    background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14,
    padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5",
  };
  const earliest = docs?.annual.length ? docs.annual[docs.annual.length - 1].label : null;

  return (
    <section aria-label="Documents" style={{ fontFamily: SANS }}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, margin: "32px 0 16px" }}>
        <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>Documents</h3>
        <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
      </div>

      {state === "loading" && <div style={box}>Loading documents…</div>}
      {state === "none" && <div style={box}>Documents aren&apos;t available for this company yet.</div>}
      {state === "ready" && docs && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 16 }}>
            <Card
              title="ANNUAL REPORTS"
              items={docs.annual}
              empty="No annual reports found."
              footer={docs.annual.length ? `${docs.annual.length} ${docs.annual.length === 1 ? "report" : "reports"} · since ${earliest}` : undefined}
            />
            <Card title="INVESTOR PRESENTATIONS" items={docs.presentations} empty="No investor presentations filed." />
            <Card title="EARNINGS CALLS" items={docs.calls} empty="No call transcripts or recordings filed." />
          </div>
          <div style={{ marginTop: 10, fontSize: 11, color: "#6b7280", lineHeight: 1.5 }}>
            Links open the company&apos;s filing on NSE. Call recordings are the company&apos;s own filings with a link to the audio or video;
            presentations and calls are labelled by the quarter they follow, or by date when a filing is not tied to a quarter.
          </div>
        </>
      )}
    </section>
  );
}
