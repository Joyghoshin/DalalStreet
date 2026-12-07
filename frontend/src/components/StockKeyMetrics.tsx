"use client";
import { useEffect, useRef, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/**
 * Every field is optional. The overview API sends what Yahoo (or the daily snapshot) has, and the
 * metric-history API adds the rest. A metric that is missing everywhere is simply not shown.
 * Units follow Yahoo: returnOnEquity, margins, growth and holdings are fractions (0.12 = 12%),
 * dividendYield is already a percent, debtToEquity is a percent (44 = 0.44x).
 */
export interface KeyMetricsInput {
  symbol?: string;
  company_name?: string;
  details_available?: boolean;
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
  /** Optional trend data for the tile mini-charts, oldest to newest, keyed by metric name. */
  history?: Record<string, number[] | null | undefined> | null;
}

type Kind = "x" | "rupee" | "pct" | "pctPoints" | "de" | "cap" | "cr" | "plain";
type Group = "Valuation" | "Profitability & growth" | "Balance sheet & other";

interface MetricDef {
  key: string;
  label: string;
  kind: Kind;
  group: Group;
  important: boolean;
  /** What the number is, in plain words. */
  what: string;
  /** How to read it. Descriptive only, never advice. */
  read: string;
  /** One sentence that puts this stock's own value into everyday words. */
  example: (v: number) => string;
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

const fmt = (n: number, d = 2) =>
  n.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
const pc = (v: number, d = 1) => `${fmt(Math.abs(v) * 100, d)}%`;
const upDown = (v: number) => (v >= 0 ? "up" : "down");

const COMPARE = "Compare it with similar companies in the same sector, not across sectors.";

const METRICS: MetricDef[] = [
  // ---------------------------------------------------------------- Valuation
  {
    key: "trailingPE", label: "P/E (TTM)", kind: "x", group: "Valuation", important: true,
    what: "Price-to-earnings: the share price divided by the profit the company earned per share over the last 12 months (TTM).",
    read: `A higher P/E means investors pay more for each rupee of profit, often because they expect faster growth. A lower P/E means a cheaper price per rupee of profit, sometimes because growth is expected to be slow. ${COMPARE}`,
    example: (v) => `You pay about ₹${fmt(v, 1)} for every ₹1 of yearly profit.`,
  },
  {
    key: "forwardPE", label: "P/E (forward)", kind: "x", group: "Valuation", important: true,
    what: "The share price divided by the profit analysts expect per share over the next 12 months.",
    read: "If the forward P/E is lower than the trailing P/E, analysts expect profit to grow. If it is higher, they expect it to shrink. Forecasts can be wrong.",
    example: (v) => `On expected profits, you pay about ₹${fmt(v, 1)} for every ₹1 of next year's profit.`,
  },
  {
    key: "priceToBook", label: "P/B", kind: "x", group: "Valuation", important: true,
    what: "Price-to-book: the share price divided by the company's net assets (what would be left if all debts were paid) per share.",
    read: `Around 1 means the market values the company close to its net assets. Well above 1 means investors are paying for earning power or brand beyond the assets. Banks and asset-heavy companies are usually judged on P/B. ${COMPARE}`,
    example: (v) => `The market values each ₹1 of net assets at about ₹${fmt(v)}.`,
  },
  {
    key: "enterpriseToEbitda", label: "EV / EBITDA", kind: "x", group: "Valuation", important: true,
    what: "Enterprise value (market cap plus debt, minus cash) divided by EBITDA, which is operating profit before interest, tax, depreciation and amortisation.",
    read: `It prices the whole business, debt included, against its operating earnings, so companies with different debt levels can be compared more fairly than with P/E. ${COMPARE}`,
    example: (v) => `The whole business is valued at about ${fmt(v, 1)} times its yearly operating earnings.`,
  },
  {
    key: "enterpriseToRevenue", label: "EV / Sales", kind: "x", group: "Valuation", important: false,
    what: "Enterprise value divided by revenue (sales).",
    read: "Useful when a company has little or no profit yet. A higher number means investors pay more for each rupee of sales. Margins differ widely by sector, so compare within a sector.",
    example: (v) => `The whole business is valued at about ₹${fmt(v)} for every ₹1 of yearly sales.`,
  },
  {
    key: "priceToSalesTrailing12Months", label: "P/S", kind: "x", group: "Valuation", important: false,
    what: "Price-to-sales: market cap divided by revenue over the last 12 months.",
    read: "Like EV/Sales, but it ignores debt. It matters most for companies with thin or uneven profits. Compare within a sector.",
    example: (v) => `The market values the company at about ₹${fmt(v)} for every ₹1 of yearly sales.`,
  },
  {
    key: "trailingPegRatio", label: "PEG ratio", kind: "x", group: "Valuation", important: false,
    what: "The P/E ratio divided by the expected yearly earnings growth rate.",
    read: "It tries to judge whether a high P/E is backed by growth. Around 1 is often read as a P/E that matches its growth, while higher means a price that is rich relative to growth. It depends on growth forecasts.",
    example: (v) => `PEG is ${fmt(v)}: the P/E is about ${fmt(v)} times the expected growth rate.`,
  },
  {
    key: "marketCap", label: "Market cap", kind: "cap", group: "Valuation", important: true,
    what: "Market capitalisation: the share price multiplied by the number of shares. It is what the stock market says the whole company is worth.",
    read: "In India, roughly ₹1 lakh crore and above is large cap, ₹30,000 to ₹1 lakh crore is mid cap, and below that is small cap. Larger companies tend to move more slowly and trade more easily.",
    example: (v) => `The market values the whole company at ${formatBig(v)}.`,
  },
  {
    key: "enterpriseValue", label: "Enterprise value", kind: "cap", group: "Valuation", important: false,
    what: "Market cap plus the company's debt, minus its cash. It is the price of buying the whole business.",
    read: "It is higher than market cap when the company has more debt than cash, and lower when it holds a lot of cash.",
    example: (v) => `Buying the entire business, debt and cash included, would cost about ${formatBig(v)}.`,
  },
  {
    key: "bookValue", label: "Book value / share", kind: "rupee", group: "Valuation", important: true,
    what: "The company's net assets (assets minus liabilities) divided by its number of shares.",
    read: "Compare it with the share price: the P/B ratio does exactly that. A book value close to the price means the market values the company near its assets.",
    example: (v) => `Net assets work out to ₹${fmt(v)} for each share.`,
  },
  {
    key: "priceToCashFlow", label: "Price / cash flow", kind: "x", group: "Valuation", important: false,
    what: "Market cap divided by the cash the business generated from operations in the last 12 months.",
    read: "Cash flow is harder to flatter with accounting choices than profit. A lower number means a cheaper price for each rupee of cash generated. Compare within a sector.",
    example: (v) => `You pay about ₹${fmt(v, 1)} for every ₹1 of cash the business generates.`,
  },
  {
    key: "priceToFreeCashFlow", label: "Price / free cash flow", kind: "x", group: "Valuation", important: false,
    what: "Market cap divided by free cash flow: operating cash left after spending on equipment and expansion.",
    read: "Free cash flow is the cash that can go to shareholders or debt repayment. A lower number means a cheaper price for it. Compare within a sector.",
    example: (v) => `You pay about ₹${fmt(v, 1)} for every ₹1 of free cash the business keeps.`,
  },
  // ------------------------------------------------------ Profitability & growth
  {
    key: "trailingEps", label: "EPS (TTM)", kind: "rupee", group: "Profitability & growth", important: true,
    what: "Earnings per share: the company's profit over the last 12 months divided by its number of shares.",
    read: "Rising EPS over the years means profit per share is growing. A single number says little, so compare it with the share price (the P/E) and with earlier years.",
    example: (v) => `Each share earned ₹${fmt(v)} of profit over the last 12 months.`,
  },
  {
    key: "forwardEps", label: "EPS (forward)", kind: "rupee", group: "Profitability & growth", important: true,
    what: "The profit per share analysts expect over the next 12 months.",
    read: "If it is above the trailing EPS, analysts expect profit to grow. Forecasts can be wrong.",
    example: (v) => `Analysts expect each share to earn about ₹${fmt(v)} next year.`,
  },
  {
    key: "returnOnEquity", label: "ROE", kind: "pct", group: "Profitability & growth", important: true,
    what: "Return on equity: profit as a percentage of the money shareholders have put in (shareholders' equity).",
    read: `A higher ROE means the company turns shareholders' money into more profit. Very high ROE can also come from heavy borrowing, so read it together with Debt / Equity. ${COMPARE}`,
    example: (v) => `For every ₹100 of shareholders' money, the company earned about ₹${fmt(v * 100, 1)} in profit.`,
  },
  {
    key: "returnOnAssets", label: "Return on assets", kind: "pct", group: "Profitability & growth", important: false,
    what: "Profit as a percentage of everything the company owns (total assets).",
    read: "It shows how well the company uses its assets to make profit, regardless of how they were funded. Banks have low values by nature, so compare within a sector.",
    example: (v) => `For every ₹100 of assets, the company earned about ₹${fmt(v * 100, 1)} in profit.`,
  },
  {
    key: "profitMargins", label: "Profit margin", kind: "pct", group: "Profitability & growth", important: true,
    what: "Net profit divided by revenue: the share of each rupee of sales that is left as profit after all costs, interest and tax.",
    read: `A higher margin means the company keeps more of each sale. Margins differ a lot by industry, for example retail is thin and software is high. ${COMPARE}`,
    example: (v) => `Of every ₹100 of sales, about ₹${fmt(v * 100, 1)} is left as profit.`,
  },
  {
    key: "operatingMargins", label: "Operating margin", kind: "pct", group: "Profitability & growth", important: true,
    what: "Operating profit divided by revenue: profit from the core business before interest and tax.",
    read: "It shows how profitable the day-to-day business is. If it is much higher than the profit margin, interest, tax or one-off items are taking a large share.",
    example: (v) => `Of every ₹100 of sales, about ₹${fmt(v * 100, 1)} is left after running costs.`,
  },
  {
    key: "ebitdaMargins", label: "EBITDA margin", kind: "pct", group: "Profitability & growth", important: true,
    what: "EBITDA divided by revenue. EBITDA is profit before interest, tax, depreciation and amortisation.",
    read: "It strips out financing and accounting choices to show operating strength. It is always higher than the operating margin because it ignores depreciation.",
    example: (v) => `Of every ₹100 of sales, about ₹${fmt(v * 100, 1)} remains as EBITDA.`,
  },
  {
    key: "grossMargins", label: "Gross margin", kind: "pct", group: "Profitability & growth", important: false,
    what: "Revenue minus the direct cost of making the product, as a percentage of revenue.",
    read: "A high gross margin gives a company room to pay for sales, research and overheads. It differs a lot by industry.",
    example: (v) => `After the direct cost of making the product, about ₹${fmt(v * 100, 1)} of every ₹100 of sales remains.`,
  },
  {
    key: "revenueGrowth", label: "Revenue growth (YoY)", kind: "pct", group: "Profitability & growth", important: true,
    what: "How much the company's sales changed compared with the same period a year earlier (YoY means year on year).",
    read: "Steady growth is generally a healthy sign, and a fall means shrinking sales. Check whether growth also reaches profit.",
    example: (v) => `Sales are ${upDown(v)} ${pc(v)} compared with a year ago.`,
  },
  {
    key: "earningsGrowth", label: "Earnings growth (YoY)", kind: "pct", group: "Profitability & growth", important: false,
    what: "How much the company's profit changed compared with the same period a year earlier.",
    read: "Profit often swings more than sales. A big jump after a bad year can look large, so compare with earlier years too.",
    example: (v) => `Profit is ${upDown(v)} ${pc(v)} compared with a year ago.`,
  },
  // ----------------------------------------------------- Balance sheet & other
  {
    key: "debtToEquity", label: "Debt / Equity", kind: "de", group: "Balance sheet & other", important: true,
    what: "Total borrowings divided by shareholders' money. It shows how much the company relies on debt.",
    read: `Below 1 means more owner money than debt. A high number means heavy borrowing, which adds risk when profit falls. Banks and finance companies naturally carry much more debt. ${COMPARE}`,
    example: (v) => `For every ₹1 of shareholders' money, the company owes about ₹${fmt(v / 100)} of debt.`,
  },
  {
    key: "netDebtToEbitda", label: "Net debt / EBITDA", kind: "x", group: "Balance sheet & other", important: false,
    what: "Debt minus cash, divided by yearly EBITDA.",
    read: "It estimates how many years of operating earnings it would take to repay net debt. Lower is safer. A negative number means the company holds more cash than debt.",
    example: (v) => (v < 0 ? "The company holds more cash than debt." : `It would take about ${fmt(v, 1)} years of operating earnings to repay the net debt.`),
  },
  {
    key: "currentRatio", label: "Current ratio", kind: "x", group: "Balance sheet & other", important: true,
    what: "Assets that turn into cash within a year, divided by bills and debts due within a year.",
    read: "Above 1 means short-term assets cover short-term obligations. Well below 1 can signal a cash squeeze, though some businesses, such as retailers, run lean on purpose.",
    example: (v) => `It has ₹${fmt(v)} of short-term assets for every ₹1 due within a year.`,
  },
  {
    key: "quickRatio", label: "Quick ratio", kind: "x", group: "Balance sheet & other", important: false,
    what: "Like the current ratio, but it leaves out stock (inventory), which can be slow to sell.",
    read: "A stricter test of whether the company can pay near-term bills from cash and receivables. Above 1 is generally comfortable.",
    example: (v) => `Without counting stock, it has ₹${fmt(v)} of liquid assets for every ₹1 due within a year.`,
  },
  {
    key: "dividendYield", label: "Dividend yield", kind: "pctPoints", group: "Balance sheet & other", important: true,
    what: "The dividend the company pays in a year, as a percentage of the current share price.",
    read: "It is the cash income from holding the stock, apart from price changes. A very high yield can mean the price has fallen or the dividend may be cut. Many growing companies pay little or none.",
    example: (v) => `A ₹100 investment would have received about ₹${fmt(v)} in dividends over a year.`,
  },
  {
    key: "payoutRatio", label: "Payout ratio", kind: "pct", group: "Balance sheet & other", important: false,
    what: "The share of profit that the company pays out as dividends.",
    read: "A low ratio means the company keeps most profit to reinvest. A ratio near or above 100% means it pays out nearly all or more than it earns, which is hard to keep up.",
    example: (v) => `About ${pc(v, 0)} of profit goes out as dividends.`,
  },
  {
    key: "totalRevenue", label: "Revenue (TTM)", kind: "cr", group: "Balance sheet & other", important: false,
    what: "The company's total sales over the last 12 months.",
    read: "It is the starting point of profit. Look at it together with growth and margins.",
    example: (v) => `The company sold about ${formatBig(v)} of goods and services in the last 12 months.`,
  },
  {
    key: "ebitda", label: "EBITDA", kind: "cr", group: "Balance sheet & other", important: false,
    what: "Operating profit before interest, tax, depreciation and amortisation, over the last 12 months.",
    read: "A rough measure of the cash profit of the core business. It ignores the cost of keeping equipment up to date, so read it with free cash flow.",
    example: (v) => `The core business earned about ${formatBig(v)} before interest, tax and depreciation.`,
  },
  {
    key: "operatingCashflow", label: "Operating cash flow", kind: "cr", group: "Balance sheet & other", important: false,
    what: "The cash the business generated from its day-to-day operations in the last 12 months.",
    read: "Profit can be influenced by accounting, but cash is real. Healthy companies usually turn profit into cash over time.",
    example: (v) => `Day-to-day operations brought in about ${formatBig(v)} of cash.`,
  },
  {
    key: "freeCashflow", label: "Free cash flow", kind: "cr", group: "Balance sheet & other", important: false,
    what: "Operating cash flow minus what the company spent on equipment and expansion.",
    read: "It is the cash left for dividends, buybacks, debt repayment or new projects. Negative values are common while a company is investing heavily.",
    example: (v) => (v >= 0 ? `About ${formatBig(v)} of cash was left after investing in the business.` : `The company spent about ${formatBig(Math.abs(v))} more than it generated.`),
  },
  {
    key: "cashFlowPerShare", label: "Cash flow / share", kind: "rupee", group: "Balance sheet & other", important: false,
    what: "Operating cash flow divided by the number of shares.",
    read: "Compare it with EPS: if cash flow per share is well above EPS, the business generates more cash than its reported profit suggests.",
    example: (v) => `Each share's slice of operating cash is ₹${fmt(v)}.`,
  },
  {
    key: "totalDebt", label: "Total debt", kind: "cr", group: "Balance sheet & other", important: false,
    what: "All of the company's borrowings, short and long term.",
    read: "Look at it together with cash and earnings: debt is easier to carry when earnings are large and steady.",
    example: (v) => `The company owes about ${formatBig(v)} in total.`,
  },
  {
    key: "totalCash", label: "Cash & equivalents", kind: "cr", group: "Balance sheet & other", important: false,
    what: "Cash and short-term investments that can be used quickly.",
    read: "A large cash pile gives safety and room to invest or pay dividends. Compare it with total debt.",
    example: (v) => `The company holds about ${formatBig(v)} in cash and quick investments.`,
  },
  {
    key: "heldPercentInsiders", label: "Promoter / insider holding", kind: "pct", group: "Balance sheet & other", important: false,
    what: "The share of the company held by its promoters and insiders (directors and senior managers).",
    read: "High holding means the people running the company have a large stake in it. A falling number over time can mean they are selling.",
    example: (v) => `Promoters and insiders hold about ${pc(v)} of the shares.`,
  },
  {
    key: "heldPercentInstitutions", label: "Institutional holding", kind: "pct", group: "Balance sheet & other", important: false,
    what: "The share of the company held by institutions such as mutual funds, insurers and foreign investors.",
    read: "High institutional holding means large professional investors have looked at the company and hold it. It can also mean selling pressure if they exit together.",
    example: (v) => `Institutions hold about ${pc(v)} of the shares.`,
  },
  {
    key: "sharesOutstanding", label: "Shares outstanding", kind: "plain", group: "Balance sheet & other", important: false,
    what: "The total number of shares the company has issued.",
    read: "Multiply by the share price to get market cap. A rising count means new shares were issued, which shrinks each existing share's slice of profit.",
    example: (v) => `The company has issued about ${v >= 1e7 ? `${fmt(v / 1e7)} crore` : fmt(v, 0)} shares.`,
  },
  {
    key: "beta", label: "Beta", kind: "plain", group: "Balance sheet & other", important: false,
    what: "How strongly the stock has tended to move with the overall market. The market itself is 1.",
    read: "Above 1 means the stock has tended to swing more than the market, and below 1 means less. It describes the past and does not predict the future.",
    example: (v) => `When the market moves 1%, this stock has tended to move about ${fmt(v)}% in the same direction.`,
  },
  {
    key: "fiftyTwoWeekChange", label: "1-year price change", kind: "pct", group: "Balance sheet & other", important: false,
    what: "How much the share price has changed over the last 52 weeks.",
    read: "Shows recent momentum. A price that has already risen a lot is not necessarily expensive, and a fall is not necessarily cheap. Read it together with the valuation numbers.",
    example: (v) => `The price is ${upDown(v)} ${pc(v)} over the last year.`,
  },
];

const GROUPS: Group[] = ["Valuation", "Profitability & growth", "Balance sheet & other"];

// The eight big tiles at the top.
const TILE_KEYS = [
  "marketCap", "trailingPE", "trailingEps", "priceToBook",
  "returnOnEquity", "profitMargins", "debtToEquity", "dividendYield",
];

function formatBig(v: number): string {
  if (v >= 1e12) return `₹${fmt(v / 1e12)} lakh crore`;
  if (v >= 1e7) return `₹${fmt(v / 1e7, 0)} crore`;
  return `₹${fmt(v, 0)}`;
}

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

// ---------------------------------------------------------------- Explanation popover
function InfoTip({ def, value, name }: { def: MetricDef; value: number | undefined; name?: string }) {
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const WIDTH = 310;

  const show = () => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - WIDTH - 8, r.left - 24));
    const above = r.bottom + 260 > window.innerHeight && r.top > 280;
    setPos({ left, top: above ? r.top - 8 : r.bottom + 8, above });
  };
  const hide = () => setPos(null);

  useEffect(() => {
    if (!pos) return;
    const close = () => setPos(null);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setPos(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", esc);
    };
  }, [pos]);

  const tipId = `tip-${def.key}`;
  const heading: React.CSSProperties = {
    fontSize: 11, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: "#8b95a5", margin: "10px 0 3px",
  };

  return (
    <span style={{ display: "inline-flex" }}>
      <button
        ref={btnRef}
        type="button"
        aria-label={`What is ${def.label}?`}
        aria-describedby={pos ? tipId : undefined}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={() => (pos ? hide() : show())}
        style={{
          display: "inline-flex", alignItems: "center", justifyContent: "center",
          width: 16, height: 16, padding: 0, borderRadius: "50%",
          border: "1px solid #6b7280", background: "transparent", color: "#9ca3af",
          fontSize: 10, fontWeight: 700, lineHeight: 1, cursor: "help", flexShrink: 0, fontFamily: SANS,
        }}
      >
        i
      </button>
      {pos && (
        <div
          id={tipId}
          role="tooltip"
          style={{
            position: "fixed", left: pos.left, top: pos.top, width: WIDTH,
            transform: pos.above ? "translateY(-100%)" : undefined,
            zIndex: 1000, padding: "14px 16px", borderRadius: 12,
            background: "#0f1623", border: "1px solid #2b3548", boxShadow: "0 12px 32px rgba(0,0,0,0.55)",
            fontFamily: SANS, fontSize: 13, lineHeight: 1.55, color: "#d1d5db", textAlign: "left",
            textTransform: "none", letterSpacing: "normal", fontWeight: 400, pointerEvents: "none",
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 700, color: "#fff" }}>{def.label}</div>
          <div style={heading}>What it is</div>
          <div>{def.what}</div>
          <div style={heading}>How to read it</div>
          <div>{def.read}</div>
          {isNum(value) && (
            <>
              <div style={heading}>{name ? `For ${name}` : "In this case"}</div>
              <div style={{ color: "#fff", fontWeight: 600 }}>{def.example(value)}</div>
            </>
          )}
        </div>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- Tile trend chart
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

// ---------------------------------------------------------------- Component
export default function StockKeyMetrics({ overview }: { overview: KeyMetricsInput }): React.JSX.Element {
  const [showAll, setShowAll] = useState(false);
  const [priceSeries, setPriceSeries] = useState<{ symbol: string; values: number[] } | null>(null);
  const [fetched, setFetched] = useState<{
    symbol: string;
    history: Record<string, number[]>;
    extras: Record<string, number>;
  } | null>(null);

  const sym = overview.symbol;

  // Market cap moves with the share price, so its tile trend uses the last year of daily closes.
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

  // Yearly trends and the extra metrics (published daily with the fundamentals snapshot).
  useEffect(() => {
    if (!sym) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(sym)}/metric-history`);
        if (!res.ok) return;
        const data = await res.json();
        const history = data && typeof data.history === "object" && data.history ? data.history : {};
        const extras = data && typeof data.extras === "object" && data.extras ? data.extras : {};
        if (!cancelled) setFetched({ symbol: sym, history, extras });
      } catch {
        /* tiles without a trend simply stay plain */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sym]);

  const current = fetched && fetched.symbol === sym ? fetched : null;

  // The overview wins; the extras fill what it does not have.
  const valueOf = (key: string): number | undefined => {
    const own = (overview as unknown as Record<string, unknown>)[key];
    if (isNum(own)) return own;
    const extra = current?.extras?.[key];
    return isNum(extra) ? extra : undefined;
  };

  const seriesFor = (key: string): number[] | null => {
    const fromOverview = overview.history?.[key];
    const candidate = Array.isArray(fromOverview) ? fromOverview : current?.history?.[key];
    if (Array.isArray(candidate)) {
      const clean = candidate.filter(isNum);
      if (clean.length > 1) return clean;
    }
    if (key === "marketCap" && priceSeries && priceSeries.symbol === sym) return priceSeries.values;
    return null;
  };

  const present = METRICS.filter((m) => isNum(valueOf(m.key)));
  const hasAny = present.length > 0;
  const hiddenCount = present.filter((m) => !m.important).length;
  const visible = showAll ? present : present.filter((m) => m.important);
  const defOf = (key: string) => METRICS.find((m) => m.key === key) as MetricDef;
  const name = overview.company_name || overview.symbol;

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
          const value = valueOf(key);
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
                <InfoTip def={def} value={value} name={name} />
              </div>
              <div
                style={{
                  fontSize: "clamp(20px, 2.2vw + 10px, 28px)", fontWeight: 700, lineHeight: 1.1,
                  color: isNum(value) ? "#fff" : "#4b5563",
                  fontVariantNumeric: "tabular-nums", letterSpacing: "-0.01em",
                  whiteSpace: "nowrap",
                }}
              >
                {formatValue(def, value, true)}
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
          {showAll ? `All metrics (${present.length})` : "Important metrics"}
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
                {rows.map((m) => {
                  const v = valueOf(m.key);
                  return (
                    <div
                      key={m.key}
                      style={{
                        display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
                        padding: "11px 0", borderBottom: "1px solid var(--color-surface-border)",
                      }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 14, color: "#cbd5e1" }}>
                        {m.label}
                        <InfoTip def={m} value={v} name={name} />
                      </span>
                      <span style={{ fontSize: 15, fontWeight: 700, color: "#fff", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                        {formatValue(m, v)}
                      </span>
                    </div>
                  );
                })}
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
