"use client";

import { useEffect, useRef, useState } from "react";
import CompanyLogo from "./CompanyLogo";
import RrgChart from "./RrgChart";
import type { StockRrgResp } from "./RrgChart";
import SectorRotation from "./SectorRotation";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

type ToolId = "rotation" | "insights" | "morning";

const TOOLS: { id: ToolId; label: string; badge: string; icon: string; blurb: string }[] = [
  { id: "rotation", label: "Sector Rotation", badge: "1", icon: "M4 16a8 8 0 0 1 16 0M12 16l4-5",
    blurb: "Where money is moving between industries, and where this stock's sector stands." },
  { id: "insights", label: "Insights Feed", badge: "5", icon: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
    blurb: "Five notable updates for this stock." },
  { id: "morning", label: "Morning Decode", badge: "3", icon: "M4 19h16M6 15l4-4 3 3 5-6",
    blurb: "Three notes to read before the market opens." },
];

interface RotRow { name: string; d1: number | null; w1: number | null; m1: number | null; y1: number | null;
  rel_w1: number | null; rel_m1: number | null; rel_y1: number | null; status: string; mine: boolean; rank: number; }
interface Rotation { available: boolean; reason?: string; index?: string | null; sector?: string | null; note?: string;
  summary?: { headline: string; text: string; rank: number; of: number; status: string } | null;
  benchmark?: { name: string; d1: number | null; w1: number | null; m1: number | null; y1: number | null }; rows?: RotRow[]; }
interface Note { tag: string; title: string; body: string; }
interface Notes { available: boolean; source?: string; items: Note[]; generated_at?: string; }

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const pct = (v: number | null | undefined) => (isNum(v) ? `${v >= 0 ? "+" : ""}${v.toFixed(1)}%` : "—");
const col = (v: number | null | undefined) => (!isNum(v) || v === 0 ? "#9ca3af" : v > 0 ? "var(--color-profit)" : "var(--color-loss)");
const STATUS_COLOR: Record<string, string> = {
  inflow: "var(--color-profit)", turning_up: "#34d399", neutral: "#9ca3af", cooling: "#fbbf24", outflow: "var(--color-loss)", unknown: "#6b7280",
};

function useFetch<T>(url: string) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setState({ data: null, error: null, loading: true });
    fetch(url)
      .then(r => { if (!r.ok) throw new Error(`Request failed (${r.status})`); return r.json(); })
      .then(d => { if (alive) setState({ data: d, error: null, loading: false }); })
      .catch(e => { if (alive) setState({ data: null, error: e instanceof Error ? e.message : "Failed to load", loading: false }); });
    return () => { alive = false; };
  }, [url, tick]);
  return { ...state, retry: () => setTick(n => n + 1) };
}

function Skeleton() {
  return (
    <div style={{ display: "grid", gap: 10 }} aria-busy>
      {[0, 1, 2, 3].map(i => (
        <div key={i} style={{ height: 64, borderRadius: 10, background: "var(--color-surface-elevated)", opacity: 0.6 }} />
      ))}
    </div>
  );
}

function Empty({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div style={{ padding: "24px 4px", color: "#9ca3af", fontSize: 14, lineHeight: 1.5 }}>
      {text}
      {onRetry && (
        <div style={{ marginTop: 10 }}>
          <button type="button" onClick={onRetry} style={{ padding: "6px 14px", borderRadius: 8, border: "1px solid var(--color-surface-border)", background: "transparent", color: "#e5e7eb", cursor: "pointer" }}>
            Try again
          </button>
        </div>
      )}
    </div>
  );
}

function MiniRrg({ symbol, onOpen }: { symbol: string; onOpen: (sector: string | null) => void }) {
  const { data, loading } = useFetch<StockRrgResp>(`${API}/api/rrg/stock/${encodeURIComponent(symbol)}?tf=daily`);
  if (loading) return <div aria-busy style={{ height: 230, borderRadius: 12, background: "var(--color-surface-elevated)", opacity: 0.6 }} />;
  const stock = data && data.available ? data.stock : null;
  const sector = data && data.available ? data.sector : null;
  const openBtn = (label: string, sectorName: string | null) => (
    <button type="button" onClick={() => onOpen(sectorName)}
      style={{ width: "100%", padding: "11px 14px", borderRadius: 10, border: "1px solid #16a34a", background: "#15803d", color: "#fff", fontSize: 14, fontWeight: 600, cursor: "pointer" }}>
      → {label}
    </button>
  );
  if (!stock) {
    return (
      <div style={{ display: "grid", gap: 10 }}>
        <div style={{ fontSize: 13, color: "#9ca3af", lineHeight: 1.5 }}>A movement chart is not available for {symbol} yet. It needs a sector with enough price history. You can still look at every sector.</div>
        {openBtn("See Sector Movement", null)}
      </div>
    );
  }
  const n = (stock.path_ratio || []).length;
  const series = [
    ...(sector ? [{ id: sector.name, label: sector.name.replace(/^Nifty /, ""), color: "#a3e635", ratio: sector.path_ratio, mom: sector.path_momentum }] : []),
    { id: stock.name, label: stock.name, color: "#ffffff", ratio: stock.path_ratio, mom: stock.path_momentum, bold: true },
  ];
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <RrgChart compact series={series} upto={n - 1} tail={12} ariaLabel={`${symbol} and its sector against the Nifty 50`} />
      <div style={{ fontSize: 13.5, color: "#d1d5db", lineHeight: 1.5 }}>
        <strong style={{ color: "#fff" }}>{stock.name}</strong> is in the {stock.quadrant} quadrant (RS-Ratio {stock.ratio.toFixed(1)}, RS-Momentum {stock.momentum.toFixed(1)}).
        {sector ? <> Its sector, {sector.name.replace(/^Nifty /, "")}, is {sector.quadrant}{sector.kind === "basket" ? " (basket of tracked stocks)" : ""}.</> : null}
      </div>
      {openBtn("See Sector Movement", sector ? sector.name : null)}
    </div>
  );
}

function RotationView({ symbol }: { symbol: string }) {
  const { data, error, loading, retry } = useFetch<Rotation>(`${API}/api/stock/${encodeURIComponent(symbol)}/toolkit/rotation`);
  const mineRef = useRef<HTMLDivElement>(null);
  useEffect(() => { mineRef.current?.scrollIntoView({ block: "center" }); }, [data]);
  if (loading) return <Skeleton />;
  if (error) return <Empty text={`Could not load sector data. ${error}`} onRetry={retry} />;
  if (!data || !data.available || !data.rows) return <Empty text={data?.reason || "Sector data is not available right now."} onRetry={retry} />;

  const mine = data.rows.find(r => r.mine);
  const rows = data.rows;
  const maxRel = Math.max(1, ...rows.map(r => Math.abs(r.rel_m1 ?? 0)));
  const s = data.summary;
  return (
    <div style={{ display: "grid", gap: 14 }}>
      {s && mine ? (
        <div style={{ padding: 14, borderRadius: 12, background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 15, fontWeight: 700, color: "#fff" }}>{mine.name}</span>
            <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, color: STATUS_COLOR[s.status], border: `1px solid ${STATUS_COLOR[s.status]}` }}>
              {s.headline}
            </span>
          </div>
          <div style={{ marginTop: 8, fontSize: 13.5, color: "#d1d5db", lineHeight: 1.5 }}>{s.text}</div>
          <div style={{ marginTop: 12, display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 }}>
            {([["1 week", mine.w1, data.benchmark?.w1], ["1 month", mine.m1, data.benchmark?.m1], ["1 year", mine.y1, data.benchmark?.y1]] as const).map(([lbl, v, b]) => (
              <div key={lbl} style={{ padding: "8px 10px", borderRadius: 8, background: "var(--color-surface)" }}>
                <div style={{ fontSize: 11, color: "#6b7280" }}>{lbl}</div>
                <div style={{ fontSize: 15, fontWeight: 700, color: col(v), fontVariantNumeric: "tabular-nums" }}>{pct(v)}</div>
                <div style={{ fontSize: 11, color: "#6b7280", fontVariantNumeric: "tabular-nums" }}>Nifty 50 {pct(b)}</div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <Empty text={`No NSE sector index is mapped to ${data.sector || "this stock"}. The ranking below still shows where money is moving across the market.`} />
      )}

      <div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, letterSpacing: "0.06em", textTransform: "uppercase", color: "#6b7280", marginBottom: 6 }}>
          <span>Sector indices, 1 month vs Nifty 50</span><span>Points</span>
        </div>
        <div style={{ maxHeight: 340, overflow: "auto", borderRadius: 10, border: "1px solid var(--color-surface-border)" }}>
          {rows.map(r => (
            <div
              key={r.name}
              ref={r.mine ? mineRef : undefined}
              style={{ display: "grid", gridTemplateColumns: "minmax(0,1.3fr) minmax(0,1fr) 54px", alignItems: "center", gap: 8, padding: "7px 10px",
                background: r.mine ? "color-mix(in srgb, var(--color-accent) 16%, transparent)" : "transparent", borderBottom: "1px solid var(--color-surface-border)" }}
            >
              <span style={{ fontSize: 12.5, color: r.mine ? "#fff" : "#d1d5db", fontWeight: r.mine ? 700 : 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.name}>
                {r.name.replace(/^Nifty /, "")}
              </span>
              <span aria-hidden style={{ position: "relative", height: 8, background: "var(--color-surface)", borderRadius: 4 }}>
                <span style={{ position: "absolute", left: "50%", top: 0, bottom: 0, width: 1, background: "var(--color-surface-border)" }} />
                {isNum(r.rel_m1) && (
                  <span style={{
                    position: "absolute", top: 0, bottom: 0, borderRadius: 4, background: STATUS_COLOR[r.status],
                    width: `${(Math.abs(r.rel_m1) / maxRel) * 50}%`,
                    left: r.rel_m1 >= 0 ? "50%" : `${50 - (Math.abs(r.rel_m1) / maxRel) * 50}%`,
                  }} />
                )}
              </span>
              <span style={{ fontSize: 12, textAlign: "right", fontWeight: 600, color: col(r.rel_m1), fontVariantNumeric: "tabular-nums" }}>
                {isNum(r.rel_m1) ? `${r.rel_m1 >= 0 ? "+" : ""}${r.rel_m1.toFixed(1)}` : "—"}
              </span>
            </div>
          ))}
        </div>
      </div>
      {data.note && <div style={{ fontSize: 12, color: "#6b7280", lineHeight: 1.5 }}>{data.note}</div>}
    </div>
  );
}

function NotesView({ symbol, kind }: { symbol: string; kind: "insights" | "morning" }) {
  const { data, error, loading, retry } = useFetch<Notes>(`${API}/api/stock/${encodeURIComponent(symbol)}/toolkit/${kind}`);
  if (loading) return <Skeleton />;
  if (error) return <Empty text={`Could not load this. ${error}`} onRetry={retry} />;
  if (!data || !data.available || data.items.length === 0) return <Empty text="There is not enough data on this stock yet. It fills in as the nightly data runs reach it." onRetry={retry} />;
  return (
    <div style={{ display: "grid", gap: 10 }}>
      {data.items.map((n, i) => (
        <div key={i} style={{ padding: 14, borderRadius: 12, background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)" }}>
          <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: "#c7d2fe",
            padding: "2px 8px", borderRadius: 999, background: "color-mix(in srgb, var(--color-accent) 22%, transparent)" }}>{n.tag}</span>
          <div style={{ marginTop: 8, fontSize: 15, fontWeight: 700, color: "#fff", lineHeight: 1.3 }}>{n.title}</div>
          <div style={{ marginTop: 6, fontSize: 13.5, color: "#c4cad3", lineHeight: 1.55 }}>{n.body}</div>
        </div>
      ))}
      <div style={{ fontSize: 12, color: "#6b7280" }}>
        {data.source === "ai" ? "Worded by AI from verified data." : "Summarised from verified data."}
        {data.generated_at ? ` Updated ${new Date(data.generated_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}.` : ""}
      </div>
    </div>
  );
}

export default function AiToolkit({ symbol }: { symbol: string }): React.JSX.Element {
  const [open, setOpen] = useState<ToolId | null>(null);
  const [rrg, setRrg] = useState<{ sector: string | null } | null>(null);
  const tool = TOOLS.find(t => t.id === open) || null;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !rrg) setOpen(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, rrg]);
  useEffect(() => { setOpen(null); setRrg(null); }, [symbol]);

  const icon = (d: string) => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>
  );

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px 8px 14px", borderRadius: 12, fontFamily: SANS,
        background: "var(--color-surface-elevated)", border: "1px solid color-mix(in srgb, var(--color-accent) 55%, transparent)" }}>
        <span style={{ fontSize: 14, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>AI Toolkit</span>
        <div style={{ display: "flex", gap: 6 }}>
          <button type="button" disabled aria-label="Signals (coming soon)" title="Signals: coming soon"
            style={{ width: 34, height: 34, borderRadius: 8, display: "grid", placeItems: "center", cursor: "not-allowed", background: "rgba(255,255,255,0.04)", border: "1px solid var(--color-surface-border)", color: "#4b5563" }}>
            {icon("M5 12a7 7 0 0 1 14 0M8.5 12a3.5 3.5 0 0 1 7 0M12 12h.01")}
          </button>
          {TOOLS.map(t => (
            <button key={t.id} type="button" onClick={() => setOpen(open === t.id ? null : t.id)} aria-label={t.label} title={t.label} aria-pressed={open === t.id}
              style={{ position: "relative", width: 34, height: 34, borderRadius: 8, display: "grid", placeItems: "center", cursor: "pointer",
                background: open === t.id ? "color-mix(in srgb, var(--color-accent) 30%, transparent)" : "rgba(255,255,255,0.06)",
                border: `1px solid ${open === t.id ? "var(--color-accent)" : "var(--color-surface-border)"}`, color: "#e5e7eb" }}>
              {icon(t.icon)}
              <span style={{ position: "absolute", top: -6, right: -6, minWidth: 16, height: 16, padding: "0 4px", borderRadius: 8, fontSize: 10, fontWeight: 700, lineHeight: "16px",
                textAlign: "center", background: "var(--color-accent)", color: "#fff" }}>{t.badge}</span>
            </button>
          ))}
        </div>
      </div>

      {tool && (
        <div role="dialog" aria-label={tool.label} style={{ position: "fixed", top: 0, right: 0, bottom: 0, width: "min(440px, 100vw)", zIndex: 100, display: "flex", flexDirection: "column", fontFamily: SANS,
          background: "var(--color-surface-card)", borderLeft: "1px solid var(--color-surface-border)", boxShadow: "-12px 0 32px -12px rgba(0,0,0,0.6)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "14px 16px", borderBottom: "1px solid var(--color-surface-border)" }}>
            <CompanyLogo symbol={symbol} size={32} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: "#fff" }}>{tool.label}</div>
              <div style={{ fontSize: 12, color: "#8b95a5", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{symbol} · {tool.blurb}</div>
            </div>
            <button type="button" onClick={() => setOpen(null)} aria-label="Close" style={{ width: 32, height: 32, borderRadius: 8, border: "1px solid var(--color-surface-border)", background: "transparent", color: "#e5e7eb", cursor: "pointer", fontSize: 16 }}>✕</button>
          </div>
          <div style={{ flex: 1, overflow: "auto", padding: 16 }}>
            {tool.id === "rotation" && (
              <div style={{ display: "grid", gap: 18 }}>
                <MiniRrg symbol={symbol} onOpen={sector => setRrg({ sector })} />
                <RotationView symbol={symbol} />
              </div>
            )}
            {tool.id === "insights" && <NotesView symbol={symbol} kind="insights" />}
            {tool.id === "morning" && <NotesView symbol={symbol} kind="morning" />}
          </div>
          <div style={{ padding: "10px 16px", borderTop: "1px solid var(--color-surface-border)", fontSize: 11.5, color: "#6b7280" }}>
            For information only. Not investment advice.
          </div>
        </div>
      )}
      {rrg && <SectorRotation initialSector={rrg.sector} focusSymbol={symbol} onClose={() => setRrg(null)} />}
    </>
  );
}
