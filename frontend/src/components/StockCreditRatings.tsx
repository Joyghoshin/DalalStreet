"use client";

import { useEffect, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const MUTED = "#8b95a5";
const FIRST = 5;

interface RatingEvent { ts: string; type: string; title: string; detail?: string; url?: string; }

const fmtDate = (ts: string) => {
  const d = new Date(`${ts.slice(0, 10)}T00:00:00`);
  return Number.isNaN(d.getTime()) ? ts.slice(0, 10) : d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};

export default function StockCreditRatings({ symbol }: { symbol: string }): React.JSX.Element | null {
  const [items, setItems] = useState<RatingEvent[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);

  useEffect(() => {
    let alive = true;
    setItems(null); setFailed(false); setAll(false);
    fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/events`)
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(d => {
        if (!alive) return;
        const list: RatingEvent[] = Array.isArray(d?.events) ? d.events : [];
        setItems(list.filter(e => e && e.type === "ratings").sort((a, b) => (a.ts < b.ts ? 1 : -1)));
      })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [symbol]);

  if (failed) return null;                       // the section is optional, so a failed load leaves no hole or error
  if (items === null) {
    return <div aria-busy style={{ height: 120, borderRadius: 14, background: "var(--color-surface-card)", border: "1px solid var(--color-surface-border)", opacity: 0.6 }} />;
  }

  const shown = all ? items : items.slice(0, FIRST);
  return (
    <section aria-label="Credit ratings" style={{ borderRadius: 14, background: "var(--color-surface-card)", border: "1px solid var(--color-surface-border)", padding: "14px 16px", fontFamily: SANS }}>
      <div style={{ fontSize: 12, letterSpacing: "0.08em", textTransform: "uppercase", color: MUTED, paddingBottom: 10, borderBottom: "1px solid var(--color-surface-border)" }}>
        Credit ratings · filed by the company
      </div>

      {items.length === 0 ? (
        <div style={{ padding: "16px 0 4px", fontSize: 14, color: "#9ca3af", lineHeight: 1.5 }}>
          No credit rating notices found in the recent exchange filings we hold for this company. Companies without rated debt will not appear here.
        </div>
      ) : (
        <>
          {shown.map((e, i) => (
            <div key={`${e.ts}-${i}`} style={{ display: "grid", gridTemplateColumns: "112px minmax(0,1fr) auto", gap: 12, alignItems: "baseline", padding: "12px 0", borderBottom: "1px solid var(--color-surface-border)" }}>
              <span style={{ fontSize: 13, color: "#d1d5db", fontVariantNumeric: "tabular-nums" }}>{fmtDate(e.ts)}</span>
              <span style={{ minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 14, fontWeight: 600, color: "#fff" }}>{e.title || "Credit rating"}</span>
                {e.detail && !/has informed the exchange (about|regarding) (the )?credit rating\.?$/i.test(e.detail.trim()) && <span style={{ display: "block", marginTop: 2, fontSize: 12.5, color: "#9ca3af", lineHeight: 1.45, overflowWrap: "anywhere" }}>{e.detail}</span>}
              </span>
              {e.url && e.url.startsWith("https://") ? (
                <a href={e.url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12.5, color: "#93c5fd", textDecoration: "none", whiteSpace: "nowrap" }}>View letter ↗</a>
              ) : <span />}
            </div>
          ))}
          {items.length > FIRST && (
            <button type="button" onClick={() => setAll(a => !a)} aria-expanded={all}
              style={{ marginTop: 12, background: "none", border: 0, padding: 0, cursor: "pointer", color: "#d1d5db", fontSize: 13, textDecoration: "underline", textUnderlineOffset: 3 }}>
              {all ? "Show fewer" : `Show all (${items.length})`}
            </button>
          )}
          <p style={{ margin: "12px 0 0", fontSize: 12, lineHeight: 1.5, color: MUTED }}>
            Each row is a notice the company filed with the exchange. The rated amount and rating for each loan or bond are in the letter.
          </p>
        </>
      )}
    </section>
  );
}
