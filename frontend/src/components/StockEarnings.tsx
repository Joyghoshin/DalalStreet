"use client";
import { useEffect, useMemo, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const FIRST_PAGE = 8;

interface Row {
  end: string;
  date: string;
  revenue: number | null;
  pat: number | null;
  revYoy: number | null;
  before: number | null;
  after: number | null;
  move: number | null;
}
interface Earnings {
  rows: Row[];
  avgMove: number | null;
  moves: number;
}

function num(n: unknown): number | null {
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function parse(raw: unknown): Earnings | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.available !== true || !Array.isArray(r.rows)) return null;
  const rows: Row[] = [];
  for (const x of r.rows) {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o.end !== "string" || typeof o.date !== "string" || Number.isNaN(Date.parse(o.date))) continue;
    rows.push({
      end: o.end, date: o.date, revenue: num(o.revenue), pat: num(o.pat), revYoy: num(o.rev_yoy),
      before: num(o.before), after: num(o.after), move: num(o.move),
    });
  }
  if (!rows.length) return null;
  rows.sort((a, b) => (a.date < b.date ? 1 : -1));
  return { rows, avgMove: num(r.avg_move), moves: num(r.moves) ?? 0 };
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function qLabel(end: string): string {
  const d = new Date(end + "T00:00:00Z");
  return `${MONTHS[d.getUTCMonth()]}'${String(d.getUTCFullYear() % 100).padStart(2, "0")}`;
}
function dateLabel(iso: string): string {
  const d = new Date(iso + "T00:00:00Z");
  return `${String(d.getUTCDate()).padStart(2, "0")} ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
const INT = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const PRICE = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function money(v: number | null): string {
  return v === null ? "–" : INT.format(Math.round(v));
}
function price(v: number | null): string {
  return v === null ? "–" : PRICE.format(v);
}
function signed(v: number | null): string {
  return v === null ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}%`;
}
function tone(v: number | null): string {
  return v === null || v === 0 ? "#9ca3af" : v > 0 ? "var(--color-profit)" : "var(--color-loss)";
}

export default function StockEarnings({ symbol }: { symbol: string }): React.JSX.Element {
  const [data, setData] = useState<Earnings | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "none">("loading");
  const [all, setAll] = useState(false);

  useEffect(() => {
    let alive = true;
    setState("loading");
    setData(null);
    setAll(false);
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/earnings`);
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

  const shown = useMemo(() => (data ? (all ? data.rows : data.rows.slice(0, FIRST_PAGE)) : []), [data, all]);

  const card: React.CSSProperties = {
    background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14,
  };
  const th: React.CSSProperties = {
    padding: "12px 14px", fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: "#8b95a5", textAlign: "right", whiteSpace: "nowrap",
    background: "var(--color-surface-card)",
  };
  const td: React.CSSProperties = {
    padding: "13px 14px", fontSize: 13, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", color: "#f3f4f6",
    borderTop: "1px solid var(--color-surface-border)",
  };

  return (
    <section aria-label="Earnings History" style={{ fontFamily: SANS }}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, margin: "32px 0 16px" }}>
        <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>Earnings History</h3>
        <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
      </div>

      {state === "loading" && <div style={{ ...card, padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5" }}>Loading earnings history…</div>}
      {state === "none" && (
        <div style={{ ...card, padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5" }}>
          Earnings history isn&apos;t available for this company yet.
        </div>
      )}

      {state === "ready" && data && (
        <>
          {data.avgMove !== null && data.moves > 0 && (
            <p style={{ margin: "0 0 14px", fontSize: 15, color: "#d1d5db" }}>
              {symbol} moved an average of <strong style={{ color: "#fff" }}>±{data.avgMove.toFixed(1)}%</strong> in the last {data.moves} result {data.moves === 1 ? "day" : "days"}.
            </p>
          )}
          <div style={{ ...card, padding: 8 }}>
            <div style={{ overflowX: "auto" }}>
              <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 760 }}>
                <thead>
                  <tr>
                    <th style={{ ...th, textAlign: "left" }}>QUARTER</th>
                    <th style={th}>DATE</th>
                    <th style={th}>REVENUE ₹ CR</th>
                    <th style={th}>PAT ₹ CR</th>
                    <th style={th}>REV YOY</th>
                    <th style={th}>CLOSE BEFORE</th>
                    <th style={th}>CLOSE AFTER</th>
                    <th style={th}>MOVE</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.date}>
                      <td style={{ ...td, textAlign: "left", color: "#9ca3af" }}>{qLabel(r.end)}</td>
                      <td style={{ ...td, fontWeight: 600 }}>{dateLabel(r.date)}</td>
                      <td style={td}>{money(r.revenue)}</td>
                      <td style={td}>{money(r.pat)}</td>
                      <td style={{ ...td, color: tone(r.revYoy) }}>{signed(r.revYoy)}</td>
                      <td style={td}>{price(r.before)}</td>
                      <td style={td}>{price(r.after)}</td>
                      <td style={{ ...td, color: tone(r.move) }}>{signed(r.move)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.rows.length > FIRST_PAGE && (
              <button
                type="button"
                onClick={() => setAll((v) => !v)}
                style={{
                  display: "block", margin: "6px auto 8px", padding: "8px 18px", fontSize: 13, fontWeight: 600, cursor: "pointer",
                  color: "var(--color-accent)", background: "transparent", border: "1px solid var(--color-surface-border)", borderRadius: 999,
                }}
              >
                {all ? "Show fewer" : `Show all ${data.rows.length} result days`}
              </button>
            )}
          </div>
          <div style={{ marginTop: 10, fontSize: 11, color: "#6b7280", lineHeight: 1.5 }}>
            Close before is the last close before the result date; close after is the next trading day&apos;s close, so a result released
            during or after market hours is covered either way. Result dates come from Yahoo and can differ by a day or two from the
            exchange filing. Revenue and profit are consolidated and shown for recent quarters only; older result days keep the price move.
          </div>
        </>
      )}
    </section>
  );
}
