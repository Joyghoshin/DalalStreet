"use client";

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/** Placeholder for the AI Toolkit. The four buttons do nothing yet. */
export function AiToolkitPlaceholder(): React.JSX.Element {
  const icon = (d: string) => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
  const buttons: [string, string][] = [
    ["Signals", "M5 12a7 7 0 0 1 14 0M8.5 12a3.5 3.5 0 0 1 7 0M12 12h.01"],
    ["Gauge", "M4 16a8 8 0 0 1 16 0M12 16l4-5"],
    ["Checklist", "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"],
    ["Scenarios", "M4 19h16M6 15l4-4 3 3 5-6"],
  ];
  return (
    <div
      title="AI Toolkit is coming soon"
      style={{
        display: "flex", alignItems: "center", gap: 10, padding: "8px 10px 8px 14px", borderRadius: 12,
        background: "var(--color-surface-elevated)", border: "1px solid color-mix(in srgb, var(--color-accent) 55%, transparent)",
        fontFamily: SANS,
      }}
    >
      <span style={{ fontSize: 14, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>AI Toolkit</span>
      <span
        style={{
          fontSize: 10, fontWeight: 700, color: "#c7d2fe", padding: "1px 6px", borderRadius: 4,
          background: "color-mix(in srgb, var(--color-accent) 25%, transparent)",
        }}
      >
        Soon
      </span>
      <div style={{ display: "flex", gap: 6 }}>
        {buttons.map(([label, d]) => (
          <button
            key={label}
            type="button"
            disabled
            aria-label={`${label} (coming soon)`}
            style={{
              width: 34, height: 34, borderRadius: 8, display: "grid", placeItems: "center", cursor: "not-allowed",
              background: "rgba(255,255,255,0.04)", border: "1px solid var(--color-surface-border)", color: "#6b7280",
            }}
          >
            {icon(d)}
          </button>
        ))}
      </div>
    </div>
  );
}

interface Item {
  label: string;
  id?: string; // sections that exist have an id on the page; the rest are placeholders
}

const ITEMS: Item[] = [
  { label: "Key Metrics", id: "sec-key-metrics" },
  { label: "Factors", id: "sec-factors" },
  { label: "Valuation", id: "sec-valuation" },
  { label: "Technicals", id: "sec-technicals" },
  { label: "Financials", id: "sec-financials" },
  { label: "Revenue Mix", id: "sec-revenue-mix" },
  { label: "Sector Intelligence & Peers", id: "sec-peers" },
  { label: "Ownership", id: "sec-ownership" },
  { label: "Earnings History", id: "sec-earnings" },
  { label: "Events Timeline", id: "sec-events" },
  { label: "Documents", id: "sec-documents" },
  { label: "About Business", id: "sec-about" },
  { label: "FAQs", id: "sec-faqs" },
];

/** A bar pinned to the bottom of the scrolling area. Sections that are not built yet are greyed out. */
export default function StockJumpBar({ inset }: { inset: number }): React.JSX.Element {
  const go = (id: string) => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <nav
      aria-label="Jump to section"
      style={{
        position: "sticky", bottom: 0, zIndex: 20, margin: `24px -${inset}px -${inset}px`, padding: "0 16px",
        background: "color-mix(in srgb, var(--color-surface-card) 92%, transparent)", backdropFilter: "blur(6px)",
        borderTop: "1px solid color-mix(in srgb, var(--color-profit) 35%, var(--color-surface-border))", fontFamily: SANS,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 18, overflowX: "auto", whiteSpace: "nowrap", padding: "11px 0", fontSize: 12 }}>
        <span style={{ color: "#e5e7eb", fontWeight: 700, flexShrink: 0 }}>Jump to →</span>
        {ITEMS.map((it) =>
          it.id ? (
            <button
              key={it.label}
              type="button"
              onClick={() => go(it.id as string)}
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: "var(--color-profit)", fontSize: 12, fontFamily: SANS, flexShrink: 0 }}
            >
              {it.label}
            </button>
          ) : (
            <span key={it.label} title="Coming soon" aria-disabled="true" style={{ color: "#6b7280", flexShrink: 0, cursor: "default" }}>
              {it.label}
            </span>
          ),
        )}
      </div>
    </nav>
  );
}
