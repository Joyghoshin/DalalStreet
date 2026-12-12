"use client";
import { useEffect, useMemo, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

type GroupKey = "promoters" | "fii" | "dii" | "public";
interface Quarter {
  end: string; // yyyy-mm-dd
  promoters: number | null;
  fii: number | null;
  dii: number | null;
  public: number | null;
}
interface Holder {
  name: string;
  category: string;
  pct: number;
}
interface Ownership {
  asOf: string | null;
  quarters: Quarter[]; // newest first
  holders: Holder[];
  labels: Partial<Record<GroupKey, string>>;
}

// Checked for the dark card. Public is a neutral grey on purpose: it is the "everyone else" slice.
// Every slice is also named in the legend and the table, so colour is never the only cue.
const GROUPS: { key: GroupKey; label: string; color: string }[] = [
  { key: "promoters", label: "Promoters", color: "#3fa564" },
  { key: "fii", label: "FII", color: "#4a8af0" },
  { key: "dii", label: "MF + DII", color: "#d9824a" },
  { key: "public", label: "Public + others", color: "#8b95a5" },
];

function isNum(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}
function pctOrNull(n: unknown): number | null {
  return isNum(n) && n >= 0 && n <= 100 ? n : null;
}

function parse(raw: unknown): Ownership | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.available !== true || !Array.isArray(r.quarters)) return null;
  const quarters: Quarter[] = [];
  for (const x of r.quarters) {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o.end !== "string" || Number.isNaN(Date.parse(o.end))) continue;
    quarters.push({
      end: o.end,
      promoters: pctOrNull(o.promoters),
      fii: pctOrNull(o.fii),
      dii: pctOrNull(o.dii),
      public: pctOrNull(o.public),
    });
  }
  quarters.sort((a, b) => (a.end < b.end ? 1 : -1));
  if (!quarters.length) return null;
  const holders: Holder[] = [];
  for (const x of Array.isArray(r.holders) ? r.holders : []) {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o.name !== "string" || !isNum(o.pct)) continue;
    holders.push({ name: o.name, category: typeof o.category === "string" ? o.category : "OTHER", pct: o.pct });
  }
  const labels: Partial<Record<GroupKey, string>> = {};
  if (r.labels && typeof r.labels === "object") {
    const l = r.labels as Record<string, unknown>;
    for (const k of ["dii", "public"] as const) {
      if (typeof l[k] === "string" && l[k] && (l[k] as string).length <= 24) labels[k] = l[k] as string;
    }
  }
  return { asOf: typeof r.as_of === "string" ? r.as_of : null, quarters, holders, labels };
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
function qLabel(end: string): string {
  const d = new Date(end + "T00:00:00Z");
  return `${MONTHS[d.getUTCMonth()]}'${String(d.getUTCFullYear() % 100).padStart(2, "0")}`;
}
const FULL_MONTHS = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
function qFull(end: string): string {
  const d = new Date(end + "T00:00:00Z");
  return `${FULL_MONTHS[d.getUTCMonth()]}\u2019${String(d.getUTCFullYear() % 100).padStart(2, "0")}`;
}
function fmt(v: number | null): string {
  return v === null ? "–" : `${v.toFixed(2)}%`;
}

const SIZE = 200;
const R = 70;
const STROKE = 28;
const C = 2 * Math.PI * R;

function Donut({ q, groups }: { q: Quarter; groups: typeof GROUPS }): React.JSX.Element {
  const parts = groups.map((g) => ({ ...g, v: q[g.key] ?? 0 }));
  const total = parts.reduce((s, p) => s + p.v, 0) || 1;
  let offset = 0;
  return (
    <svg viewBox={`0 0 ${SIZE} ${SIZE}`} width="100%" style={{ maxWidth: 210, display: "block" }} role="img"
      aria-label={`Shareholding at ${qFull(q.end)}: ${parts.map((p) => `${p.label} ${fmt(q[p.key])}`).join(", ")}`}>
      <g transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}>
        {parts.map((p) => {
          if (p.v <= 0) return null;
          const len = (p.v / total) * C;
          const dash = Math.max(len - 2, 0.5);
          const el = (
            <circle key={p.key} cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none" stroke={p.color} strokeWidth={STROKE}
              strokeDasharray={`${dash} ${C - dash}`} strokeDashoffset={-offset}>
              <title>{`${p.label}: ${fmt(p.v)}`}</title>
            </circle>
          );
          offset += len;
          return el;
        })}
      </g>
    </svg>
  );
}

const CATEGORY_COLOR: Record<string, string> = { PROMOTER: "#3fa564", FII: "#4a8af0", MF: "#d9824a", DII: "#d9824a", INSURANCE: "#d9824a" };

export default function StockOwnership({ symbol }: { symbol: string }): React.JSX.Element {
  const [data, setData] = useState<Ownership | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "none">("loading");

  useEffect(() => {
    let alive = true;
    setState("loading");
    setData(null);
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/ownership`);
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

  const latest = data?.quarters[0];
  const cols = useMemo(() => data?.quarters ?? [], [data]);
  const groups = useMemo(() => GROUPS.map((g) => ({ ...g, label: data?.labels[g.key] ?? g.label })), [data]);

  const card: React.CSSProperties = {
    background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14,
  };
  const eyebrow: React.CSSProperties = { fontSize: 11, fontWeight: 600, letterSpacing: 0.6, color: "#8b95a5" };

  return (
    <section aria-label="Ownership" style={{ fontFamily: SANS }}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, margin: "32px 0 16px" }}>
        <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>Ownership</h3>
        <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
      </div>

      {state === "loading" && <div style={{ ...card, padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5" }}>Loading ownership…</div>}
      {state === "none" && (
        <div style={{ ...card, padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5" }}>
          Shareholding data isn&apos;t available for this company yet.
        </div>
      )}

      {state === "ready" && data && latest && (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 16, alignItems: "stretch" }}>
            <div style={{ ...card, padding: 20, flex: "0 1 300px", minWidth: 240, display: "flex", flexDirection: "column", gap: 16 }}>
              <div style={eyebrow}>{qFull(latest.end)} QUARTER</div>
              <div style={{ display: "flex", justifyContent: "center" }}>
                <Donut q={latest} groups={groups} />
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {groups.map((g) => (
                  <div key={g.key} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 14 }}>
                    <span aria-hidden style={{ width: 12, height: 12, borderRadius: 3, background: g.color, flex: "none" }} />
                    <span style={{ color: "#d1d5db", flex: 1 }}>{g.label}</span>
                    <span style={{ fontWeight: 600, color: "#fff", fontVariantNumeric: "tabular-nums" }}>{fmt(latest[g.key])}</span>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ ...card, padding: 20, flex: "1 1 460px", minWidth: 0 }}>
              <div style={{ ...eyebrow, marginBottom: 14 }}>
                TREND · {cols.length} {cols.length === 1 ? "QUARTER" : "QUARTERS"}
              </div>
              <div style={{ overflowX: "auto", border: "1px solid var(--color-surface-border)", borderRadius: 10 }}>
                <table style={{ borderCollapse: "collapse", width: "100%", minWidth: Math.min(cols.length, 6) * 86 + 130 }}>
                  <thead>
                    <tr>
                      <th style={{
                        position: "sticky", left: 0, zIndex: 1, background: "var(--color-surface-card)", textAlign: "left",
                        padding: "12px 14px", fontSize: 12, fontWeight: 600, color: "#d1d5db", minWidth: 110,
                      }}>Category</th>
                      {cols.map((c) => (
                        <th key={c.end} style={{ padding: "12px 14px", fontSize: 12, fontWeight: 600, color: "#9ca3af", textAlign: "right", whiteSpace: "nowrap", background: "var(--color-surface-card)" }}>
                          {qLabel(c.end)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {groups.map((g) => (
                      <tr key={g.key}>
                        <td style={{
                          position: "sticky", left: 0, zIndex: 1, padding: "12px 14px", fontSize: 13, color: g.color, whiteSpace: "nowrap",
                          background: `color-mix(in srgb, ${g.color} 14%, var(--color-surface-card))`,
                        }}>{g.label}</td>
                        {cols.map((c) => (
                          <td key={c.end} style={{
                            padding: "12px 14px", fontSize: 13, textAlign: "right", whiteSpace: "nowrap", color: g.color,
                            fontVariantNumeric: "tabular-nums", background: `color-mix(in srgb, ${g.color} 10%, transparent)`,
                          }}>{fmt(c[g.key])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div style={{ marginTop: 12, fontSize: 11, color: "#6b7280" }}>All figures % of shares outstanding</div>
            </div>
          </div>

          {data.holders.length > 0 && (
            <div style={{ ...card, marginTop: 16, overflow: "clip" }}>
              <div style={{ ...eyebrow, padding: "16px 20px 10px" }}>NAMED HOLDERS ABOVE 1% · {qLabel(latest.end)}</div>
              {data.holders.map((h) => {
                const color = CATEGORY_COLOR[h.category] ?? "#9ca3af";
                return (
                  <div key={h.name} style={{
                    display: "flex", alignItems: "center", gap: 12, padding: "13px 20px", borderTop: "1px solid var(--color-surface-border)",
                  }}>
                    <div style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 600, color: "#f3f4f6", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={h.name}>
                      {h.name}
                    </div>
                    <span style={{
                      fontSize: 11, letterSpacing: 0.4, color, border: `1px solid ${color}`, borderRadius: 6, padding: "2px 8px",
                      whiteSpace: "nowrap", opacity: 0.95,
                    }}>{h.category}</span>
                    <div style={{ width: 70, textAlign: "right", fontSize: 14, fontWeight: 700, color: "#fff", fontVariantNumeric: "tabular-nums" }}>
                      {h.pct.toFixed(2)}%
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <div style={{ marginTop: 10, fontSize: 11, color: "#6b7280" }}>
            As filed by the company with the stock exchanges each quarter.{data.asOf ? ` Updated ${data.asOf.slice(0, 10)}.` : ""}
          </div>
        </>
      )}
    </section>
  );
}
