"use client";
import { useState, useEffect, useRef } from "react";
import { formatINR, formatChange } from "@/lib/formatters";
import StockPriceChart from "./StockPriceChart";
import StockKeyMetrics from "./StockKeyMetrics";
import StockNews from "./StockNews";
import StockAiSummary from "./StockAiSummary";
import StockSparkline from "./StockSparkline";
import StockTicker from "./StockTicker";
import StockFaqs from "./StockFaqs";
import StockFactors from "./StockFactors";
import StockValuation from "./StockValuation";
import StockTechnicals from "./StockTechnicals";
import StockFinancials from "./StockFinancials";
import StockRevenueMix from "./StockRevenueMix";
import StockPeers from "./StockPeers";
import StockOwnership from "./StockOwnership";
import StockEarnings from "./StockEarnings";
import StockEvents from "./StockEvents";
import StockDocuments from "./StockDocuments";
import StockCreditRatings from "./StockCreditRatings";
import StockAbout from "./StockAbout";
import StockJumpBar from "./StockShortcuts";
import AiToolkit from "./AiToolkit";
import CompanyLogo from "./CompanyLogo";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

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
  details_available?: boolean;
  details_source?: string | null;
  details_as_of?: string | null;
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

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia(query);
    setMatches(media.matches);
    const listener = (e: MediaQueryListEvent) => setMatches(e.matches);
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, [query]);
  return matches;
}

function getCapClass(marketCap?: number): string | null {
  if (!isNum(marketCap)) return null;
  // 1 crore = 1e7. Large >= 1,00,000 Cr; Mid >= 30,000 Cr; otherwise Small.
  if (marketCap >= 1e12) return "LARGE CAP";
  if (marketCap >= 3e11) return "MID CAP";
  return "SMALL CAP";
}

const money = (n: number) =>
  `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function RangeBlock({
  label,
  low,
  high,
  current,
}: {
  label: string;
  low: number | undefined;
  high: number | undefined;
  current: number | undefined;
}) {
  const valid = isNum(low) && isNum(high) && isNum(current) && high > low;
  const pct = valid ? Math.max(0, Math.min(100, ((current - low) / (high - low)) * 100)) : 50;

  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: "#9ca3af", marginBottom: 10 }}>{label}</div>
      <div style={{ position: "relative", paddingTop: 2 }}>
        <div
          style={{
            height: 6,
            borderRadius: 3,
            background: valid
              ? "linear-gradient(90deg, #ef4444 0%, #f59e0b 50%, #22c55e 100%)"
              : "var(--color-surface-border)",
            opacity: valid ? 0.95 : 1,
          }}
        />
        {valid && (
          <div
            aria-hidden
            style={{
              position: "absolute",
              left: `${pct}%`,
              top: 10,
              width: 0,
              height: 0,
              transform: "translateX(-50%)",
              borderLeft: "6px solid transparent",
              borderRight: "6px solid transparent",
              borderBottom: "8px solid #e5e7eb",
            }}
          />
        )}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 14 }}>
        <div>
          <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 2 }}>Low</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: "#e5e7eb", fontVariantNumeric: "tabular-nums" }}>
            {isNum(low) ? money(low) : "—"}
          </div>
        </div>
        <div style={{ textAlign: "right" }}>
          <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 2 }}>High</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: "#e5e7eb", fontVariantNumeric: "tabular-nums" }}>
            {isNum(high) ? money(high) : "—"}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function StockDetail({ request }: { request?: { symbol: string; nonce: number } | null }) {
  const [symbol, setSymbol] = useState("");
  const [overview, setOverview] = useState<StockOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isNarrow = useMediaQuery("(max-width: 899px)");
  const barRef = useRef<HTMLDivElement>(null);
  const [stickyH, setStickyH] = useState(96); // height of the frozen top bar, measured below
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const measure = () => setStickyH(Math.ceil(el.getBoundingClientRect().height));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fetchOverview = async (sym: string) => {
    const s = sym.toUpperCase().trim();
    if (!s) return;
    setLoading(true);
    setError(null);
    setOverview(null);
    try {
      const res = await fetch(`${API}/api/stock/${s}/overview`);
      if (!res.ok) {
        if (res.status === 404) throw new Error("Symbol not found");
        throw new Error(`Request failed (${res.status})`);
      }
      const data = await res.json();
      setOverview(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  };

  // A click in the watchlist asks for a stock: fill the search box and load it
  const lastNonce = useRef<number | null>(null);
  useEffect(() => {
    if (!request || lastNonce.current === request.nonce) return;
    lastNonce.current = request.nonce;
    setSymbol(request.symbol);
    fetchOverview(request.symbol);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.nonce]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fetchOverview(symbol);
  };

  const exchangeDisplay = overview?.exchange === "NSI" ? "NSE" : overview?.exchange;
  const capClass = overview ? getCapClass(overview.marketCap) : null;
  const up = overview ? (isNum(overview.change) ? overview.change >= 0 : true) : true;
  const changeColor = up ? "var(--color-profit)" : "var(--color-loss)";

  const asOf =
    overview?.details_as_of && !Number.isNaN(new Date(overview.details_as_of).getTime())
      ? new Date(overview.details_as_of).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
      : null;

  return (
    <div
      style={{
        fontFamily: SANS,
        background: "var(--color-surface-card)",
        border: "1px solid var(--color-surface-border)",
        borderRadius: 16,
        overflow: "clip", // keeps the rounded corners without making a scroll box, so sticky works
        display: "flex",
        flexDirection: "column",
        minHeight: 520,
      }}
    >
      {/* Frozen header: brand and search, then the stock (name, price, mini chart, AI Toolkit). The ticker scrolls away below it. */}
      <div
        ref={barRef}
        style={{
          position: "sticky",
          top: 0,
          zIndex: 40,
          background: "var(--color-surface-card)",
          borderBottom: "1px solid var(--color-surface-border)",
          boxShadow: "0 6px 16px -10px rgba(0,0,0,0.7)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: isNarrow ? 10 : 20,
            padding: isNarrow ? "8px 16px" : "8px 28px",
            background: "var(--color-surface-elevated)",
            borderBottom: "1px solid var(--color-surface-border)",
          }}
        >
          <div style={{ fontSize: isNarrow ? 16 : 18, fontWeight: 800, color: "#fff", letterSpacing: "-0.01em", whiteSpace: "nowrap" }}>
            DalalStreet<span style={{ color: "var(--color-accent)" }}>-</span>AI
          </div>
          <form
            onSubmit={handleSubmit}
            style={{ marginLeft: "auto", display: "flex", gap: 8, flex: isNarrow ? "1 1 auto" : "0 1 380px", minWidth: 0 }}
          >
            <input
              ref={inputRef}
              type="text"
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              placeholder={isNarrow ? "Symbol" : "Search NSE symbol (e.g. RELIANCE, TCS, INFY)"}
              style={{
                flex: 1,
                minWidth: 0,
                padding: "7px 12px",
                fontSize: 14,
                fontFamily: SANS,
                background: "var(--color-surface)",
                border: "1px solid var(--color-surface-border)",
                borderRadius: 8,
                color: "#fff",
                outline: "none",
              }}
              autoFocus
            />
            <button
              type="submit"
              disabled={loading || !symbol.trim()}
              style={{
                padding: "7px 16px",
                borderRadius: 8,
                border: "none",
                cursor: loading || !symbol.trim() ? "not-allowed" : "pointer",
                fontSize: 14,
                fontWeight: 600,
                fontFamily: SANS,
                background: loading || !symbol.trim() ? "#374151" : "var(--color-accent)",
                color: "#fff",
              }}
            >
              {loading ? "…" : "Load"}
            </button>
          </form>
        </div>

        {overview && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: isNarrow ? 12 : 28,
              padding: isNarrow ? "8px 16px" : "10px 28px",
            }}
          >
            <div style={{ minWidth: 0, flex: isNarrow ? "1 1 auto" : "0 1 auto" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <CompanyLogo symbol={overview.symbol} size={isNarrow ? 30 : 38} />
                <h2
                  title={overview.company_name || overview.symbol}
                  style={{
                    margin: 0,
                    fontSize: isNarrow ? 20 : 26,
                    fontWeight: 700,
                    color: "#fff",
                    lineHeight: 1.15,
                    letterSpacing: "-0.01em",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    minWidth: 0,
                  }}
                >
                  {overview.company_name || overview.symbol}
                </h2>
                {capClass && !isNarrow && (
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      letterSpacing: "0.04em",
                      color: "#c7d2fe",
                      background: "color-mix(in srgb, var(--color-accent) 22%, transparent)",
                      border: "1px solid color-mix(in srgb, var(--color-accent) 45%, transparent)",
                      padding: "3px 9px",
                      borderRadius: 999,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {capClass}
                  </span>
                )}
              </div>
              <div style={{ marginTop: 3, fontSize: 12.5, color: "#8b95a5", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {[exchangeDisplay, overview.symbol, overview.sector].filter(Boolean).join(", ")}
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: isNarrow ? 0 : 16, marginLeft: isNarrow ? "auto" : 0, flex: "none" }}>
              <div style={{ textAlign: isNarrow ? "right" : "left" }}>
                <div style={{ fontSize: isNarrow ? 20 : 26, fontWeight: 700, color: "#fff", lineHeight: 1.1, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                  {isNum(overview.price) ? formatINR(overview.price) : "—"}
                </div>
                <div style={{ marginTop: 3, fontSize: isNarrow ? 12.5 : 14, fontWeight: 600, color: changeColor, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                  {isNum(overview.change) && isNum(overview.change_pct)
                    ? isNarrow
                      ? `${overview.change_pct >= 0 ? "+" : ""}${overview.change_pct.toFixed(2)}%`
                      : formatChange(overview.change, overview.change_pct)
                    : ""}
                </div>
              </div>
              {!isNarrow && (
                // The one-month mini chart, shrunk to fit the frozen header
                <div aria-hidden style={{ width: 118, height: 44, flex: "none" }}>
                  <div style={{ transform: "scale(0.79)", transformOrigin: "left top", width: 150, height: 56 }}>
                    <StockSparkline symbol={overview.symbol} />
                  </div>
                </div>
              )}
            </div>

            {!isNarrow && (
              <div style={{ flex: "none", marginLeft: "auto" }}>
                <AiToolkit symbol={overview.symbol} />
              </div>
            )}
          </div>
        )}
      </div>

      <StockTicker
        onSelect={(sym) => {
          setSymbol(sym);
          fetchOverview(sym);
        }}
      />

      {/* Content */}
      <div style={{ flex: 1, padding: isNarrow ? 16 : 28 }}>
        {error && (
          <div
            style={{
              padding: 24,
              textAlign: "center",
              color: "#f87171",
              background: "#7f1d1d20",
              border: "1px solid #7f1d1d",
              borderRadius: 12,
            }}
          >
            {error}
          </div>
        )}

        {loading && !overview && !error && (
          <div style={{ padding: 48, textAlign: "center", color: "#9ca3af", fontSize: 14 }}>Fetching overview…</div>
        )}

        {overview && (
          <div style={{ maxWidth: 1240, margin: "0 auto" }}>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: isNarrow ? "minmax(0, 1fr)" : "minmax(0, 1fr) 340px",
                gap: isNarrow ? 24 : 32,
                alignItems: "start",
              }}
            >
              {/* LEFT: identity, price, AI summary, ranges, chart, metrics */}
              <div style={{ minWidth: 0 }}>

                {/* Price + ranges on the left, AI summary on the right, same height */}
                <div
                  style={{
                    marginTop: 20,
                    display: "grid",
                    gridTemplateColumns: isNarrow ? "minmax(0, 1fr)" : "minmax(0, 1fr) minmax(0, 1fr)",
                    gap: isNarrow ? 24 : 28,
                    alignItems: "stretch",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "flex-end", gap: 20, flexWrap: "wrap" }}>
                      <div>
                        <div
                          style={{
                            fontSize: isNarrow ? 40 : 48,
                            fontWeight: 700,
                            color: "#fff",
                            lineHeight: 1,
                            letterSpacing: "-0.02em",
                            fontVariantNumeric: "tabular-nums",
                          }}
                        >
                          {isNum(overview.price) ? formatINR(overview.price) : "—"}
                        </div>
                        <div
                          style={{
                            marginTop: 10,
                            fontSize: 16,
                            fontWeight: 600,
                            color: changeColor,
                            fontVariantNumeric: "tabular-nums",
                          }}
                        >
                          {isNum(overview.change) && isNum(overview.change_pct)
                            ? formatChange(overview.change, overview.change_pct)
                            : ""}
                        </div>
                      </div>
                      <div style={{ paddingBottom: 2 }}>
                        <StockSparkline symbol={overview.symbol} />
                      </div>
                    </div>

                    <div style={{ marginTop: 26, display: "flex", gap: 24 }}>
                      <RangeBlock label="Day" low={overview.day_low} high={overview.day_high} current={overview.price} />
                      <RangeBlock label="52W" low={overview.week52_low} high={overview.week52_high} current={overview.price} />
                    </div>
                  </div>

                  <div style={{ minWidth: 0 }}>
                    <StockAiSummary symbol={overview.symbol} />
                  </div>
                </div>

                {/* Price chart heading */}
                <div style={{ display: "flex", alignItems: "center", gap: 16, margin: "32px 0 16px" }}>
                  <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>Price chart</h3>
                  <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
                  <StockPriceChart symbol={overview.symbol} />
                  <div id="sec-key-metrics" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockKeyMetrics overview={overview} />
                  </div>
                  <div id="sec-factors" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockFactors symbol={overview.symbol} />
                  </div>
                  <div id="sec-valuation" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockValuation overview={overview} />
                  </div>
                  <div id="sec-technicals" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockTechnicals symbol={overview.symbol} />
                  </div>
                  <div id="sec-financials" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockFinancials symbol={overview.symbol} name={overview.company_name || overview.symbol} />
                  </div>
                  <div id="sec-revenue-mix" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockRevenueMix symbol={overview.symbol} />
                  </div>
                  <div id="sec-peers" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockPeers symbol={overview.symbol} />
                  </div>
                  <div id="sec-ownership" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockOwnership symbol={overview.symbol} />
                  </div>
                  <div id="sec-earnings" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockEarnings symbol={overview.symbol} />
                  </div>
                  <div id="sec-events" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockEvents symbol={overview.symbol} />
                  </div>
                  <div id="sec-documents" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockDocuments symbol={overview.symbol} />
                  </div>
                  <div id="sec-credit" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockCreditRatings symbol={overview.symbol} />
                  </div>
                  <div id="sec-about" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockAbout symbol={overview.symbol} />
                  </div>
                  <div id="sec-faqs" style={{ scrollMarginTop: stickyH + 16 }}>
                    <StockFaqs overview={overview} />
                  </div>
                </div>

                {/* Data note */}
                <div style={{ marginTop: 28, fontSize: 12, color: "#6b7280", lineHeight: 1.6 }}>
                  Price data: {overview.data_source}
                  {overview.timestamp && !Number.isNaN(new Date(overview.timestamp).getTime()) && (
                    <> · updated {new Date(overview.timestamp).toLocaleString("en-IN")}</>
                  )}
                  {overview.details_source === "snapshot" && asOf && <> · fundamentals as of {asOf}</>}
                  {overview.details_available === false && <> · fundamentals temporarily unavailable</>}
                </div>
              </div>

              {/* RIGHT: news, starting at the top next to the header */}
              <div
                style={{
                  // The news stays in view while the left column scrolls with the page.
                  position: isNarrow ? "static" : "sticky",
                  top: stickyH + 12,
                  maxHeight: isNarrow ? "none" : `calc(100vh - ${stickyH + 24}px)`,
                  overflowY: isNarrow ? "visible" : "auto",
                  overscrollBehavior: "contain",
                }}
              >
                <StockNews symbol={overview.symbol} />
              </div>
            </div>
          </div>
        )}

        {overview && <StockJumpBar inset={isNarrow ? 16 : 28} />}

        {!overview && !loading && !error && (
          <div style={{ padding: 48, textAlign: "center", color: "#6b7280", fontSize: 14 }}>
            Enter a symbol above to view stock details
          </div>
        )}
      </div>
    </div>
  );
}
