"use client";
import { useEffect, useMemo, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const PAGE = 9;

type EventType = "results" | "filings" | "corporate_actions" | "insider" | "ratings";
interface Ev {
  ts: string; // yyyy-mm-dd hh:mm
  type: EventType;
  title: string;
  detail: string;
  url: string | null;
}

const TYPES: EventType[] = ["results", "filings", "corporate_actions", "insider", "ratings"];
const TABS: { key: string; label: string; soon?: boolean }[] = [
  { key: "all", label: "All" },
  { key: "results", label: "Results" },
  { key: "filings", label: "Filings" },
  { key: "corporate_actions", label: "Corporate Actions" },
  { key: "deals", label: "Deals", soon: true },
  { key: "insider", label: "Insider" },
  { key: "ratings", label: "Ratings" },
  { key: "signals", label: "Signals", soon: true },
];

function parse(raw: unknown): Ev[] | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.available !== true || !Array.isArray(r.events)) return null;
  const out: Ev[] = [];
  for (const x of r.events) {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o.ts !== "string" || typeof o.title !== "string" || !TYPES.includes(o.type as EventType)) continue;
    if (Number.isNaN(Date.parse(o.ts.replace(" ", "T") + ":00Z"))) continue;
    const url = typeof o.url === "string" && o.url.startsWith("https://") ? o.url : null;
    out.push({ ts: o.ts, type: o.type as EventType, title: o.title, detail: typeof o.detail === "string" ? o.detail : "", url });
  }
  out.sort((a, b) => (a.ts < b.ts ? 1 : -1));
  return out.length ? out : null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function dayLabel(ts: string): string {
  const d = new Date(ts.slice(0, 10) + "T00:00:00Z");
  return `${String(d.getUTCDate()).padStart(2, "0")} ${MONTHS[d.getUTCMonth()]} ${String(d.getUTCFullYear() % 100).padStart(2, "0")}`;
}
function relative(ts: string, now: number): string {
  const days = Math.round((Date.parse(ts.slice(0, 10) + "T00:00:00Z") - Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate())) / 86400000);
  if (days === 0) return "today";
  if (days > 0) return days === 1 ? "tomorrow" : `in ${days} days`;
  const ago = -days;
  if (ago === 1) return "yesterday";
  if (ago < 30) return `${ago} days ago`;
  if (ago < 365) { const m = Math.floor(ago / 30); return `${m} ${m === 1 ? "month" : "months"} ago`; }
  const y = Math.floor(ago / 365);
  return `${y} ${y === 1 ? "year" : "years"} ago`;
}
const DOT: Record<EventType, string> = {
  results: "var(--color-accent)", filings: "#d1d5db", corporate_actions: "#d9a441", insider: "#9a72e0", ratings: "#4a8af0",
};

export default function StockEvents({ symbol }: { symbol: string }): React.JSX.Element {
  const [events, setEvents] = useState<Ev[] | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "none">("loading");
  const [tab, setTab] = useState("all");
  const [shown, setShown] = useState(PAGE);
  const [now, setNow] = useState<number>(0);

  useEffect(() => {
    let alive = true;
    setState("loading");
    setEvents(null);
    setTab("all");
    setShown(PAGE);
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/events`);
        const parsed = res.ok ? parse(await res.json()) : null;
        if (!alive) return;
        setNow(Date.now());
        setEvents(parsed);
        setState(parsed ? "ready" : "none");
      } catch {
        if (alive) setState("none");
      }
    })();
    return () => { alive = false; };
  }, [symbol]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: events?.length ?? 0 };
    for (const e of events ?? []) c[e.type] = (c[e.type] ?? 0) + 1;
    return c;
  }, [events]);
  const list = useMemo(() => (events ?? []).filter((e) => tab === "all" || e.type === tab), [events, tab]);
  const current = TABS.find((t) => t.key === tab);

  const card: React.CSSProperties = {
    background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14,
  };

  return (
    <section aria-label="Events Timeline" style={{ fontFamily: SANS }}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, margin: "32px 0 16px" }}>
        <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>Events Timeline</h3>
        <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
      </div>

      {state === "loading" && <div style={{ ...card, padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5" }}>Loading events…</div>}
      {state === "none" && (
        <div style={{ ...card, padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5" }}>
          Events aren&apos;t available for this company yet.
        </div>
      )}

      {state === "ready" && events && (
        <div>
          <div role="tablist" style={{ display: "flex", gap: 22, overflowX: "auto", borderBottom: "1px solid var(--color-surface-border)", marginBottom: 4 }}>
            {TABS.map((t) => {
              const active = tab === t.key;
              const n = counts[t.key] ?? 0;
              const dim = t.soon || (t.key !== "all" && n === 0);
              return (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => { setTab(t.key); setShown(PAGE); }}
                  style={{
                    padding: "10px 2px", fontSize: 15, fontWeight: active ? 700 : 500, whiteSpace: "nowrap", cursor: "pointer",
                    background: "transparent", border: "none", marginBottom: -1,
                    color: active ? "#fff" : dim ? "#4b5563" : "#9ca3af",
                    borderBottom: active ? "2px solid var(--color-accent)" : "2px solid transparent",
                  }}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          {current?.soon ? (
            <div style={{ padding: "36px 0", textAlign: "center", fontSize: 13, color: "#8b95a5" }}>
              {current.label} isn&apos;t available yet — it needs a data source we haven&apos;t connected.
            </div>
          ) : list.length === 0 ? (
            <div style={{ padding: "36px 0", textAlign: "center", fontSize: 13, color: "#8b95a5" }}>No {current?.label.toLowerCase()} events in the recent history.</div>
          ) : (
            <div style={{ position: "relative" }}>
              <div aria-hidden style={{ position: "absolute", left: 4, top: 22, bottom: 22, width: 2, background: "var(--color-surface-border)" }} />
              {list.slice(0, shown).map((e, i) => (
                <div
                  key={`${e.ts}-${i}`}
                  style={{
                    position: "relative", display: "flex", alignItems: "flex-start", gap: 16, padding: "14px 0 14px 28px",
                    borderBottom: "1px solid var(--color-surface-border)",
                  }}
                >
                  <span aria-hidden style={{ position: "absolute", left: 0, top: 21, width: 10, height: 10, borderRadius: 999, background: DOT[e.type], boxShadow: "0 0 0 3px var(--color-surface-card)" }} />
                  <div style={{ width: 70, flex: "none", fontSize: 13, fontWeight: 600, color: "#9ca3af", whiteSpace: "nowrap", paddingTop: 1 }}>{dayLabel(e.ts)}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    {e.url ? (
                      <a href={e.url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 14, fontWeight: 600, color: "#f3f4f6", textDecoration: "none" }}>
                        {e.title}
                      </a>
                    ) : (
                      <span style={{ fontSize: 14, fontWeight: 600, color: "#f3f4f6" }}>{e.title}</span>
                    )}
                    {e.detail && <div style={{ marginTop: 3, fontSize: 12, color: "#8b95a5", lineHeight: 1.45 }}>{e.detail}</div>}
                  </div>
                  <div style={{ flex: "none", fontSize: 11, color: "#6b7280", whiteSpace: "nowrap", paddingTop: 3 }}>{relative(e.ts, now)}</div>
                </div>
              ))}
              {list.length > shown && (
                <button
                  type="button"
                  onClick={() => setShown((n) => n + PAGE)}
                  style={{
                    margin: "14px 0 0 28px", padding: 0, fontSize: 13, color: "#d1d5db", cursor: "pointer", background: "transparent", border: "none",
                    textDecoration: "underline", textUnderlineOffset: 3,
                  }}
                >
                  Load earlier events
                </button>
              )}
            </div>
          )}
          <div style={{ marginTop: 14, fontSize: 11, color: "#6b7280", lineHeight: 1.5 }}>
            Source: NSE announcements, corporate actions and insider-trading disclosures; a stock&apos;s most recent filings only. Titles link to
            the exchange document. Corporate actions are dated by their ex-date, so upcoming ones appear at the top.
          </div>
        </div>
      )}
    </section>
  );
}
