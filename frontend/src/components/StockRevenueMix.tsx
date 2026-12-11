"use client";
import { useEffect, useMemo, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

// Categorical colours, checked for the dark card: lightness band, contrast and colour-blind separation.
// The table repeats every name next to its colour, so colour is never the only cue.
const COLORS = ["#4a8af0", "#c98a1e", "#1fa88c", "#9a72e0", "#d9617c", "#6fa832", "#2aa5c9"];
const OTHER_COLOR = "#7b8494";

interface Segment {
  name: string;
  revenue: number;
  result: number | null;
}
interface Year {
  label: string;
  end: string | null;
  segments: Segment[];
}
interface Mix {
  asOf: string | null;
  years: Year[];
}
interface Slice extends Segment {
  color: string;
  share: number;
}

function isNum(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

function parse(raw: unknown): Mix | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.available !== true || !Array.isArray(r.years)) return null;
  const years: Year[] = [];
  for (const y of r.years) {
    const o = y as Record<string, unknown> | null;
    if (!o || typeof o.label !== "string" || !Array.isArray(o.segments)) continue;
    const segments: Segment[] = [];
    for (const s of o.segments) {
      const q = s as Record<string, unknown> | null;
      if (!q || typeof q.name !== "string" || !isNum(q.revenue) || q.revenue <= 0) continue;
      segments.push({ name: q.name, revenue: q.revenue, result: isNum(q.result) ? q.result : null });
    }
    if (segments.length) years.push({ label: o.label, end: typeof o.end === "string" ? o.end : null, segments });
  }
  return years.length ? { asOf: typeof r.as_of === "string" ? r.as_of : null, years } : null;
}

/** Largest segments first; anything past the seventh is folded into one "Other" slice. */
function toSlices(segments: Segment[]): Slice[] {
  const sorted = [...segments].sort((a, b) => b.revenue - a.revenue);
  const total = sorted.reduce((s, x) => s + x.revenue, 0);
  let shown = sorted;
  if (sorted.length > COLORS.length + 1) {
    const rest = sorted.slice(COLORS.length);
    const results = rest.map((x) => x.result);
    shown = [
      ...sorted.slice(0, COLORS.length),
      {
        name: `Other (${rest.length})`,
        revenue: rest.reduce((s, x) => s + x.revenue, 0),
        result: results.some((v) => v === null) ? null : results.reduce<number>((s, v) => s + (v as number), 0),
      },
    ];
  }
  return shown.map((s, i) => ({
    ...s,
    color: i < COLORS.length && !s.name.startsWith("Other (") ? COLORS[i] : OTHER_COLOR,
    share: total > 0 ? s.revenue / total : 0,
  }));
}

const nf0 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
function cr(v: number | null): string {
  return v === null ? "–" : v < 0 ? `−${nf0.format(Math.abs(v))}` : nf0.format(v);
}
function pct(v: number): string {
  const p = Math.round(v * 1000) / 10;
  return `${p === 0 ? "0.0" : p.toFixed(1)}%`;
}
function margin(s: Slice): { text: string; sign: number } {
  if (s.result === null || s.revenue <= 0) return { text: "–", sign: 0 };
  const m = Math.round((s.result / s.revenue) * 1000) / 10;
  return { text: `${m < 0 ? "−" : ""}${Math.abs(m).toFixed(1)}%`, sign: m };
}

const SIZE = 220;
const R = 78;
const STROKE = 30;
const C = 2 * Math.PI * R;
const GAP = 2; // px of card colour between slices

function Donut({ slices, total, label, active, onActive }: {
  slices: Slice[]; total: number; label: string; active: number | null; onActive: (i: number | null) => void;
}): React.JSX.Element {
  let offset = 0;
  const shownTotal = active !== null ? slices[active].revenue : total;
  const caption = active !== null ? slices[active].name : "All segments";
  return (
    <svg viewBox={`0 0 ${SIZE} ${SIZE}`} width="100%" style={{ maxWidth: 240, display: "block" }} role="img" aria-label={label}>
      <g transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}>
        {slices.map((s, i) => {
          const len = s.share * C;
          const dash = slices.length > 1 ? Math.max(len - GAP, 0.5) : len;
          const el = (
            <circle
              key={s.name}
              cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none"
              stroke={s.color}
              strokeWidth={active === i ? STROKE + 6 : STROKE}
              strokeDasharray={`${dash} ${C - dash}`}
              strokeDashoffset={-offset}
              opacity={active === null || active === i ? 1 : 0.45}
              onMouseEnter={() => onActive(i)}
              onMouseLeave={() => onActive(null)}
              style={{ transition: "opacity .12s, stroke-width .12s", cursor: "default" }}
            >
              <title>{`${s.name}: ₹${nf0.format(s.revenue)} Cr (${pct(s.share)})`}</title>
            </circle>
          );
          offset += len;
          return el;
        })}
      </g>
      <text x={SIZE / 2} y={SIZE / 2 - 4} textAnchor="middle" fontSize="19" fontWeight="700" fill="#fff">
        ₹{nf0.format(shownTotal)}
      </text>
      <text x={SIZE / 2} y={SIZE / 2 + 14} textAnchor="middle" fontSize="10.5" fill="#8b95a5">
        Cr · {caption.length > 18 ? caption.slice(0, 17) + "…" : caption}
      </text>
    </svg>
  );
}

export default function StockRevenueMix({ symbol }: { symbol: string }): React.JSX.Element | null {
  const [mix, setMix] = useState<Mix | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "none">("loading");
  const [fy, setFy] = useState<string>("");
  const [active, setActive] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    setState("loading");
    setMix(null);
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/segments`);
        const parsed = res.ok ? parse(await res.json()) : null;
        if (!alive) return;
        setMix(parsed);
        setFy(parsed ? parsed.years[0].label : "");
        setState(parsed ? "ready" : "none");
      } catch {
        if (alive) setState("none");
      }
    })();
    return () => {
      alive = false;
    };
  }, [symbol]);

  const year = mix?.years.find((y) => y.label === fy) ?? mix?.years[0];
  const slices = useMemo(() => (year ? toSlices(year.segments) : []), [year]);
  const total = slices.reduce((s, x) => s + x.revenue, 0);
  useEffect(() => setActive(null), [fy]);

  const th: React.CSSProperties = {
    padding: "10px 12px", fontSize: 11, fontWeight: 600, letterSpacing: 0.4, color: "#8b95a5",
    textAlign: "right", whiteSpace: "nowrap", borderBottom: "1px solid var(--color-surface-border)",
  };
  const td: React.CSSProperties = { padding: "11px 12px", fontSize: 13, textAlign: "right", color: "#e5e7eb", whiteSpace: "nowrap" };

  return (
    <section aria-label="Revenue Mix" style={{ fontFamily: SANS }}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, margin: "32px 0 16px" }}>
        <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>Revenue Mix</h3>
        <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
      </div>

      <div style={{ background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14, overflow: "clip" }}>
        {state === "loading" && <div style={{ padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5" }}>Loading revenue mix…</div>}
        {state === "none" && (
          <div style={{ padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5" }}>
            Segment data isn&apos;t available for this company.
          </div>
        )}
        {state === "ready" && year && (
          <>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 24, padding: 20, alignItems: "flex-start" }}>
              <div style={{ flex: "0 1 260px", minWidth: 200 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 12 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.6, color: "#8b95a5" }}>
                    BY SEGMENT · {year.label}
                  </div>
                  {mix!.years.length > 1 && (
                    <select
                      aria-label="Financial year"
                      value={year.label}
                      onChange={(e) => setFy(e.target.value)}
                      style={{
                        background: "var(--color-surface-card)", color: "#e5e7eb", fontSize: 12, padding: "4px 8px",
                        border: "1px solid var(--color-surface-border)", borderRadius: 8, fontFamily: SANS,
                      }}
                    >
                      {mix!.years.map((y) => (
                        <option key={y.label} value={y.label}>{y.label}</option>
                      ))}
                    </select>
                  )}
                </div>
                <div style={{ display: "flex", justifyContent: "center" }}>
                  <Donut slices={slices} total={total} label={`Revenue by segment, ${year.label}`} active={active} onActive={setActive} />
                </div>
              </div>

              <div style={{ flex: "1 1 380px", minWidth: 0 }}>
                <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.6, color: "#8b95a5", marginBottom: 8 }}>
                  SEGMENTS · {year.label}
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse" }}>
                    <thead>
                      <tr>
                        <th style={{ ...th, textAlign: "left" }}>Segment</th>
                        <th style={th}>Revenue ₹ Cr</th>
                        <th style={th}>Share</th>
                        <th style={th}>Result ₹ Cr</th>
                        <th style={th}>Result margin</th>
                      </tr>
                    </thead>
                    <tbody>
                      {slices.map((s, i) => {
                        const m = margin(s);
                        return (
                          <tr
                            key={s.name}
                            onMouseEnter={() => setActive(i)}
                            onMouseLeave={() => setActive(null)}
                            style={{ borderBottom: "1px solid var(--color-surface-border)", background: active === i ? "rgba(255,255,255,0.04)" : "transparent" }}
                          >
                            <td style={{ ...td, textAlign: "left", whiteSpace: "normal" }}>
                              <span aria-hidden style={{ display: "inline-block", width: 10, height: 10, borderRadius: 3, background: s.color, marginRight: 10 }} />
                              {s.name}
                            </td>
                            <td style={td}>{cr(s.revenue)}</td>
                            <td style={{ ...td, color: "#9ca3af" }}>{pct(s.share)}</td>
                            <td style={{ ...td, color: s.result === null ? "#6b7280" : s.result < 0 ? "var(--color-loss)" : "#e5e7eb" }}>{cr(s.result)}</td>
                            <td style={{ ...td, color: m.sign < 0 ? "var(--color-loss)" : m.sign > 0 ? "var(--color-profit)" : "#6b7280" }}>{m.text}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            <div style={{ padding: "10px 20px 14px", fontSize: 11, color: "#6b7280", borderTop: "1px solid var(--color-surface-border)" }}>
              Consolidated, as filed by the company, in ₹ crore. Segment revenue can include sales between segments, so the total may
              differ from reported revenue. Result is the segment profit the company reports; it is not the same as EBIT.
              {mix!.asOf ? ` Updated ${mix!.asOf}.` : ""} Source: BharatStock API.
            </div>
          </>
        )}
      </div>
    </section>
  );
}
