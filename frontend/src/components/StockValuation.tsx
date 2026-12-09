"use client";
import { useEffect, useRef, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

type SeriesKey = "pe" | "pb" | "ps";

export interface ValuationInput {
  symbol: string;
  company_name?: string;
  sector?: string;
  price?: number;
  marketCap?: number;
  trailingPE?: number;
  priceToBook?: number;
}

interface Medians {
  pe?: number;
  pb?: number;
  ps?: number;
  evs?: number;
  n?: number;
}

interface ValData {
  symbol: string;
  months: string[];
  series: Partial<Record<SeriesKey, (number | null)[]>>;
  sector: string | null;
  medians: Medians;
  extras: Record<string, number>;
}

interface Stats {
  n: number;
  min: number;
  max: number;
  median: number;
  mean: number;
  sd: number;
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

const MIN_STATS_POINTS = 6;

/** Median, mean and standard deviation of the real values. Needs at least 6 of them. */
function statsOf(values: (number | null)[] | undefined): Stats | null {
  if (!values) return null;
  const v = values.filter(isNum);
  if (v.length < MIN_STATS_POINTS) return null;
  const sorted = [...v].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / v.length);
  return { n: v.length, min: sorted[0], max: sorted[sorted.length - 1], median, mean, sd };
}

const x1 = (n: number) => `${n.toLocaleString("en-IN", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}×`;
const money = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const crore = (n: number) => `₹${(n / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`;

function monthLabel(m: string | undefined): string {
  if (!m || !/^\d{4}-\d{2}$/.test(m)) return "";
  const d = new Date(`${m}-01T00:00:00`);
  return Number.isNaN(d.getTime()) ? m : d.toLocaleDateString("en-IN", { month: "short", year: "2-digit" });
}

/** "close to", "12% above" or "30% below" a reference value. */
function compare(now: number, ref: number): string {
  const diff = (now / ref - 1) * 100;
  if (Math.abs(diff) < 5) return "close to";
  return `${Math.abs(diff).toFixed(0)}% ${diff > 0 ? "above" : "below"}`;
}

// ---------------------------------------------------------------------------------------------
// Reverse DCF: which steady revenue growth does today's price add up to?
// Deliberately simple and fully shown to the reader. It is a calculation, not a target.
// ---------------------------------------------------------------------------------------------
const DCF_YEARS = 8;
const DISCOUNT_RATE = 0.13;
const TERMINAL_GROWTH = 0.05;
const FCF_OF_EBITDA = 0.55; // roughly what is left after about 25% tax and the reinvestment growth needs
const SOLVE_LOW = -0.2;
const SOLVE_HIGH = 1.0;
const SLIDER_MAX = 50; // percent

interface DcfInputs {
  revenue: number;
  margin: number;
  shares: number;
  debt: number;
  cash: number;
  price: number;
}

function valuePerShare(g: number, i: DcfInputs): number {
  let pv = 0;
  let fcf = 0;
  for (let t = 1; t <= DCF_YEARS; t++) {
    fcf = i.revenue * Math.pow(1 + g, t) * i.margin * FCF_OF_EBITDA;
    pv += fcf / Math.pow(1 + DISCOUNT_RATE, t);
  }
  const terminal = (fcf * (1 + TERMINAL_GROWTH)) / (DISCOUNT_RATE - TERMINAL_GROWTH) / Math.pow(1 + DISCOUNT_RATE, DCF_YEARS);
  return (pv + terminal - i.debt + i.cash) / i.shares;
}

/** The growth rate whose value per share equals the price, or a bound when none fits. */
function impliedGrowth(i: DcfInputs): { g: number; bound: "low" | "high" | null } {
  if (valuePerShare(SOLVE_LOW, i) >= i.price) return { g: SOLVE_LOW, bound: "low" };
  if (valuePerShare(SOLVE_HIGH, i) <= i.price) return { g: SOLVE_HIGH, bound: "high" };
  let lo = SOLVE_LOW;
  let hi = SOLVE_HIGH;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (valuePerShare(mid, i) < i.price) lo = mid;
    else hi = mid;
  }
  return { g: (lo + hi) / 2, bound: null };
}

function buildDcf(
  price: number | undefined,
  marketCap: number | undefined,
  sector: string | undefined | null,
  extras: Record<string, number>,
): DcfInputs | "financial" | null {
  if (sector && /financial/i.test(sector)) return "financial";
  const revenue = extras.totalRevenue;
  // Yahoo sometimes leaves the share count out of a day's data; market cap over price is the same number.
  let shares: number | undefined = extras.sharesOutstanding;
  if (!isNum(shares) && isNum(marketCap) && isNum(price) && price > 0) shares = marketCap / price;
  const debt = extras.totalDebt;
  const cash = extras.totalCash;
  let margin = extras.ebitdaMargins;
  if (!isNum(margin) && isNum(extras.ebitda) && isNum(revenue) && revenue > 0) margin = extras.ebitda / revenue;
  if (!isNum(price) || price <= 0) return null;
  if (!isNum(revenue) || revenue <= 0 || !isNum(shares) || shares <= 0) return null;
  if (!isNum(debt) || !isNum(cash) || !isNum(margin)) return null;
  return { revenue, margin: Math.min(0.45, Math.max(0.05, margin)), shares, debt, cash, price };
}

// ---------------------------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------------------------
const CARD: React.CSSProperties = {
  background: "var(--color-surface-elevated)",
  border: "1px solid var(--color-surface-border)",
  borderRadius: 14,
  padding: "18px 22px",
  minWidth: 0,
};

const CAPS: React.CSSProperties = {
  fontSize: 12, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "#9ca3af",
};

function BandChart({ months, values, stats, label }: { months: string[]; values: (number | null)[]; stats: Stats; label: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const n = values.length;
  const real = values.filter(isNum);
  const upper = stats.mean + stats.sd;
  const lower = Math.max(0, stats.mean - stats.sd);
  const lo0 = Math.min(Math.min(...real), lower);
  const hi0 = Math.max(Math.max(...real), upper);
  const pad = (hi0 - lo0) * 0.1 || 1;
  const lo = lo0 - pad;
  const hi = hi0 + pad;
  const xOf = (i: number) => (n === 1 ? 50 : (i / (n - 1)) * 100);
  const yOf = (v: number) => ((hi - v) / (hi - lo)) * 100;

  let path = "";
  let pen = false;
  values.forEach((v, i) => {
    if (!isNum(v)) {
      pen = false;
      return;
    }
    path += `${pen ? "L" : "M"}${xOf(i).toFixed(3)} ${yOf(v).toFixed(3)} `;
    pen = true;
  });

  let lastIdx = -1;
  values.forEach((v, i) => {
    if (isNum(v)) lastIdx = i;
  });

  const wrapRef = useRef<HTMLDivElement>(null);
  const onMove = (e: React.MouseEvent) => {
    const el = wrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const target = Math.round(((e.clientX - rect.left) / rect.width) * (n - 1));
    let best: number | null = null;
    for (let d = 0; d < n; d++) {
      for (const j of [target - d, target + d]) {
        if (j >= 0 && j < n && isNum(values[j])) {
          best = j;
          break;
        }
      }
      if (best !== null) break;
    }
    setHover(best);
  };

  const GUTTER = 64;
  const PLOT_H = 140;
  const hv = hover !== null && isNum(values[hover]) ? (values[hover] as number) : null;
  const medianY = yOf(stats.median);
  const showMedianLabel = Math.abs(medianY - yOf(upper)) > 14 && Math.abs(medianY - yOf(lower)) > 14;
  const tag = (y: number, text: string, color: string) => (
    <div
      style={{
        position: "absolute", left: 6, top: `${y}%`, transform: "translateY(-50%)",
        fontSize: 11, color, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums",
      }}
    >
      {text}
    </div>
  );

  return (
    <div>
      <div style={{ display: "flex", alignItems: "stretch" }}>
        <div
          ref={wrapRef}
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
          role="img"
          aria-label={`${label} by month, latest ${x1(real[real.length - 1])}, median ${x1(stats.median)}`}
          style={{ position: "relative", flex: 1, height: PLOT_H, minWidth: 0, cursor: "crosshair" }}
        >
          <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" style={{ position: "absolute", inset: 0, display: "block" }}>
            <rect x={0} y={yOf(upper)} width={100} height={Math.max(0, yOf(lower) - yOf(upper))} fill="rgba(148,163,184,0.14)" />
            <line x1={0} x2={100} y1={medianY} y2={medianY} stroke="#6b7280" strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
            <path d={path} fill="none" stroke="#f3f4f6" strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </svg>
          {lastIdx >= 0 && (
            <div
              style={{
                position: "absolute", left: `${xOf(lastIdx)}%`, top: `${yOf(values[lastIdx] as number)}%`,
                width: 9, height: 9, marginLeft: -4.5, marginTop: -4.5, borderRadius: "50%",
                background: "var(--color-profit)", border: "2px solid var(--color-surface-elevated)", boxSizing: "content-box",
              }}
            />
          )}
          {hv !== null && hover !== null && (
            <>
              <div style={{ position: "absolute", left: `${xOf(hover)}%`, top: 0, bottom: 0, width: 1, background: "rgba(255,255,255,0.25)" }} />
              <div
                style={{
                  position: "absolute", left: `${xOf(hover)}%`, top: `${yOf(hv)}%`, width: 8, height: 8, marginLeft: -4, marginTop: -4,
                  borderRadius: "50%", background: "#f3f4f6", border: "2px solid var(--color-surface-elevated)", boxSizing: "content-box",
                }}
              />
              <div
                style={{
                  position: "absolute", top: 4, pointerEvents: "none",
                  ...(xOf(hover) > 55 ? { right: `${100 - xOf(hover) + 2}%` } : { left: `${xOf(hover) + 2}%` }),
                  background: "var(--color-surface-card)", border: "1px solid var(--color-surface-border)", borderRadius: 8,
                  padding: "4px 8px", fontSize: 12, color: "#f3f4f6", whiteSpace: "nowrap",
                }}
              >
                <span style={{ color: "#9ca3af" }}>{monthLabel(months[hover])} · </span>
                {x1(hv)}
              </div>
            </>
          )}
        </div>
        <div style={{ position: "relative", width: GUTTER, height: PLOT_H, flexShrink: 0 }}>
          {tag(yOf(upper), `+1σ ${x1(upper).replace("×", "")}`, "#8b95a5")}
          {showMedianLabel && tag(medianY, `median ${x1(stats.median).replace("×", "")}`, "#6b7280")}
          {tag(yOf(lower), `−1σ ${x1(lower).replace("×", "")}`, "#8b95a5")}
        </div>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6, paddingRight: GUTTER, fontSize: 11, color: "#6b7280" }}>
        <span>{monthLabel(months[0])}</span>
        <span>{monthLabel(months[Math.floor((n - 1) / 2)])}</span>
        <span>{monthLabel(months[n - 1])}</span>
      </div>
    </div>
  );
}

interface Row {
  label: string;
  now: number | null;
  own: number | null;
  sector: number | null;
}

function MultiplesTable({ rows, sectorName }: { rows: Row[]; sectorName: string | null }) {
  const cell = (v: number | null, strong = false): React.ReactNode =>
    isNum(v) ? (
      <span style={{ color: strong ? "#fff" : "#d1d5db", fontWeight: strong ? 700 : 500 }}>{x1(v)}</span>
    ) : (
      <span style={{ color: "#6b7280" }}>—</span>
    );
  const head: React.CSSProperties = { ...CAPS, fontSize: 11, textAlign: "right", padding: "8px 0" };
  return (
    <table style={{ width: "100%", borderCollapse: "collapse", fontVariantNumeric: "tabular-nums", fontSize: 14 }}>
      <thead>
        <tr>
          <th style={{ ...head, textAlign: "left" }} />
          <th style={head}>Now</th>
          <th style={head}>Own median*</th>
          <th style={head} title={sectorName ? `Median of the tracked ${sectorName} stocks` : undefined}>Sector</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label} style={{ borderTop: "1px solid var(--color-surface-border)" }}>
            <td style={{ padding: "11px 0", color: "#d1d5db", fontWeight: 600 }}>{r.label}</td>
            <td style={{ padding: "11px 0", textAlign: "right" }}>{cell(r.now, true)}</td>
            <td style={{ padding: "11px 0", textAlign: "right" }}>{cell(r.own)}</td>
            <td style={{ padding: "11px 0", textAlign: "right" }}>{cell(r.sector)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ReverseDcf({ dcf, extras }: { dcf: DcfInputs; extras: Record<string, number> }) {
  const implied = impliedGrowth(dcf);
  const start = Math.min(SLIDER_MAX, Math.max(0, Math.round(implied.g * 10000) / 100));
  const [pct, setPct] = useState<number>(start);
  const fair = valuePerShare(pct / 100, dcf);
  const diff = (fair / dcf.price - 1) * 100;
  const up = diff >= 0;
  const level = Math.abs(diff) < 0.05;
  const fill = (pct / SLIDER_MAX) * 100;
  const impliedText = `${(implied.g * 100).toFixed(1)}%`;

  let headline: string;
  if (implied.bound === "high") {
    headline = `At ${money(dcf.price)}, the price needs more than ${(SOLVE_HIGH * 100).toFixed(0)}% a year of revenue growth over ${DCF_YEARS} years under these assumptions.`;
  } else if (implied.bound === "low") {
    headline = `At ${money(dcf.price)}, the price is below what even a ${Math.abs(SOLVE_LOW * 100).toFixed(0)}% yearly revenue decline would give under these assumptions.`;
  } else {
    headline = `At ${money(dcf.price)}, the market is pricing in ~${impliedText} revenue CAGR over ${DCF_YEARS} years.`;
  }
  const offScale = implied.bound === null && (implied.g * 100 > SLIDER_MAX || implied.g < 0);
  const latestGrowth = extras.revenueGrowth;

  return (
    <div style={CARD}>
      <style>{`
        .dsv-range{-webkit-appearance:none;appearance:none;width:100%;height:6px;border-radius:3px;outline:none;cursor:pointer;margin:0}
        .dsv-range::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:18px;height:18px;border-radius:50%;background:#22c55e;border:2px solid #0b1210;cursor:grab}
        .dsv-range::-moz-range-thumb{width:14px;height:14px;border-radius:50%;background:#22c55e;border:2px solid #0b1210;cursor:grab}
      `}</style>
      <div style={{ ...CAPS, color: "var(--color-profit)", marginBottom: 14 }}>What the price implies · Reverse DCF</div>
      <div style={{ fontSize: 14, color: "#d1d5db", lineHeight: 1.5, paddingBottom: 14, borderBottom: "1px solid var(--color-surface-border)" }}>
        {headline}
        {offScale && <span style={{ color: "#8b95a5" }}> (That is outside the slider&apos;s 0–{SLIDER_MAX}% range.)</span>}
      </div>

      <div style={{ marginTop: 14, display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12, fontSize: 13, color: "#9ca3af" }}>
        <span>CAGR assumption · drag to simulate</span>
        <span style={{ fontSize: 15, fontWeight: 700, color: "#fff", fontVariantNumeric: "tabular-nums" }}>{pct.toFixed(2)}%</span>
      </div>
      <div style={{ marginTop: 10 }}>
        <input
          className="dsv-range"
          type="range"
          min={0}
          max={SLIDER_MAX}
          step={0.25}
          value={pct}
          aria-label="Revenue growth per year"
          onChange={(e) => setPct(Number(e.target.value))}
          style={{ background: `linear-gradient(90deg, #22c55e ${fill}%, #4b5563 ${fill}%)` }}
        />
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#6b7280", marginTop: 6 }}>
          <span>0%</span>
          <span>{SLIDER_MAX}%</span>
        </div>
      </div>

      <div style={{ marginTop: 14, display: "flex", flexWrap: "wrap", gap: "14px 36px", alignItems: "flex-end" }}>
        <div>
          <div style={{ ...CAPS, fontSize: 11, marginBottom: 6 }}>Implied value per share</div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 30, fontWeight: 700, color: "#fff", fontVariantNumeric: "tabular-nums", lineHeight: 1.1 }}>{money(fair)}</span>
            <span style={{ fontSize: 12, color: "var(--color-profit)" }}>at {pct.toFixed(2)}% CAGR</span>
          </div>
        </div>
        <div>
          <div style={{ ...CAPS, fontSize: 11, marginBottom: 6 }}>Current price</div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
            <span style={{ fontSize: 30, fontWeight: 700, color: "#fff", fontVariantNumeric: "tabular-nums", lineHeight: 1.1 }}>{money(dcf.price)}</span>
            <span
              style={{
                fontSize: 12, fontWeight: 600, whiteSpace: "nowrap",
                color: level ? "#9ca3af" : up ? "var(--color-profit)" : "var(--color-loss)",
              }}
            >
              {level ? "value ≈ price" : `${up ? "▲" : "▼"} ${Math.abs(diff).toFixed(1)}% value vs price`}
            </span>
          </div>
        </div>
      </div>

      {isNum(latestGrowth) && (
        <div style={{ marginTop: 12, fontSize: 12, color: "#8b95a5" }}>
          For context, the latest reported year-on-year revenue growth is {(latestGrowth * 100).toFixed(1)}%.
        </div>
      )}
      <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--color-surface-border)", fontSize: 12, lineHeight: 1.6, color: "#8b95a5" }}>
        Assumptions: discount rate {(DISCOUNT_RATE * 100).toFixed(0)}% · EBITDA margin {(dcf.margin * 100).toFixed(1)}% held flat · terminal growth{" "}
        {(TERMINAL_GROWTH * 100).toFixed(0)}% · free cash flow {(FCF_OF_EBITDA * 100).toFixed(0)}% of EBITDA · latest 12-month revenue {crore(dcf.revenue)}.
        A calculation, not a target.
      </div>
    </div>
  );
}

interface Faq {
  q: string;
  a: string;
}

function ValuationFaqs({ faqs }: { faqs: Faq[] }) {
  const [open, setOpen] = useState<Record<number, boolean>>({ 0: true });
  if (faqs.length === 0) return null;
  return (
    <div style={{ ...CARD, padding: "18px 24px 8px" }}>
      <div style={{ ...CAPS, paddingBottom: 12, marginBottom: 4 }}>FAQs · Valuation</div>
      {faqs.map((f, i) => {
        const isOpen = !!open[i];
        return (
          <div key={f.q} style={{ borderTop: "1px solid var(--color-surface-border)" }}>
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => setOpen((s) => ({ ...s, [i]: !s[i] }))}
              style={{
                width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16,
                padding: "14px 0", background: "none", border: "none", cursor: "pointer",
                fontFamily: SANS, fontSize: 15, fontWeight: 600, color: "#f3f4f6", textAlign: "left",
              }}
            >
              <span>{f.q}</span>
              <span aria-hidden style={{ color: "#8b95a5", fontSize: 18, lineHeight: 1, flexShrink: 0 }}>{isOpen ? "–" : "+"}</span>
            </button>
            {isOpen && <div style={{ padding: "0 32px 16px 0", fontSize: 14, lineHeight: 1.6, color: "#9ca3af" }}>{f.a}</div>}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Section
// ---------------------------------------------------------------------------------------------
function parseNumberList(raw: unknown): (number | null)[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.map((v) => (isNum(v) ? v : null));
}

export default function StockValuation({ overview }: { overview: ValuationInput }): React.JSX.Element {
  const symbol = overview.symbol;
  const [data, setData] = useState<ValData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/metric-history`);
        if (!res.ok) throw new Error("no data");
        const body = await res.json();
        const val = body && typeof body.valuation === "object" && body.valuation ? body.valuation : {};
        const months: string[] = Array.isArray(val.months) ? val.months.filter((m: unknown) => typeof m === "string") : [];
        const series: ValData["series"] = {};
        for (const key of ["pe", "pb", "ps"] as SeriesKey[]) {
          const list = parseNumberList(val[key]);
          if (list && months.length > 0 && list.length === months.length) series[key] = list;
        }
        const med = body && typeof body.sector_medians === "object" && body.sector_medians ? body.sector_medians : {};
        const medians: Medians = {};
        for (const key of ["pe", "pb", "ps", "evs"] as const) if (isNum(med[key]) && med[key] > 0) medians[key] = med[key];
        if (isNum(med.n) && med.n > 0) medians.n = med.n;
        const extras: Record<string, number> = {};
        if (body && typeof body.extras === "object" && body.extras) {
          for (const [k, v] of Object.entries(body.extras)) if (isNum(v)) extras[k] = v;
        }
        const sector = typeof body?.sector === "string" && body.sector ? body.sector : null;
        if (!cancelled) setData({ symbol, months, series, sector, medians, extras });
      } catch {
        if (!cancelled) setData({ symbol, months: [], series: {}, sector: null, medians: {}, extras: {} });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol]);

  const heading = (
    <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16 }}>
      <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>Valuation</h3>
      <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
    </div>
  );

  const current = data && data.symbol === symbol ? data : null;
  if (loading && !current) {
    return (
      <div style={{ fontFamily: SANS }}>
        {heading}
        <div style={{ padding: 24, textAlign: "center", color: "#6b7280", fontSize: 13 }}>Loading valuation…</div>
      </div>
    );
  }

  const extras = current?.extras ?? {};
  const series = current?.series ?? {};
  const months = current?.months ?? [];
  const sectorName = current?.sector ?? (overview.sector || null);
  const medians = current?.medians ?? {};

  const peStats = statsOf(series.pe);
  const pbStats = statsOf(series.pb);
  const psStats = statsOf(series.ps);

  const nowPe = isNum(overview.trailingPE) && overview.trailingPE > 0 ? overview.trailingPE : null;
  const nowPb = isNum(overview.priceToBook) && overview.priceToBook > 0 ? overview.priceToBook : null;
  let nowPs: number | null =
    isNum(extras.priceToSalesTrailing12Months) && extras.priceToSalesTrailing12Months > 0 ? extras.priceToSalesTrailing12Months : null;
  if (nowPs === null && isNum(overview.marketCap) && overview.marketCap > 0 && isNum(extras.totalRevenue) && extras.totalRevenue > 0) {
    nowPs = overview.marketCap / extras.totalRevenue; // market cap over the latest 12-month revenue
  }
  const nowEvs = isNum(extras.enterpriseToRevenue) && extras.enterpriseToRevenue > 0 ? extras.enterpriseToRevenue : null;

  const rows: Row[] = [
    { label: "P/E", now: nowPe, own: peStats?.median ?? null, sector: medians.pe ?? null },
    { label: "P/B", now: nowPb, own: pbStats?.median ?? null, sector: medians.pb ?? null },
    { label: "P/S (TTM)", now: nowPs, own: psStats?.median ?? null, sector: medians.ps ?? null },
    { label: "EV/Sales", now: nowEvs, own: null, sector: medians.evs ?? null },
  ].filter((r) => r.now !== null || r.own !== null || r.sector !== null);

  const dcfInputs = buildDcf(overview.price, overview.marketCap, sectorName, extras);
  const dcf = dcfInputs && dcfInputs !== "financial" ? dcfInputs : null;
  const implied = dcf ? impliedGrowth(dcf) : null;

  if (rows.length === 0 && !peStats && !dcf && dcfInputs !== "financial") {
    return (
      <div style={{ fontFamily: SANS }}>
        {heading}
        <div
          style={{
            padding: 24, textAlign: "center", color: "#8b95a5", fontSize: 14,
            background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14,
          }}
        >
          Valuation details are not available for this stock yet. They are refreshed once a day and need enough price and
          financial history.
        </div>
      </div>
    );
  }

  // ---- FAQs: a question appears only when the numbers behind it exist ----
  const name = overview.company_name || overview.symbol;
  const faqs: Faq[] = [];
  const parts: string[] = [];
  if (nowPe !== null) parts.push(`a price-to-earnings multiple of ${nowPe.toFixed(2)}`);
  if (nowPb !== null) parts.push(`a price-to-book multiple of ${nowPb.toFixed(2)}`);
  if (nowPs !== null) parts.push(`a price-to-sales multiple of ${nowPs.toFixed(2)}`);
  if (parts.length > 0) {
    const joined = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
    faqs.push({
      q: `How is ${name}'s stock valued?`,
      a: `${name} trades at ${joined}. Each multiple divides the price by something the company earns or owns per share: profit, net assets or sales.`,
    });
  }
  if (peStats && nowPe !== null) {
    faqs.push({
      q: "How does the valuation compare with its own history?",
      a: `Over the last ${peStats.n} months the trailing P/E has ranged from ${x1(peStats.min)} to ${x1(peStats.max)}, with a median of ${x1(peStats.median)}. At ${x1(nowPe)} it is ${compare(nowPe, peStats.median)} that median. A multiple above its usual range means investors are paying more for each ₹1 of profit than they have been; on its own it does not say whether the price is right or wrong.`,
    });
  }
  if (medians.pe !== undefined && nowPe !== null) {
    const pbPart = medians.pb !== undefined && nowPb !== null ? ` and its P/B of ${x1(nowPb)} compares with ${x1(medians.pb)}` : "";
    faqs.push({
      q: "How does it compare with its sector?",
      a: `The median trailing P/E of the ${medians.n ?? ""} tracked ${sectorName ?? "sector"} stocks is ${x1(medians.pe)}, so ${name}'s ${x1(nowPe)} is ${compare(nowPe, medians.pe)} the sector median${pbPart}. Sectors differ in growth and risk, and a company can deserve a different multiple from its peers.`,
    });
  }
  if (dcf && implied) {
    const growthNote = isNum(extras.revenueGrowth) ? ` The latest reported year-on-year revenue growth is ${(extras.revenueGrowth * 100).toFixed(1)}%.` : "";
    const lead =
      implied.bound === null
        ? `At ${money(dcf.price)}, the price matches revenue growing about ${(implied.g * 100).toFixed(1)}% a year for ${DCF_YEARS} years`
        : `At ${money(dcf.price)}, the price sits outside the growth range the model can solve for`;
    faqs.push({
      q: "What does the current price imply about growth?",
      a: `${lead}, using the simple assumptions shown in the reverse DCF card (${(DISCOUNT_RATE * 100).toFixed(0)}% discount rate, ${(TERMINAL_GROWTH * 100).toFixed(0)}% terminal growth, today's EBITDA margin).${growthNote} It is a calculation to put the price in context, not a forecast or a target.`,
    });
  }

  const compareWord = peStats && nowPe !== null ? compare(nowPe, peStats.median) : null;
  const captionWord = compareWord === null ? null : compareWord === "close to" ? "near its own median" : `${compareWord.split(" ")[1]} its own median`;

  return (
    <div style={{ fontFamily: SANS }}>
      {heading}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: 16, alignItems: "stretch" }}>
        <div style={CARD}>
          <div style={{ ...CAPS, marginBottom: 14 }}>P/E band · own history</div>
          {peStats ? (
            <>
              <BandChart months={months} values={series.pe as (number | null)[]} stats={peStats} label="Price-to-earnings multiple" />
              {captionWord && nowPe !== null && (
                <div style={{ marginTop: 8, fontSize: 12, color: "var(--color-profit)", textAlign: "center" }}>
                  now {x1(nowPe)} · {captionWord}
                </div>
              )}
            </>
          ) : (
            <div style={{ fontSize: 13, color: "#8b95a5", padding: "8px 0 14px" }}>
              Not enough profit history to draw a P/E band for this stock.
            </div>
          )}

          <div style={{ ...CAPS, margin: "18px 0 4px" }}>Multiples vs history &amp; sector</div>
          {rows.length > 0 ? (
            <MultiplesTable rows={rows} sectorName={sectorName} />
          ) : (
            <div style={{ fontSize: 13, color: "#8b95a5", padding: "8px 0" }}>Multiples are not available for this stock yet.</div>
          )}
          <div style={{ marginTop: 10, paddingTop: 10, borderTop: "1px solid var(--color-surface-border)", fontSize: 12, lineHeight: 1.6, color: "#8b95a5" }}>
            {peStats
              ? `*Own history covers ${peStats.n} months: each month-end price over the latest annual report that was at least 90 days old. The shaded band is one standard deviation either side of the average. `
              : ""}
            {medians.n && sectorName ? `Sector is the median of ${medians.n} tracked ${sectorName} stocks.` : ""}
          </div>
        </div>

        {dcf ? (
          <ReverseDcf key={symbol} dcf={dcf} extras={extras} />
        ) : (
          <div style={CARD}>
            <div style={{ ...CAPS, color: "var(--color-profit)", marginBottom: 14 }}>What the price implies · Reverse DCF</div>
            <div style={{ fontSize: 14, lineHeight: 1.6, color: "#8b95a5" }}>
              {dcfInputs === "financial"
                ? "A reverse DCF built on revenue and EBITDA is not meaningful for banks and other financial companies: most of their revenue is interest, and debt is the raw material of the business rather than a way to fund it."
                : "A reverse DCF needs the latest revenue, EBITDA margin, share count, debt and cash, and one of them is not available for this stock yet."}
            </div>
          </div>
        )}
      </div>

      {faqs.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <ValuationFaqs faqs={faqs} />
        </div>
      )}
    </div>
  );
}
