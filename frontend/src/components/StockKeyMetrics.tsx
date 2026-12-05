"use client";
import { formatINR } from "@/lib/formatters";

interface StockOverview {
  symbol: string;
  company_name: string;
  exchange: string;
  sector: string;
  price: number;
  change: number;
  change_pct: number;
  day_low: number;
  day_high: number;
  week52_low: number;
  week52_high: number;
  data_source: string;
  timestamp: string;
  marketCap?: number;
  trailingPE?: number;
  forwardPE?: number;
  priceToBook?: number;
  trailingEps?: number;
  forwardEps?: number;
  bookValue?: number;
  returnOnEquity?: number;
  profitMargins?: number;
  operatingMargins?: number;
  dividendYield?: number;
  debtToEquity?: number;
}

interface MetricItem {
  label: string;
  value: string | null;
  tooltip?: string;
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function formatMarketCap(cap: number): string {
  if (cap >= 1e12) {
    return `₹${(cap / 1e12).toFixed(2)} L Cr`;
  }
  if (cap >= 1e7) {
    return `₹${(cap / 1e7).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 0 })} Cr`;
  }
  return formatINR(cap);
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

function formatDividendYield(value: number): string {
  return `${value.toFixed(2)}%`;
}

function formatDebtToEquity(value: number): string {
  return `${(value / 100).toFixed(2)}×`;
}

function formatRatio(value: number): string {
  return value.toFixed(2);
}

function formatEPS(value: number): string {
  return formatINR(value);
}

function formatBookValue(value: number): string {
  return formatINR(value);
}

function getValuationMetrics(overview: StockOverview): MetricItem[] {
  return [
    { label: "Market Cap", value: isNum(overview.marketCap) ? formatMarketCap(overview.marketCap) : null, tooltip: "Total market value of outstanding shares" },
    { label: "P/E (TTM)", value: isNum(overview.trailingPE) ? formatRatio(overview.trailingPE) : null, tooltip: "Trailing price-to-earnings ratio" },
    { label: "Forward P/E", value: isNum(overview.forwardPE) ? formatRatio(overview.forwardPE) : null, tooltip: "Forward price-to-earnings ratio" },
    { label: "Price / Book", value: isNum(overview.priceToBook) ? formatRatio(overview.priceToBook) : null, tooltip: "Price-to-book ratio" },
    { label: "EPS (TTM)", value: isNum(overview.trailingEps) ? formatEPS(overview.trailingEps) : null, tooltip: "Trailing earnings per share" },
    { label: "Forward EPS", value: isNum(overview.forwardEps) ? formatEPS(overview.forwardEps) : null, tooltip: "Forward earnings per share" },
    { label: "Book Value", value: isNum(overview.bookValue) ? formatBookValue(overview.bookValue) : null, tooltip: "Book value per share" },
  ];
}

function getProfitabilityMetrics(overview: StockOverview): MetricItem[] {
  return [
    { label: "ROE", value: isNum(overview.returnOnEquity) ? formatPercent(overview.returnOnEquity) : null, tooltip: "Return on equity" },
    { label: "Profit Margin", value: isNum(overview.profitMargins) ? formatPercent(overview.profitMargins) : null, tooltip: "Net profit margin" },
    { label: "Operating Margin", value: isNum(overview.operatingMargins) ? formatPercent(overview.operatingMargins) : null, tooltip: "Operating margin" },
    { label: "Dividend Yield", value: isNum(overview.dividendYield) ? formatDividendYield(overview.dividendYield) : null, tooltip: "Dividend yield percentage" },
  ];
}

function getBalanceSheetMetrics(overview: StockOverview): MetricItem[] {
  return [
    { label: "Debt / Equity", value: isNum(overview.debtToEquity) ? formatDebtToEquity(overview.debtToEquity) : null, tooltip: "Debt-to-equity ratio" },
  ];
}

function renderMetricGrid(metrics: MetricItem[]): React.JSX.Element {
  return (
    <div style={{
      display: "grid",
      gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))",
      gap: 12,
    }}>
      {metrics.map((m, i) => (
        <div
          key={i}
          style={{
            background: "var(--color-surface-elevated)",
            border: "1px solid var(--color-surface-border)",
            borderRadius: 8,
            padding: "12px 14px",
          }}
          title={m.tooltip}
        >
          <div style={{
            fontSize: 10,
            fontWeight: 600,
            color: "#9ca3af",
            textTransform: "uppercase",
            letterSpacing: "0.05em",
            marginBottom: 4,
            fontFamily: "monospace",
          }}>
            {m.label}
          </div>
          <div style={{
            fontSize: 14,
            fontWeight: 600,
            color: m.value ? "#fff" : "#6b7280",
            fontFamily: "monospace",
          }}>
            {m.value ?? "N/A"}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function StockKeyMetrics({ overview }: { overview: StockOverview }) {
  const valuation = getValuationMetrics(overview);
  const profitability = getProfitabilityMetrics(overview);
  const balanceSheet = getBalanceSheetMetrics(overview);

  return (
    <div style={{
      background: "var(--color-surface-card)",
      border: "1px solid var(--color-surface-border)",
      borderRadius: 12,
      padding: 20,
    }}>
      <h3 style={{ margin: "0 0 16px", fontSize: 12, fontWeight: 600, color: "#9ca3af", textTransform: "uppercase", letterSpacing: "0.05em" }}>
        Key Metrics
      </h3>

      <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
        <div>
          <h4 style={{ margin: "0 0 12px", fontSize: 11, fontWeight: 600, color: "#9ca3af", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Valuation
          </h4>
          {renderMetricGrid(valuation)}
        </div>

        <div>
          <h4 style={{ margin: "0 0 12px", fontSize: 11, fontWeight: 600, color: "#9ca3af", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Profitability
          </h4>
          {renderMetricGrid(profitability)}
        </div>

        <div>
          <h4 style={{ margin: "0 0 12px", fontSize: 11, fontWeight: 600, color: "#9ca3af", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Balance Sheet
          </h4>
          {renderMetricGrid(balanceSheet)}
        </div>
      </div>
    </div>
  );
}
