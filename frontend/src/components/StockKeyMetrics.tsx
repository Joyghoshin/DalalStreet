"use client";
import { useEffect, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/**
 * Every field is optional. The backend sends what Yahoo (or the daily snapshot) has;
 * a metric that is missing is simply not shown in the lists below.
 * Units follow Yahoo: returnOnEquity / margins / growth are fractions (0.12 = 12%),
 * dividendYield is already a percent, debtToEquity is a percent (44 = 0.44x).
 */
export interface KeyMetricsInput {
  marketCap?: number | null;
  trailingPE?: number | null;
  forwardPE?: number | null;
  priceToBook?: number | null;
  trailingEps?: number | null;
  forwardEps?: number | null;
  bookValue?: number | null;
  returnOnEquity?: number | null;
  profitMargins?: number | null;
  operatingMargins?: number | null;
  dividendYield?: number | null;
  debtToEquity?: number | null;
  // Optional extras (shown once the backend sends them)
  enterpriseToEbitda?: number | null;
  enterpriseToRevenue?: number | null;
  priceToSalesTrailing12Months?: number | null;
  returnOnAssets?: number | null;
  ebitdaMargins?: number | null;
  grossMargins?: number | null;
  revenueGrowth?: number | null;
  earningsGrowth?: number | null;
  currentRatio?: number | null;
  quickRatio?: number | null;
  payoutRatio?: number | null;
  beta?: number | null;
  sharesOutstanding?: number | null;
  totalRevenue?: number | null;
  details_available?: boolean;
  symbol?: string;
  /**
   * Optional trend data for the tile mini-charts, oldest to newest, keyed by metric name
   * (for example { trailingEps: [..8 quarters..], bookValue: [...] }).
   * Market cap falls back to the last year of daily prices when this is absent.
   */
  history?: Record<string, number[] | null | undefined> | null;
}

type Kind = "x" | "rupee" | "pct" | "pctPoints" | "de" | "cap" | "cr" | "plain";
type Group = "Valuation" | "Profitability & growth" | "Balance sheet & other";

interface MetricDef {
  key: keyof KeyMetricsInput;
  label: string;
  kind: Kind;
  group: Group;
  important: boolean;
  info: string;
}

const METRICS: MetricDef[] = [
  // Valuation
  { key: "trailingPE", label: "P/E (TTM)", kind: "x", group: "Valuation", important: true, info: "Price divided by the last 12 months of earnings per share." },
  { key: "forwardPE", label: "P/E (forward)", kind: "x", group: "Valuation", important: true, info: "Price divided by the next year's expected earnings per share." },
  { key: "priceToBook", label: "P/B", kind: "x", group: "Valuation", important: true, info: "Price divided by book value per share." },
  { key: "enterpriseToEbitda", label: "EV / EBITDA", kind: "x", group: "Valuation", important: true, info: "Enterprise value divided by EBITDA." },
  { key: "enterpriseToRevenue", label: "EV / Sales", kind: "x", group: "Valuation", important: false, info: "Enterprise value divided by revenue." },
  { key: "priceToSalesTrailing12Months", label: "P/S", kind: "x", group: "Valuation", important: false, info: "Market cap divided by the last 12 months of revenue." },
  { key: "marketCap", label: "Market cap", kind: "cap", group: "Valuation", important: true, info: "Share price multiplied by shares outstanding." },
  { key: "bookValue", label: "Book value / share", kind: "rupee", group: "Valuation", important: true, info: "Net assets per share." },
  // Profitability & growth
  { key: "trailingEps", label: "EPS (TTM)", kind: "rupee", group: "Profitability & growth", important: true, info: "Profit per share over the last 12 months." },
  { key: "forwardEps", label: "EPS (forward)", kind: "rupee", group: "Profitability & growth", important: true, info: "Expected profit per share for the next year." },
  { key: "returnOnEquity", label: "ROE", kind: "pct", group: "Profitability & growth", important: true, info: "Profit as a share of shareholders' equity." },
  { key: "returnOnAssets", label: "Return on assets", kind: "pct", group: "Profitability & growth", important: false, info: "Profit as a share of total assets." },
  { key: "profitMargins", label: "Profit margin", kind: "pct", group: "Profitability & growth", important: true, info: "Net profit as a share of revenue." },
  { key: "operatingMargins", label: "Operating margin", kind: "pct", group: "Profitability & growth", important: true, info: "Operating profit as a share of revenue." },
  { key: "ebitdaMargins", label: "EBITDA margin", kind: "pct", group: "Profitability & growth", important: true, info: "EBITDA as a share of revenue." },
  { key: "grossMargins", label: "Gross margin", kind: "pct", group: "Profitability & growth", important: false, info: "Gross profit as a share of revenue." },
  { key: "revenueGrowth", label: "Revenue growth (YoY)", kind: "pct", group: "Profitability & growth", important: true, info: "Revenue change versus the same period last year." },
  { key: "earningsGrowth", label: "Earnings growth (YoY)", kind: "pct", group: "Profitability & growth", important: false, info: "Earnings change versus the same period last year." },
  // Balance sheet & other
  { key: "debtToEquity", label: "Debt / Equity", kind: "de", group: "Balance sheet & other", important: true, info: "Total debt divided by shareholders' equity." },
  { key: "currentRatio", label: "Current ratio", kind: "x", group: "Balance sheet & other", important: true, info: "Current assets divided by current liabilities." },
  { key: "quickRatio", label: "Quick ratio", kind: "x", group: "Balance sheet & other", important: false, info: "Liquid assets divided by current liabilities." },
  { key: "dividendYield", label: "Dividend yield", kind: "pctPoints", group: "Balance sheet & other", important: true, info: "Yearly dividend as a share of the price." },
  { key: "payoutRatio", label: "Payout ratio", kind: "pct", group: "Balance sheet & other", important: false, info: "Share of profit paid out as dividends." },
  { key: "totalRevenue", label: "Revenue (TTM)", kind: "cr", group: "Balance sheet & other", important: false, info: "Revenue over the last 12 months." },
  { key: "sharesOutstanding", label: "Shares outstanding", kind: "plain", group: "Balance sheet & other", important: false, info: "Number of shares in issue." },
  { key: "beta", label: "Beta", kind: "plain", group: "Balance sheet & other", important: false, info: "How strongly the stock moves with the market (1 = same as the market)." },
];

const GROUPS: Group[] = ["Valuation", "Profitability & growth", "Balance sheet & other"];

// The eight big tiles at the top.
const TILE_KEYS: (keyof KeyMetricsInput)[] = [
  "marketCap", "trailingPE", "trailingEps", "priceToBook",
  "returnOnEquity", "profitMargins", "debtToEquity", "dividendYield",
];

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });

function formatValue(def: MetricDef, v: number | null | undefined, compact = false): string {
  if (!isNum(v)) return "—";
  switch (def.kind) {
    case "x":
      return `${fmt(v)}×`;
    case "rupee":
      return `₹${fmt(v)}`;
    case "pct":
      return `${fmt(v * 100, 1)}%`;
    case "pctPoints":
      return `${fmt(v, 2)}%`;
    case "de":
      return `${fmt(v / 100)}×`;
    case "cap":
      return v >= 1e12 ? `₹${fmt(v / 1e12, compact ? 1 : 2)} L Cr` : v >= 1e7 ? `₹${fmt(v / 1e7, 0)} Cr` : `₹${fmt(v, 0)}`;
    case "cr":
      return v >= 1e7 ? `₹${fmt(v / 1e7, 0)} Cr` : `₹${fmt(v, 0)}`;
    case "plain":
      return def.key === "sharesOutstanding" && v >= 1e7 ? `${fmt(v / 1e7)} Cr` : fmt(v);
  }
}

function InfoDot({ text }: { text: string }) {
  return (
    <span
      title={text}
      aria-label={text}
      style={{
        display: "inline-flex", alignItems: "center", justifyContent: "center",
        width: 14, height: 14, borderRadius: "50%",
        border: "1px solid #6b7280", color: "#8b95a5",
        fontSize: 9, fontWeight: 700, lineHeight: 1, cursor: "help", flexShrink: 0,
      }}
    >
      i
    </span>
  );
}


/** Builds the small trend chart used inside a tile. Values run oldest to newest. */
function buildTrend({ values, label }: { values: number[]; label: string }) {
  const H = 56;
  const W = 200;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const flat = span === 0;
  const pad = flat ? 1 : span * 0.12;
  const lo = min - pad;
  const hi = max + pad;
  const n = values.length;
  const x = (i: number) => (i / (n - 1)) * W;
  const y = (v: number) => 4 + ((hi - v) / (hi - lo)) * (H - 8);
  const first = values[0];
  const last = values[n - 1];
  const dir = flat || last === first ? "flat" : last > first ? "up" : "down";
  const color = dir === "up" ? "#22c55e" : dir === "down" ? "#ef4444" : "#8b95a5";
  const line = values.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${line} L${W},${H} L0,${H} Z`;
  const id = `mt-${label.replace(/[^a-z0-9]/gi, "")}`;
  return {
    color,
    dir,
    node: (
      <div style={{ position: "relative", height: H, marginTop: 14 }}>
        <svg
          width="100%"
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`${label} trend: ${dir === "up" ? "rising" : dir === "down" ? "falling" : "flat"}`}
          style={{ display: "block", overflow: "visible" }}
        >
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.3} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <line x1="0" x2={W} y1={y(first)} y2={y(first)} stroke="#6b7280" strokeWidth={1} strokeDasharray="2 3" opacity={0.5} vectorEffect="non-scaling-stroke" />
          <path d={area} fill={`url(#${id})`} />
          <path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
        <span
          aria-hidden
          style={{
            position: "absolute", right: -4, top: y(last) - 4, width: 8, height: 8, borderRadius: "50%",
            background: color, boxShadow: `0 0 0 3px ${color}40`,
          }}
        />
      </div>
    ),
  };
}

function SectionHeading({ children }: { children: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16 }}>
      <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>{children}</h3>
      <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
    </div>
  );
}

export default function StockKeyMetrics({ overview }: { overview: KeyMetricsInput }): React.JSX.Element {
  const [showAll, setShowAll] = useState(false);
  const [priceSeries, setPriceSeries] = useState<{ symbol: string; values: number[] } | null>(null);
  const [fetchedHistory, setFetchedHistory] = useState<{ symbol: string; history: Record<string, number[]> } | null>(null);

  // Market cap moves with the share price, so its tile trend uses the last year of daily closes.
  const sym = overview.symbol;
  useEffect(() => {
    if (!sym) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${API}/api/chart/ohlc/${encodeURIComponent(sym)}?period=1y`);
        if (!res.ok) return;
        const data = await res.json();
        const raw: unknown[] = Array.isArray(data?.candles) ? data.candles : [];
        const values = raw
          .map((c) => (c && typeof c === "object" ? (c as { close?: unknown }).close : undefined))
          .filter(isNum);
        if (!cancelled && values.length > 1) setPriceSeries({ symbol: sym, values });
      } catch {
        /* the tile simply shows no chart */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sym]);

  // Yearly trends for the other tiles (published daily with the fundamentals snapshot).
  useEffect(() => {
    if (!sym) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(sym)}/metric-history`);
        if (!res.ok) return;
        const data = await res.json();
        const h = data && typeof data === "object" ? data.history : null;
        if (!cancelled && h && typeof h === "object") setFetchedHistory({ symbol: sym, history: h });
      } catch {
        /* tiles without a trend simply stay plain */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sym]);

  const seriesFor = (key: keyof KeyMetricsInput): number[] | null => {
    const fromApi = fetchedHistory && fetchedHistory.symbol === sym ? fetchedHistory.history[key as string] : undefined;
    const fromHistory = overview.history?.[key as string] ?? fromApi;
    if (Array.isArray(fromHistory)) {
      const clean = fromHistory.filter(isNum);
      if (clean.length > 1) return clean;
    }
    if (key === "marketCap" && priceSeries && priceSeries.symbol === sym) return priceSeries.values;
    return null;
  };

  const present = METRICS.filter((m) => isNum(overview[m.key]));
  const hasAny = present.length > 0;
  const hiddenCount = present.filter((m) => !m.important).length;
  const visible = showAll ? present : present.filter((m) => m.important);

  const defOf = (key: keyof KeyMetricsInput) => METRICS.find((m) => m.key === key) as MetricDef;

  if (!hasAny) {
    return (
      <div style={{ fontFamily: SANS }}>
        <SectionHeading>Key metrics</SectionHeading>
        <div
          style={{
            padding: 24, textAlign: "center", color: "#8b95a5", fontSize: 14,
            background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14,
          }}
        >
          {overview.details_available === false
            ? "Company fundamentals are temporarily unavailable for this stock."
            : "No fundamentals available for this stock."}
        </div>
      </div>
    );
  }

  return (
    <div style={{ fontFamily: SANS }}>
      <SectionHeading>Key metrics</SectionHeading>

      {/* Big tiles */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(max(150px, calc(25% - 14px)), 1fr))", gap: 14 }}>
        {TILE_KEYS.map((key) => {
          const def = defOf(key);
          const value = overview[key];
          const series = seriesFor(key);
          const trend = series ? buildTrend({ values: series, label: def.label }) : null;
          const tint = trend && trend.dir !== "flat" ? trend.color : null;
          return (
            <div
              key={key}
              style={{
                background: tint
                  ? `linear-gradient(180deg, color-mix(in srgb, ${tint} 16%, var(--color-surface-elevated)) 0%, var(--color-surface-elevated) 85%)`
                  : "var(--color-surface-elevated)",
                border: "1px solid var(--color-surface-border)",
                borderRadius: 14,
                padding: "18px clamp(14px, 2vw, 20px) 20px",
                minWidth: 0,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                <span style={{ fontSize: 12, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "#9ca3af" }}>
                  {def.label}
                </span>
                <InfoDot text={def.info} />
              </div>
              <div
                style={{
                  fontSize: "clamp(20px, 2.2vw + 10px, 28px)", fontWeight: 700, lineHeight: 1.1,
                  color: isNum(value) ? "#fff" : "#4b5563",
                  fontVariantNumeric: "tabular-nums", letterSpacing: "-0.01em",
                  whiteSpace: "nowrap",
                }}
              >
                {formatValue(def, value as number | null | undefined, true)}
              </div>
              {trend && trend.node}
            </div>
          );
        })}
      </div>

      {TILE_KEYS.some((k) => seriesFor(k)) && (
      <div style={{ marginTop: 10, fontSize: 12, color: "#6b7280" }}>
        Mini-charts show the last few fiscal years (market cap: the last year of prices). Green is rising, red is falling.
      </div>
      )}

      {/* All metrics */}
      <div
        style={{
          marginTop: 20,
          background: "var(--color-surface-elevated)",
          border: "1px solid var(--color-surface-border)",
          borderRadius: 14,
          padding: "18px 24px 20px",
        }}
      >
        <div
          style={{
            fontSize: 13, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "#9ca3af",
            paddingBottom: 12, borderBottom: "1px solid var(--color-surface-border)", marginBottom: 18,
          }}
        >
          {showAll ? "All metrics" : "Important metrics"}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))", gap: 32 }}>
          {GROUPS.map((group) => {
            const rows = visible.filter((m) => m.group === group);
            if (rows.length === 0) return null;
            return (
              <div key={group} style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: "#8b95a5", paddingBottom: 8, borderBottom: "1px solid var(--color-surface-border)" }}>
                  {group}
                </div>
                {rows.map((m) => (
                  <div
                    key={m.key}
                    style={{
                      display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
                      padding: "11px 0", borderBottom: "1px solid var(--color-surface-border)",
                    }}
                  >
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 14, color: "#cbd5e1" }}>
                      {m.label}
                    </span>
                    <span style={{ fontSize: 15, fontWeight: 700, color: "#fff", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                      {formatValue(m, overview[m.key] as number)}
                    </span>
                  </div>
                ))}
              </div>
            );
          })}
        </div>

        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={() => setShowAll((s) => !s)}
            aria-expanded={showAll}
            style={{
              marginTop: 16, padding: 0, background: "none", border: "none", cursor: "pointer",
              fontFamily: SANS, fontSize: 14, fontWeight: 600, color: "#e5e7eb",
              textDecoration: "underline", textUnderlineOffset: 4,
            }}
          >
            {showAll ? "Show fewer" : `View all (${hiddenCount} more)`}
          </button>
        )}
      </div>
    </div>
  );
}
