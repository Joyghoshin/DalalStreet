"use client";
import { Fragment, useEffect, useMemo, useState } from "react";
import { buildFinancialFaqs } from "./financialFaqs";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

type StatementKey = "income" | "balance" | "cashflow";
type Freq = "quarterly" | "annual";
type Style = "" | "total" | "sub" | "indent";

interface Period {
  label: string;
  end: string | null;
}
interface Row {
  id: string;
  label: string;
  style: Style;
  kind: "money" | "share";
  values: (number | null)[];
}
interface Statement {
  periods: Period[];
  rows: Row[];
  source: "yahoo" | "indianapi";
}
interface Financials {
  currency: string;
  unit: string;
  asOf: string | null;
  quarterly: Partial<Record<StatementKey, Statement>>;
  annual: Partial<Record<StatementKey, Statement>>;
}

const TABS: { key: StatementKey; label: string; full: string }[] = [
  { key: "income", label: "Profit & Loss", full: "profit and loss" },
  { key: "balance", label: "Balance Sheet", full: "balance sheet" },
  { key: "cashflow", label: "Cash flow", full: "cash flow" },
];

function isNum(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

function parseStatement(raw: unknown): Statement | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.periods) || !Array.isArray(r.rows) || r.periods.length === 0) return null;
  const periods: Period[] = [];
  for (const p of r.periods) {
    const o = p as Record<string, unknown> | null;
    if (!o || typeof o.label !== "string") return null;
    periods.push({ label: o.label, end: typeof o.end === "string" ? o.end : null });
  }
  const rows: Row[] = [];
  for (const x of r.rows) {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o.id !== "string" || typeof o.label !== "string" || !Array.isArray(o.values)) continue;
    if (o.values.length !== periods.length) continue;
    rows.push({
      id: o.id,
      label: o.label,
      style: o.style === "total" || o.style === "sub" || o.style === "indent" ? o.style : "",
      kind: o.kind === "share" ? "share" : "money",
      values: o.values.map((v) => (isNum(v) ? v : null)),
    });
  }
  return rows.length ? { periods, rows, source: r.source === "indianapi" ? "indianapi" : "yahoo" } : null;
}

function parseBlock(raw: unknown): Partial<Record<StatementKey, Statement>> {
  const out: Partial<Record<StatementKey, Statement>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const t of TABS) {
    const s = parseStatement((raw as Record<string, unknown>)[t.key]);
    if (s) out[t.key] = s;
  }
  return out;
}

function parse(body: unknown): Financials | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (b.available !== true || typeof b.unit !== "string" || typeof b.currency !== "string") return null;
  const quarterly = parseBlock(b.quarterly);
  const annual = parseBlock(b.annual);
  if (!Object.keys(quarterly).length && !Object.keys(annual).length) return null;
  return { currency: b.currency, unit: b.unit, asOf: typeof b.as_of === "string" ? b.as_of : null, quarterly, annual };
}

function fmt(v: number | null, kind: Row["kind"]): string {
  if (v === null) return "—";
  if (kind === "share") return v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v === 0) return "0";
  const dec = Math.abs(v) >= 100 ? 0 : 1;
  return v.toLocaleString("en-IN", { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function unitLabel(f: Financials): string {
  return f.unit === "Cr" ? "₹ CR" : f.unit.toUpperCase();
}

const NEWEST_BG = "color-mix(in srgb, var(--color-profit, #22c55e) 13%, transparent)";

function GraphIcon({ active }: { active: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden
      style={{ color: active ? "var(--color-accent)" : "#8b95a5" }}>
      <path d="M6 20V12M12 20V5M18 20v-9" />
    </svg>
  );
}

/** Bars for one row across all periods. Widths follow the container. */
function RowChart({ row, periods, unit }: { row: Row; periods: Period[]; unit: string }) {
  const vals = row.values.map((v) => v ?? 0);
  const max = Math.max(0, ...vals);
  const min = Math.min(0, ...vals);
  const span = max - min || 1;
  const zero = (max / span) * 100; // % from the top where zero sits
  const H = 150;
  return (
    <div style={{ padding: "14px 16px 10px", minWidth: 0 }}>
      <div style={{ fontSize: 12, color: "#9ca3af", marginBottom: 8 }}>
        {row.label}
        <span style={{ color: "#6b7280" }}> · {row.kind === "share" ? "per share" : unit}</span>
      </div>
      <div style={{ position: "relative", height: H, maxWidth: 760 }}>
        <div style={{ position: "absolute", left: 0, right: 0, top: `${zero}%`, height: 1, background: "var(--color-surface-border)" }} />
        {row.values.map((v, i) => {
          const n = row.values.length;
          const h = v === null ? 0 : (Math.abs(v) / span) * 100;
          const top = v !== null && v < 0 ? zero : zero - h;
          const label = fmt(v, row.kind);
          const neg = v !== null && v < 0;
          const isNewest = i === n - 1;
          const color = neg ? "var(--color-loss, #ef4444)" : "var(--color-accent)";
          return (
            <div key={i} title={`${periods[i].label}: ${label}`} style={{ position: "absolute", left: `${(i / n) * 100}%`, width: `${100 / n}%`, top: 0, bottom: 0 }}>
              {v !== null && (
                <>
                  <div style={{
                    position: "absolute", left: "50%", transform: "translateX(-50%)", width: "46%", maxWidth: 44,
                    top: `${top}%`, height: `${Math.max(h, 0.8)}%`, background: color, opacity: isNewest ? 1 : 0.6, borderRadius: neg ? "0 0 3px 3px" : "3px 3px 0 0",
                  }} />
                  <div style={{
                    position: "absolute", left: 0, right: 0, textAlign: "center", fontSize: 11, color: "#d1d5db", fontVariantNumeric: "tabular-nums",
                    ...(neg ? { top: `calc(${top + h}% + 3px)` } : { bottom: `calc(${100 - top}% + 3px)` }),
                  }}>{label}</div>
                </>
              )}
            </div>
          );
        })}
      </div>
      <div style={{ display: "flex", maxWidth: 760, marginTop: 6 }}>
        {periods.map((p, i) => (
          <div key={i} style={{ flex: 1, textAlign: "center", fontSize: 11, color: "#8b95a5" }}>{p.label}</div>
        ))}
      </div>
    </div>
  );
}

export default function StockFinancials({ symbol, name }: { symbol: string; name?: string }): React.JSX.Element {
  const [loaded, setLoaded] = useState<{ symbol: string; data: Financials | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [tab, setTab] = useState<StatementKey>("income");
  const [freq, setFreq] = useState<Freq>("quarterly");
  const [open, setOpen] = useState<string | null>(null);
  const [faqOpen, setFaqOpen] = useState<Record<number, boolean>>({ 0: true });

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setOpen(null);
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/financials`);
        if (!res.ok) throw new Error(`Could not load the financials (${res.status})`);
        const data = parse(await res.json());
        if (!cancelled) setLoaded({ symbol, data });
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not load the financials");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol, reload]);

  // Only ever show the numbers that belong to the symbol on screen.
  const fin = loaded && loaded.symbol === symbol ? loaded.data : null;
  const loading = !(loaded && loaded.symbol === symbol) && !error;
  const stmt = fin ? fin[freq][tab] : undefined;
  const faqs = useMemo(
    () =>
      fin
        ? buildFinancialFaqs(name || symbol, {
            unit: fin.unit,
            quarterly: { income: fin.quarterly.income },
            annual: { income: fin.annual.income, balance: fin.annual.balance, cashflow: fin.annual.cashflow },
          })
        : [],
    [fin, name, symbol],
  );

  // A row that was open belongs to one statement; close it when the view changes.
  useEffect(() => {
    setOpen(null);
  }, [tab, freq]);

  const seg = (active: boolean, disabled = false): React.CSSProperties => ({
    padding: "5px 12px", borderRadius: 6, border: "none", fontSize: 12, fontWeight: 600, fontFamily: SANS,
    cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.45 : 1,
    background: active ? "var(--color-surface-border)" : "transparent", color: active ? "#fff" : "#9ca3af",
  });
  const group: React.CSSProperties = {
    display: "flex", gap: 2, padding: 3, borderRadius: 8,
    background: "var(--color-surface-card)", border: "1px solid var(--color-surface-border)",
  };

  const tabLabel = TABS.find((t) => t.key === tab)?.full ?? "";
  const other: Freq = freq === "quarterly" ? "annual" : "quarterly";
  const otherHas = !!fin && !!fin[other][tab];
  const stickyCell: React.CSSProperties = { position: "sticky", left: 0, zIndex: 1, background: "var(--color-surface-elevated)" };

  return (
    <section aria-label="Financials" style={{ fontFamily: SANS }}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, margin: "32px 0 16px" }}>
        <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>Financials</h3>
        <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <div role="tablist" aria-label="Financial statements" style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {TABS.map((t) => {
            const active = tab === t.key;
            return (
              <button key={t.key} role="tab" aria-selected={active} onClick={() => setTab(t.key)}
                style={{
                  padding: "6px 12px", border: "none", background: "transparent", cursor: "pointer", fontFamily: SANS,
                  fontSize: 13, fontWeight: active ? 700 : 500, color: active ? "#fff" : "#9ca3af",
                  borderBottom: `2px solid ${active ? "var(--color-profit, #22c55e)" : "transparent"}`,
                }}>
                {t.label}
              </button>
            );
          })}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <div role="group" aria-label="Period" style={group}>
            <button aria-pressed={freq === "quarterly"} onClick={() => setFreq("quarterly")} style={seg(freq === "quarterly")}>Quarterly</button>
            <button aria-pressed={freq === "annual"} onClick={() => setFreq("annual")} style={seg(freq === "annual")}>Annual</button>
          </div>
          <div role="group" aria-label="Basis" style={group}>
            <button aria-pressed onClick={() => undefined} style={seg(true)}>Consolidated</button>
            <button disabled aria-pressed={false} title="Standalone figures are not available from our data source" style={seg(false, true)}>Standalone</button>
          </div>
        </div>
      </div>

      <div style={{ background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14, overflow: "clip" }}>
        {loading && <div style={{ padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5" }}>Loading financials…</div>}

        {error && !fin && (
          <div style={{ padding: 32, textAlign: "center" }}>
            <div style={{ color: "#f87171", fontSize: 13, marginBottom: 12 }}>{error}</div>
            <button onClick={() => setReload((k) => k + 1)}
              style={{ padding: "8px 16px", borderRadius: 8, border: "none", background: "var(--color-accent)", color: "#fff", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: SANS }}>
              Retry
            </button>
          </div>
        )}

        {!loading && !error && !fin && (
          <div style={{ padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5", lineHeight: 1.6 }}>
            Financial statements are not available for this stock yet. They are refreshed once a day.
          </div>
        )}

        {fin && !stmt && (
          <div style={{ padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5", lineHeight: 1.6 }}>
            {freq === "quarterly" ? "Quarterly" : "Annual"} {tabLabel} is not available for this stock.
            {otherHas && (
              <>
                {" "}
                <button onClick={() => setFreq(other)}
                  style={{ background: "none", border: "none", padding: 0, color: "var(--color-accent)", cursor: "pointer", fontSize: 13, fontFamily: SANS, textDecoration: "underline" }}>
                  Show {other} instead
                </button>
              </>
            )}
          </div>
        )}

        {fin && stmt && (
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, fontVariantNumeric: "tabular-nums" }}>
              <thead>
                <tr style={{ color: "#8b95a5", fontSize: 11.5 }}>
                  <th style={{ ...stickyCell, textAlign: "left", padding: "12px 12px 12px 14px", fontWeight: 600, minWidth: 190, borderBottom: "1px solid var(--color-surface-border)" }}>
                    {unitLabel(fin)}
                  </th>
                  <th style={{ padding: "12px 6px", fontWeight: 600, width: 52, borderBottom: "1px solid var(--color-surface-border)" }}>Graph</th>
                  {stmt.periods.map((p, i) => (
                    <th key={p.label + i} style={{
                      textAlign: "right", padding: "12px 14px", fontWeight: 600, whiteSpace: "nowrap", minWidth: 84,
                      borderBottom: "1px solid var(--color-surface-border)", background: i === stmt.periods.length - 1 ? NEWEST_BG : undefined,
                    }}>{p.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {stmt.rows.map((row) => {
                  const bold = row.style === "total" || row.style === "sub";
                  const isOpen = open === row.id;
                  const rowBorder = "1px solid color-mix(in srgb, var(--color-surface-border) 60%, transparent)";
                  return (
                    <Fragment key={row.id}>
                      <tr style={{ color: row.style === "indent" ? "#cbd5e1" : "#fff", fontWeight: bold ? 700 : 500 }}>
                        <td style={{ ...stickyCell, padding: "9px 12px 9px " + (row.style === "indent" ? "26px" : "14px"), borderBottom: rowBorder, lineHeight: 1.35 }}>
                          {row.label}
                        </td>
                        <td style={{ textAlign: "center", padding: "4px 6px", borderBottom: rowBorder }}>
                          <button aria-label={`${isOpen ? "Hide" : "Show"} chart for ${row.label}`} aria-expanded={isOpen}
                            onClick={() => setOpen(isOpen ? null : row.id)}
                            style={{ background: isOpen ? "color-mix(in srgb, var(--color-accent) 18%, transparent)" : "transparent", border: "none", borderRadius: 6, padding: 5, cursor: "pointer", lineHeight: 0 }}>
                            <GraphIcon active={isOpen} />
                          </button>
                        </td>
                        {row.values.map((v, i) => (
                          <td key={i} style={{ textAlign: "right", padding: "9px 14px", borderBottom: rowBorder, whiteSpace: "nowrap", background: i === row.values.length - 1 ? NEWEST_BG : undefined }}>
                            {fmt(v, row.kind)}
                          </td>
                        ))}
                      </tr>
                      {isOpen && (
                        <tr>
                          <td colSpan={stmt.periods.length + 2} style={{ padding: 0, borderBottom: rowBorder, background: "var(--color-surface-card)" }}>
                            <div style={{ position: "sticky", left: 0, width: "min(100%, 100vw)" }}>
                              <RowChart row={row} periods={stmt.periods} unit={unitLabel(fin)} />
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {fin && stmt && (
        <div style={{ marginTop: 10, fontSize: 12, color: "#6b7280", lineHeight: 1.6 }}>
          Consolidated · figures in {fin.unit === "Cr" ? "₹ crore" : `${fin.unit.replace(" Mn", "")} million`} except per-share values
          {fin.currency !== "INR" && <> · this company reports in {fin.currency}</>}
          {" "}· source {stmt.source === "indianapi" ? "indianapi.in" : "Yahoo Finance"}{fin.asOf && <> · updated {new Date(fin.asOf).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</>}
        </div>
      )}

      {faqs.length > 0 && (
        <div style={{ marginTop: 20, background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14, padding: "18px 24px 8px" }}>
          <div style={{ fontSize: 13, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "#9ca3af", paddingBottom: 12, marginBottom: 4 }}>
            FAQs · Financials
          </div>
          {faqs.map((f, i) => {
            const isOpen = !!faqOpen[i];
            return (
              <div key={f.q} style={{ borderTop: "1px solid var(--color-surface-border)" }}>
                <button type="button" aria-expanded={isOpen} onClick={() => setFaqOpen((s) => ({ ...s, [i]: !s[i] }))}
                  style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, padding: "14px 0", background: "none", border: "none", cursor: "pointer", fontFamily: SANS, fontSize: 15, fontWeight: 600, color: "#f3f4f6", textAlign: "left" }}>
                  <span>{f.q}</span>
                  <span aria-hidden style={{ color: "#8b95a5", fontSize: 18, lineHeight: 1, flexShrink: 0 }}>{isOpen ? "–" : "+"}</span>
                </button>
                {isOpen && <div style={{ padding: "0 32px 16px 0", fontSize: 14, lineHeight: 1.6, color: "#9ca3af" }}>{f.a}</div>}
              </div>
            );
          })}
          <div style={{ padding: "4px 0 14px", fontSize: 12, color: "#6b7280", borderTop: "1px solid var(--color-surface-border)" }}>
            Answers are worked out from the statements above and describe past results only.
          </div>
        </div>
      )}
    </section>
  );
}
