"use client";
import { useState } from "react";
import type { KeyMetricsInput } from "./StockKeyMetrics";

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });

interface Faq {
  q: string;
  a: string;
}

/** Questions are only added when the numbers behind them exist. Nothing is guessed. */
function buildFaqs(o: KeyMetricsInput): Faq[] {
  const name = o.company_name || o.symbol || "This company";
  const faqs: Faq[] = [];

  if (isNum(o.marketCap)) {
    faqs.push({
      q: `What is ${name}'s market cap?`,
      a: `${name} has a market cap of ₹${fmt(o.marketCap / 1e7)} crore. Market cap is the share price multiplied by the number of shares, so it is what the market says the whole company is worth.`,
    });
  }
  if (isNum(o.dividendYield)) {
    faqs.push({
      q: `Does ${name} pay a dividend?`,
      a:
        o.dividendYield > 0
          ? `${name} has paid dividends, with a current dividend yield of ${fmt(o.dividendYield)}%. That is the yearly dividend as a share of the current price.`
          : `${name} does not show a dividend yield at the moment, so it is not currently paying a regular dividend.`,
    });
  }
  if (isNum(o.trailingPE)) {
    faqs.push({
      q: `What is ${name}'s P/E ratio?`,
      a: `The trailing P/E is ${fmt(o.trailingPE)}×. Investors are paying about ₹${fmt(o.trailingPE, 1)} for every ₹1 of profit earned over the last 12 months.${
        isNum(o.forwardPE) ? ` On expected profits for the next year, the forward P/E is ${fmt(o.forwardPE)}×.` : ""
      }`,
    });
  }
  if (isNum(o.priceToBook)) {
    faqs.push({
      q: `What is ${name}'s price-to-book ratio?`,
      a: `The P/B ratio is ${fmt(o.priceToBook)}×. The market values each ₹1 of the company's net assets at about ₹${fmt(o.priceToBook)}.`,
    });
  }
  if (isNum(o.returnOnEquity) || isNum(o.profitMargins)) {
    const parts: string[] = [];
    if (isNum(o.returnOnEquity)) parts.push(`return on equity is ${fmt(o.returnOnEquity * 100, 1)}%`);
    if (isNum(o.profitMargins)) parts.push(`the profit margin is ${fmt(o.profitMargins * 100, 1)}%`);
    faqs.push({
      q: `How profitable is ${name}?`,
      a: `${parts.join(" and ").replace(/^./, (c) => c.toUpperCase())}. Return on equity is profit as a share of shareholders' money, and the profit margin is how much of each ₹100 of sales is left as profit.`,
    });
  }
  if (isNum(o.debtToEquity)) {
    faqs.push({
      q: `How much debt does ${name} have?`,
      a: `The debt-to-equity ratio is ${fmt(o.debtToEquity / 100)}×, which means about ₹${fmt(o.debtToEquity / 100)} of debt for every ₹1 of shareholders' money. Banks and finance companies naturally carry much more debt than other sectors.`,
    });
  }
  return faqs;
}

export default function StockFaqs({ overview }: { overview: KeyMetricsInput }): React.JSX.Element | null {
  const faqs = buildFaqs(overview);
  const [open, setOpen] = useState<Record<number, boolean>>({ 0: true, 1: true });

  if (faqs.length === 0) return null;

  return (
    <div
      style={{
        fontFamily: SANS,
        background: "var(--color-surface-elevated)",
        border: "1px solid var(--color-surface-border)",
        borderRadius: 14,
        padding: "18px 24px 8px",
      }}
    >
      <div
        style={{
          fontSize: 13, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "#9ca3af",
          paddingBottom: 12, marginBottom: 4,
        }}
      >
        FAQs · Key metrics
      </div>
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
              <span aria-hidden style={{ color: "#8b95a5", fontSize: 18, lineHeight: 1, flexShrink: 0 }}>
                {isOpen ? "–" : "+"}
              </span>
            </button>
            {isOpen && (
              <div style={{ padding: "0 32px 16px 0", fontSize: 14, lineHeight: 1.6, color: "#9ca3af" }}>{f.a}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
