"use client";
import { useEffect, useMemo, useRef, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

type MetricKey = "mcap" | "pe" | "pb" | "dy" | "roe" | "roce" | "chg";
interface PeerRow {
  symbol: string;
  name: string;
  mcap: number | null;
  pe: number | null;
  pb: number | null;
  dy: number | null;
  roe: number | null;
  roce: number | null;
  chg: number | null;
}
interface Peers {
  asOf: string | null;
  group: "industry" | "sector";
  groupName: string;
  rows: PeerRow[]; // rows[0] is the stock itself
  medians: Partial<Record<MetricKey, number | null>>;
}

const METRICS: { key: MetricKey; label: string; table: string }[] = [
  { key: "mcap", label: "MCAP ₹ CR", table: "MCAP ₹ CR" },
  { key: "pe", label: "P/E", table: "P/E" },
  { key: "pb", label: "P/B", table: "P/B" },
  { key: "dy", label: "DIV YIELD", table: "DIV YIELD" },
  { key: "roe", label: "ROE", table: "ROE" },
  { key: "roce", label: "ROCE", table: "ROCE" },
  { key: "chg", label: "1Y Chg %", table: "1Y Chg %" },
];

function isNum(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}
function nn(n: unknown): number | null {
  return isNum(n) ? n : null;
}

function parse(raw: unknown): Peers | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.available !== true || !Array.isArray(r.rows) || r.rows.length < 2) return null;
  const rows: PeerRow[] = [];
  for (const x of r.rows) {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o.symbol !== "string" || !isNum(o.mcap)) continue;
    rows.push({
      symbol: o.symbol,
      name: typeof o.name === "string" ? o.name : o.symbol,
      mcap: o.mcap, pe: nn(o.pe), pb: nn(o.pb), dy: nn(o.dy), roe: nn(o.roe), roce: nn(o.roce), chg: nn(o.chg),
    });
  }
  if (rows.length < 2) return null;
  const m = (r.medians && typeof r.medians === "object" ? r.medians : {}) as Record<string, unknown>;
  const medians: Partial<Record<MetricKey, number | null>> = {};
  for (const k of METRICS) medians[k.key] = nn(m[k.key]);
  return {
    asOf: typeof r.as_of === "string" ? r.as_of : null,
    group: r.group === "sector" ? "sector" : "industry",
    groupName: typeof r.group_name === "string" ? r.group_name : "",
    rows,
    medians,
  };
}

const nf0 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

/** Short form used on bars and axes: 9.7L means 9.7 lakh crore. */
function short(key: MetricKey, v: number): string {
  if (key === "mcap") return v >= 1e5 ? `${(v / 1e5).toFixed(1)}L` : nf0.format(v);
  if (key === "pe" || key === "pb") return v.toFixed(1);
  const s = Math.abs(v) >= 100 ? nf0.format(Math.abs(v)) : Math.abs(v).toFixed(1);
  return `${v < 0 ? "−" : key === "chg" && v > 0 ? "+" : ""}${s}%`;
}
function full(key: MetricKey, v: number | null): string {
  if (v === null) return "–";
  if (key === "mcap") return nf0.format(v);
  return short(key, v);
}

/** Round axis ticks: 0 and a few steps up (and down, when values are negative). */
function niceTicks(lo: number, hi: number): number[] {
  const span = Math.max(hi, 0) - Math.min(lo, 0);
  if (span <= 0) return [0];
  const raw = span / 3;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / pow;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * pow;
  const out: number[] = [];
  let v = Math.floor(Math.min(lo, 0) / step) * step;
  const max = Math.max(hi, 0);
  for (let guard = 0; guard < 20; guard++) {
    out.push(Math.round(v / step) * step);
    if (v >= max - step * 0.001) break;
    v += step;
  }
  return out;
}

function Avatar({ name, self }: { name: string; self: boolean }): React.JSX.Element {
  const letters = name.replace(/[^A-Za-z ]/g, "").split(" ").filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "•";
  return (
    <span aria-hidden style={{
      display: "inline-flex", alignItems: "center", justifyContent: "center", width: 26, height: 26, borderRadius: 7,
      marginRight: 10, flex: "none", fontSize: 10, fontWeight: 700,
      background: self ? "rgba(16,185,129,0.18)" : "rgba(148,163,184,0.14)", color: self ? "#34d399" : "#9ca3af",
    }}>{letters}</span>
  );
}

const BAR = "#2f66c4";
const SELF = "#12805c";
const H = 230;
const PAD = 16; // room for the value labels above the tallest and below the lowest bar

function BarChart({ rows, metric, median }: { rows: PeerRow[]; metric: MetricKey; median: number | null }): React.JSX.Element {
  const vals = rows.map((r) => r[metric]);
  const nums = vals.filter(isNum);
  const hi = Math.max(0, ...nums);
  const lo = Math.min(0, ...nums);
  const ticks = niceTicks(lo, hi);
  const top = Math.max(...ticks);
  const bottom = Math.min(...ticks);
  const range = top - bottom || 1;
  const pos = (v: number) => ((top - v) / range) * 100; // % from the top
  const minW = rows.length * 52;
  return (
    <div style={{ display: "flex", gap: 8 }}>
      <div style={{ position: "relative", width: 44, height: H, flex: "none", margin: `${PAD}px 0` }} aria-hidden>
        {ticks.map((t) => (
          <div key={t} style={{ position: "absolute", right: 0, top: `${pos(t)}%`, transform: "translateY(-50%)", fontSize: 10.5, color: "#8b95a5" }}>
            {t === 0 ? "0" : short(metric, t)}
          </div>
        ))}
      </div>
      <div style={{ flex: 1, minWidth: 0, overflowX: "auto" }}>
        <div style={{ minWidth: minW }}>
          <div style={{ position: "relative", height: H, margin: `${PAD}px 0` }}>
            {ticks.map((t) => (
              <div key={t} aria-hidden style={{
                position: "absolute", left: 0, right: 0, top: `${pos(t)}%`, height: 0,
                borderTop: t === 0 ? "1px solid var(--color-surface-border)" : "1px dashed rgba(148,163,184,0.18)",
              }} />
            ))}
            {median !== null && median >= bottom && median <= top && (
              <div aria-hidden title={`Peer median ${short(metric, median)}`} style={{
                position: "absolute", left: 0, right: 0, top: `${pos(median)}%`, borderTop: "1px dashed #f5a524", opacity: 0.8,
              }} />
            )}
            <div style={{ position: "absolute", inset: 0, display: "flex" }}>
              {rows.map((r, i) => {
                const v = r[metric];
                const color = i === 0 ? SELF : BAR;
                const y0 = pos(0), y1 = v === null ? y0 : pos(v);
                const barTop = Math.min(y0, y1), barH = Math.abs(y1 - y0);
                return (
                  <div key={r.symbol} title={`${r.name}: ${v === null ? "not available" : full(metric, v)}`}
                    style={{ position: "relative", flex: 1, minWidth: 0 }}>
                    {v !== null && (
                      <div style={{
                        position: "absolute", left: "16%", right: "16%", top: `${barTop}%`, height: `${Math.max(barH, 0.4)}%`,
                        background: color, borderRadius: v >= 0 ? "4px 4px 0 0" : "0 0 4px 4px",
                      }} />
                    )}
                    <div style={{
                      position: "absolute", left: 0, right: 0, textAlign: "center", fontSize: 11, fontWeight: 600,
                      color: v === null ? "#6b7280" : "#e5e7eb",
                      top: v !== null && v < 0 ? `calc(${Math.max(y0, y1)}% + 3px)` : undefined,
                      bottom: v !== null && v < 0 ? undefined : `calc(${100 - barTop}% + 3px)`,
                    }}>
                      {v === null ? "–" : short(metric, v)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div style={{ display: "flex", marginTop: 0 }}>
            {rows.map((r, i) => (
              <div key={r.symbol} title={r.name} style={{
                flex: 1, minWidth: 0, textAlign: "center", fontSize: 11, color: i === 0 ? "#34d399" : "#8b95a5",
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", padding: "0 2px",
              }}>{r.symbol.length > 8 ? r.symbol.slice(0, 7) + "…" : r.symbol}</div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function MetricMenu({ value, onChange }: { value: MetricKey; onChange: (k: MetricKey) => void }): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const cur = METRICS.find((m) => m.key === value)!;
  return (
    <div ref={box} style={{ position: "relative" }}>
      <button aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)} style={{
        display: "flex", alignItems: "center", gap: 10, background: "var(--color-surface-card)", color: "#e5e7eb",
        border: "1px solid var(--color-surface-border)", borderRadius: 10, padding: "8px 14px", fontSize: 13, cursor: "pointer", fontFamily: SANS,
      }}>
        {cur.label}
        <span aria-hidden style={{ fontSize: 10, color: "#9ca3af", transform: open ? "rotate(180deg)" : "none" }}>▼</span>
      </button>
      {open && (
        <div role="listbox" aria-label="Metric" style={{
          position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 20, minWidth: 210, padding: 6,
          background: "var(--color-surface-card)", border: "1px solid var(--color-surface-border)", borderRadius: 12,
          boxShadow: "0 12px 32px rgba(0,0,0,0.5)",
        }}>
          {METRICS.map((m) => (
            <div key={m.key} role="option" aria-selected={m.key === value} tabIndex={0}
              onClick={() => { onChange(m.key); setOpen(false); }}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onChange(m.key); setOpen(false); } }}
              style={{
                padding: "10px 14px", borderRadius: 8, fontSize: 14, cursor: "pointer",
                color: m.key === value ? "#fff" : "#9ca3af", fontWeight: m.key === value ? 600 : 400,
                background: m.key === value ? "rgba(255,255,255,0.1)" : "transparent",
              }}>{m.label}</div>
          ))}
        </div>
      )}
    </div>
  );
}

function RotationCard(): React.JSX.Element {
  const q: React.CSSProperties = { position: "absolute", fontSize: 9, letterSpacing: 0.8, fontWeight: 600 };
  return (
    <div style={{
      background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14,
      padding: 20, display: "flex", flexDirection: "column", gap: 16, flex: "0 1 340px", minWidth: 260,
    }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.6, color: "#8b95a5" }}>SECTOR ROTATION</div>
      <div aria-hidden style={{ position: "relative", height: 190, borderRadius: 10, background: "rgba(0,0,0,0.25)", border: "1px solid var(--color-surface-border)" }}>
        <div style={{ position: "absolute", left: "50%", top: 0, bottom: 0, borderLeft: "1px dashed rgba(148,163,184,0.25)" }} />
        <div style={{ position: "absolute", top: "50%", left: 0, right: 0, borderTop: "1px dashed rgba(148,163,184,0.25)" }} />
        <span style={{ ...q, left: 10, top: 8, color: "#5b8def" }}>IMPROVING</span>
        <span style={{ ...q, right: 10, top: 8, color: "#34d399" }}>LEADING</span>
        <span style={{ ...q, left: 10, bottom: 8, color: "#e5677d" }}>LAGGING</span>
        <span style={{ ...q, right: 10, bottom: 8, color: "#e0a030" }}>WEAKENING</span>
      </div>
      <div style={{ fontSize: 13, color: "#9ca3af", lineHeight: 1.5 }}>
        Shows which sectors are gaining or losing strength against the market, and where this stock&apos;s sector sits. Coming soon.
      </div>
      <button disabled title="Coming soon" style={{
        marginTop: "auto", padding: "12px 16px", borderRadius: 10, fontSize: 14, fontWeight: 600, fontFamily: SANS,
        background: "rgba(255,255,255,0.05)", color: "#6b7280", border: "1px solid var(--color-surface-border)", cursor: "not-allowed",
      }}>→ Explore Sector Rotation Lens</button>
    </div>
  );
}

export default function StockPeers({ symbol }: { symbol: string }): React.JSX.Element {
  const [data, setData] = useState<Peers | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "none">("loading");
  const [metric, setMetric] = useState<MetricKey>("mcap");

  useEffect(() => {
    let alive = true;
    setState("loading");
    setData(null);
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/peers`);
        const parsed = res.ok ? parse(await res.json()) : null;
        if (!alive) return;
        setData(parsed);
        setState(parsed ? "ready" : "none");
      } catch {
        if (alive) setState("none");
      }
    })();
    return () => { alive = false; };
  }, [symbol]);

  const med = data?.medians[metric] ?? null;
  const rows = useMemo(() => data?.rows ?? [], [data]);

  const th: React.CSSProperties = { padding: "14px 12px", fontSize: 11, fontWeight: 600, letterSpacing: 0.5, textAlign: "right", whiteSpace: "nowrap", color: "#9ca3af" };
  const td: React.CSSProperties = { padding: "14px 12px", fontSize: 14, textAlign: "right", whiteSpace: "nowrap", fontWeight: 600, color: "#f3f4f6" };

  return (
    <section aria-label="Sector Intelligence and Peers" style={{ fontFamily: SANS }}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, margin: "32px 0 16px" }}>
        <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>Sector Intelligence &amp; Peers</h3>
        <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
      </div>

      {state === "loading" && (
        <div style={{ padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5", background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14 }}>
          Loading peers…
        </div>
      )}
      {state === "none" && (
        <div style={{ padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5", background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14 }}>
          Peer comparison isn&apos;t available for this company.
        </div>
      )}

      {state === "ready" && data && (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 16, alignItems: "stretch" }}>
            <RotationCard />
            <div style={{
              background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14,
              padding: 20, flex: "1 1 420px", minWidth: 0,
            }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 18 }}>
                <div>
                  <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.6, color: "#8b95a5" }}>PEER COMPARISON</div>
                  <div style={{ fontSize: 12, color: "#6b7280", marginTop: 4 }}>
                    {data.group === "industry" ? "Industry" : "Sector"}: {data.groupName} · {data.rows.length - 1} largest peers
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                  <span style={{ fontSize: 12, color: "#8b95a5" }}>
                    Peer median {med === null ? "–" : short(metric, med)}
                  </span>
                  <MetricMenu value={metric} onChange={setMetric} />
                </div>
              </div>
              <BarChart rows={rows} metric={metric} median={med} />
            </div>
          </div>

          <div style={{ marginTop: 16, background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14, overflow: "clip" }}>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 760 }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid var(--color-surface-border)" }}>
                    <th style={{ ...th, textAlign: "left", padding: "14px 16px" }}>COMPANY</th>
                    {METRICS.map((m) => (
                      <th key={m.key} style={{ ...th, color: m.key === metric ? "var(--color-profit)" : "#9ca3af", cursor: "pointer" }}
                        onClick={() => setMetric(m.key)}>{m.table}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={r.symbol} style={{ borderBottom: "1px solid var(--color-surface-border)", background: i === 0 ? "rgba(16,185,129,0.06)" : "transparent" }}>
                      <td style={{ ...td, textAlign: "left", padding: "14px 16px", color: i === 0 ? "#fff" : "#d1d5db" }} title={r.name}>
                        <span style={{ display: "inline-flex", alignItems: "center" }}>
                          <Avatar name={r.name} self={i === 0} />
                          {r.symbol}
                        </span>
                      </td>
                      {METRICS.map((m) => {
                        const v = r[m.key];
                        const color = v === null ? "#6b7280" : m.key === "chg" ? (v < 0 ? "var(--color-loss)" : "var(--color-profit)") : "#f3f4f6";
                        return (
                          <td key={m.key} style={{ ...td, color }}>
                            {full(m.key, v)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  <tr>
                    <td style={{ ...td, textAlign: "left", padding: "14px 16px", color: "#f5a524", fontWeight: 600 }}>Peer median</td>
                    {METRICS.map((m) => {
                      const v = data.medians[m.key] ?? null;
                      return (
                        <td key={m.key} style={{ ...td, color: v === null ? "#6b7280" : "#f5a524" }}>
                          {v === null ? "–" : m.key === "mcap" ? nf0.format(v) : short(m.key, v)}
                        </td>
                      );
                    })}
                  </tr>
                </tbody>
              </table>
            </div>
            <div style={{ padding: "10px 16px 14px", fontSize: 11, color: "#6b7280", borderTop: "1px solid var(--color-surface-border)", lineHeight: 1.6 }}>
              Peers are the largest listed companies in the same {data.group} among the stocks tracked here, not a full market list.
              Market cap in ₹ crore (L = lakh crore). ROCE = operating profit ÷ (total assets − current liabilities) from the latest annual results;
              it is not shown for banks and others that do not report current liabilities. 1Y Chg is the price change over the last year.
              {data.asOf ? ` Updated ${data.asOf.slice(0, 10)}.` : ""}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
