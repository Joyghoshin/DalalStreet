"use client";
import { useState, useEffect, useRef } from "react";
import { formatINR, formatChange } from "@/lib/formatters";
import StockPriceChart from "./StockPriceChart";
import StockKeyMetrics from "./StockKeyMetrics";
import StockNews from "./StockNews";
import StockAiSummary from "./StockAiSummary";
import StockSparkline from "./StockSparkline";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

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

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia(query);
    if (media.matches !== matches) setMatches(media.matches);
    const listener = (e: MediaQueryListEvent) => setMatches(e.matches);
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, [matches, query]);
  return matches;
}

function getCapClass(marketCap?: number): string | null {
  if (marketCap === undefined || marketCap === null) return null;
  // Approximate thresholds in rupees (1 crore = 1e7)
  // LARGE CAP: >= 1,00,000 crore (1e12)
  // MID CAP: 30,000 - 1,00,000 crore (3e11 - 1e12)
  // SMALL CAP: < 30,000 crore
  if (marketCap >= 1e12) return "LARGE CAP";
  if (marketCap >= 3e11) return "MID CAP";
  return "SMALL CAP";
}

export default function StockDetail() {
  const [symbol, setSymbol] = useState("");
  const [overview, setOverview] = useState<StockOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isNarrow = useMediaQuery("(max-width: 899px)");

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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fetchOverview(symbol);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      fetchOverview(symbol);
    }
  };

  const exchangeDisplay = overview?.exchange === "NSI" ? "NSE" : overview?.exchange;
  const capClass = overview ? getCapClass(overview.marketCap) : null;

  const renderRangeBar = (
    label: string,
    low: number | undefined,
    high: number | undefined,
    current: number | undefined,
    unit: string = "₹"
  ) => {
    if (low === undefined || high === undefined || current === undefined || low === high) {
      return (
        <div style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#6b7280", marginBottom: 4 }}>
            <span>{label}</span>
            <span>N/A</span>
          </div>
          <div style={{ height: 6, background: "#1f2937", borderRadius: 3, position: "relative" }}>
            <div style={{ position: "absolute", top: -2, left: "50%", transform: "translateX(-50%)", width: 10, height: 10, background: "#6b7280", borderRadius: "50%", border: "2px solid var(--color-surface-card)" }} />
          </div>
        </div>
      );
    }

    const pct = ((current - low) / (high - low)) * 100;
    const clampedPct = Math.max(0, Math.min(100, pct));

    return (
      <div style={{ marginBottom: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "#6b7280", marginBottom: 4 }}>
          <span>{label}</span>
          <span>{unit}{low.toLocaleString("en-IN")} — {unit}{high.toLocaleString("en-IN")}</span>
        </div>
        <div style={{ height: 6, background: "#1f2937", borderRadius: 3, position: "relative", overflow: "visible" }}>
          <div style={{
            position: "absolute",
            left: `${clampedPct}%`,
            top: -2,
            transform: "translateX(-50%)",
            width: 10,
            height: 10,
            background: "var(--color-accent)",
            borderRadius: "50%",
            border: "2px solid var(--color-surface-card)",
            boxShadow: "0 0 0 2px var(--color-accent)",
            zIndex: 2,
          }} />
          <div style={{
            position: "absolute",
            left: `${clampedPct}%`,
            top: 14,
            transform: "translateX(-50%)",
            fontSize: 10,
            fontFamily: "monospace",
            color: "var(--color-accent)",
            fontWeight: 600,
            whiteSpace: "nowrap",
          }}>
            {unit}{current.toLocaleString("en-IN")}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div style={{
      background: "var(--color-surface-card)",
      border: "1px solid var(--color-surface-border)",
      borderRadius: 16,
      overflow: "hidden",
      display: "flex",
      flexDirection: "column",
      height: "100%",
      minHeight: 520,
    }}>
      {/* Search header */}
      <div style={{
        padding: "16px",
        borderBottom: "1px solid var(--color-surface-border)",
        background: "var(--color-surface-elevated)",
      }}>
        <form onSubmit={handleSubmit} style={{ display: "flex", gap: 8, maxWidth: 400 }}>
          <input
            ref={inputRef}
            type="text"
            value={symbol}
            onChange={(e) => setSymbol(e.target.value.toUpperCase())}
            onKeyDown={handleKeyDown}
            placeholder="Enter NSE symbol (e.g., RELIANCE, TCS, INFY)..."
            style={{
              flex: 1,
              padding: "10px 14px",
              fontSize: 13,
              fontFamily: "monospace",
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
              padding: "10px 20px",
              borderRadius: 8,
              border: "none",
              cursor: loading || !symbol.trim() ? "not-allowed" : "pointer",
              fontSize: 13,
              fontWeight: 700,
              fontFamily: "monospace",
              background: loading || !symbol.trim() ? "#374151" : "var(--color-accent)",
              color: "#fff",
              transition: "all 0.15s",
            }}
          >
            {loading ? "Loading…" : "Load"}
          </button>
        </form>
      </div>

      {/* Content */}
      <div style={{ flex: 1, padding: 24, overflow: "auto" }}>
        {error && (
          <div style={{
            padding: "24px",
            textAlign: "center",
            color: "#f87171",
            background: "#7f1d1d20",
            border: "1px solid #7f1d1d",
            borderRadius: 12,
            fontFamily: "monospace",
          }}>
            {error}
          </div>
        )}

        {loading && !overview && !error && (
          <div style={{
            padding: "48px",
            textAlign: "center",
            color: "#9ca3af",
            fontSize: 14,
          }}>
            Fetching overview…
          </div>
        )}

        {overview && (
          <div style={{ maxWidth: 1200, margin: "0 auto" }}>
            {/* Header with company info */}
            <div style={{ marginBottom: 24 }}>
              <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, flexWrap: "wrap", marginBottom: 16 }}>
                <div style={{ minWidth: 0 }}>
                  <h2 style={{ margin: "0 0 4px", fontSize: 28, fontWeight: 700, color: "#fff", lineHeight: 1.2 }}>
                    {overview.company_name}
                  </h2>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 13, color: "#9ca3af", fontFamily: "monospace" }}>
                    <span>{exchangeDisplay}</span>
                    <span style={{ color: "#374151" }}>·</span>
                    <span>{overview.symbol}</span>
                    {overview.sector && (
                      <>
                        <span style={{ color: "#374151" }}>·</span>
                        <span>{overview.sector}</span>
                      </>
                    )}
                  </div>
                </div>
                {capClass && (
                  <span style={{
                    fontSize: 11,
                    fontWeight: 700,
                    fontFamily: "monospace",
                    color: "#fff",
                    background: "var(--color-accent)",
                    padding: "4px 10px",
                    borderRadius: 6,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}>
                    {capClass}
                  </span>
                )}
              </div>

              {/* Price and change + sparkline */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 24, flexWrap: "wrap" }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 16, flexWrap: "wrap" }}>
                  <div style={{ fontSize: 56, fontWeight: 700, fontFamily: "monospace", color: "#fff", lineHeight: 1 }}>
                    {formatINR(overview.price)}
                  </div>
                  <div style={{
                    fontSize: 20,
                    fontWeight: 600,
                    fontFamily: "monospace",
                    color: overview.change >= 0 ? "var(--color-profit)" : "var(--color-loss)",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                  }}>
                    {formatChange(overview.change, overview.change_pct)}
                  </div>
                </div>
                <div style={{ flexShrink: 0 }}>
                  <StockSparkline symbol={overview.symbol} />
                </div>
              </div>

              {/* Data source badge */}
              <div style={{ marginTop: 12, fontSize: 11, color: "#6b7280", fontFamily: "monospace" }}>
                Data source: <span style={{ color: "#9ca3af" }}>{overview.data_source}</span>
                {overview.timestamp && (
                  <> · Updated <span style={{ color: "#9ca3af" }}>{new Date(overview.timestamp).toLocaleString()}</span></>
                )}
              </div>
            </div>

            {/* Main column + Right column */}
            <div style={{
              display: "grid",
              gridTemplateColumns: isNarrow ? "1fr" : "minmax(0, 72%) minmax(0, 28%)",
              gap: 24,
              alignItems: "start",
            }}>
              {/* Main column */}
              <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
                {/* Range bars */}
                <div style={{
                  background: "var(--color-surface-elevated)",
                  border: "1px solid var(--color-surface-border)",
                  borderRadius: 12,
                  padding: 20,
                }}>
                  <h3 style={{ margin: "0 0 16px", fontSize: 12, fontWeight: 600, color: "#9ca3af", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                    Price Ranges
                  </h3>
                  <div style={{ display: "grid", gap: 16 }}>
                    {renderRangeBar("Day Range", overview.day_low, overview.day_high, overview.price)}
                    {renderRangeBar("52-Week Range", overview.week52_low, overview.week52_high, overview.price)}
                  </div>
                </div>

                {/* Price Chart */}
                <div>
                  <h3 style={{ margin: "0 0 12px", fontSize: 12, fontWeight: 600, color: "#9ca3af", textTransform: "uppercase", letterSpacing: "0.05em" }}>
                    Price Chart
                  </h3>
                  <StockPriceChart symbol={overview.symbol} />
                </div>

                {/* Key Metrics */}
                <div>
                  <StockKeyMetrics overview={overview} />
                </div>
              </div>

              {/* Right column (sticky) */}
              <div style={{
                position: "sticky",
                top: 16,
                maxHeight: "calc(100vh - 40px)",
                overflowY: "auto",
                display: "flex",
                flexDirection: "column",
                gap: 24,
              }}>
                {/* News Panel */}
                <div>
                  <StockNews symbol={overview.symbol} />
                </div>

                {/* AI Summary */}
                <div>
                  <StockAiSummary symbol={overview.symbol} />
                </div>
              </div>
            </div>
          </div>
        )}

        {!overview && !loading && !error && (
          <div style={{
            padding: "48px",
            textAlign: "center",
            color: "#6b7280",
            fontSize: 14,
          }}>
            Enter a symbol above to view stock details
          </div>
        )}
      </div>
    </div>
  );
}
