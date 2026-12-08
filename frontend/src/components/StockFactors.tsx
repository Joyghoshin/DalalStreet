"use client";
import { useEffect, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

type FactorKey = "quality" | "valuation" | "momentum" | "growth" | "lowrisk";

interface Factor {
  score: number;
  history: number[];
}

interface FactorData {
  symbol: string;
  factors: Partial<Record<FactorKey, Factor>>;
  months: string[];
  universe: number | null;
  asOf: string | null;
}

const ORDER: FactorKey[] = ["quality", "valuation", "momentum", "growth", "lowrisk"];

const NAMES: Record<FactorKey, string> = {
  quality: "Quality",
  valuation: "Valuation",
  momentum: "Momentum",
  growth: "Growth",
  lowrisk: "Low risk",
};

const MEANING: Record<FactorKey, string> = {
  quality: "How profitable the company is: return on equity and profit margin.",
  valuation: "How cheap the price looks against earnings and net assets. A high score means cheaper than most.",
  momentum: "How strongly the price has risen over the last 6 months.",
  growth: "How fast sales and earnings per share are growing year on year.",
  lowrisk: "How steady the price has been. A high score means smaller price swings than most.",
};

const STRONG = "#22c55e";
const AVERAGE = "#f59e0b";
const WEAK = "#ef4444";

function isScore(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 10;
}

function bandOf(score: number): { label: string; color: string } {
  if (score >= 7) return { label: "Strong", color: STRONG };
  if (score <= 3) return { label: "Weak", color: WEAK };
  return { label: "Average", color: AVERAGE };
}

function monthLabel(m: string | undefined): string {
  if (!m || !/^\d{4}-\d{2}$/.test(m)) return "";
  const d = new Date(`${m}-01T00:00:00`);
  return Number.isNaN(d.getTime()) ? m : d.toLocaleDateString("en-IN", { month: "short", year: "numeric" });
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** One plain sentence built from the scores. No model involved. */
function summarise(factors: Partial<Record<FactorKey, Factor>>): string {
  const present = ORDER.filter((k) => factors[k]);
  const strong = present.filter((k) => (factors[k] as Factor).score >= 7).map((k) => NAMES[k].toLowerCase());
  const weak = present.filter((k) => (factors[k] as Factor).score <= 3).map((k) => NAMES[k].toLowerCase());
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const be = (n: number) => (n > 1 ? "are" : "is");

  let sentence: string;
  if (present.length > 0 && strong.length === present.length) {
    sentence = "All factors are strong.";
  } else if (present.length > 0 && weak.length === present.length) {
    sentence = "All factors are weak.";
  } else if (strong.length && weak.length) {
    sentence = `${cap(joinNames(strong))} ${be(strong.length)} strong while ${joinNames(weak)} ${weak.length > 1 ? "stay" : "stays"} weak.`;
  } else if (strong.length) {
    sentence = `${cap(joinNames(strong))} ${be(strong.length)} strong; the rest sit in the middle of the range.`;
  } else if (weak.length) {
    sentence = `${cap(joinNames(weak))} ${be(weak.length)} weak; the rest sit in the middle of the range.`;
  } else {
    sentence = "All factors sit in the middle of the range.";
  }
  return `${sentence} The bars show the last 12 months of score history.`;
}

function Histogram({ values, months, color }: { values: number[]; months: string[]; color: string }) {
  const H = 52;
  const barW = 5;
  const gap = 3;
  const W = values.length * barW + (values.length - 1) * gap;
  return (
    <svg
      width="100%"
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`Score over the last ${values.length} months, latest ${values[values.length - 1]} out of 10`}
      style={{ display: "block", maxWidth: 96, minWidth: 48, flex: "1 1 0" }}
    >
      {values.map((v, i) => {
        const h = Math.max(4, (v / 10) * H);
        const latest = i === values.length - 1;
        return (
          <rect
            key={i}
            x={i * (barW + gap)}
            y={H - h}
            width={barW}
            height={h}
            rx={1.5}
            fill={color}
            opacity={latest ? 1 : 0.45}
          >
            <title>{`${monthLabel(months[i]) || `Month ${i + 1}`}: ${v} of 10`}</title>
          </rect>
        );
      })}
    </svg>
  );
}

export default function StockFactors({ symbol }: { symbol: string }): React.JSX.Element {
  const [data, setData] = useState<FactorData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/metric-history`);
        if (!res.ok) throw new Error("no data");
        const body = await res.json();
        const raw = body && typeof body.factors === "object" && body.factors ? body.factors : {};
        const factors: Partial<Record<FactorKey, Factor>> = {};
        for (const key of ORDER) {
          const f = raw[key];
          if (f && isScore(f.score) && Array.isArray(f.history) && f.history.length > 1 && f.history.every(isScore)) {
            factors[key] = { score: f.score, history: f.history };
          }
        }
        const months: string[] = Array.isArray(body?.factor_months) ? body.factor_months.filter((m: unknown) => typeof m === "string") : [];
        const universe = typeof body?.factor_universe === "number" && body.factor_universe > 0 ? body.factor_universe : null;
        const asOf = typeof body?.as_of === "string" ? body.as_of : null;
        if (!cancelled) setData({ symbol, factors, months, universe, asOf });
      } catch {
        if (!cancelled) setData({ symbol, factors: {}, months: [], universe: null, asOf: null });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol]);

  const current = data && data.symbol === symbol ? data : null;
  const present = current ? ORDER.filter((k) => current.factors[k]) : [];

  const heading = (
    <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16 }}>
      <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>Factors</h3>
      <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
    </div>
  );

  if (loading && !current) {
    return (
      <div style={{ fontFamily: SANS }}>
        {heading}
        <div style={{ padding: 24, textAlign: "center", color: "#6b7280", fontSize: 13 }}>Loading factor scores…</div>
      </div>
    );
  }

  if (!current || present.length === 0) {
    return (
      <div style={{ fontFamily: SANS }}>
        {heading}
        <div
          style={{
            padding: 24, textAlign: "center", color: "#8b95a5", fontSize: 14,
            background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14,
          }}
        >
          Factor scores are not available for this stock yet. They are refreshed once a day and need enough price and
          financial history.
        </div>
      </div>
    );
  }

  const asOfText =
    current.asOf && !Number.isNaN(new Date(current.asOf).getTime())
      ? new Date(current.asOf).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
      : null;

  return (
    <div style={{ fontFamily: SANS }}>
      {heading}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 14 }}>
        {present.map((key) => {
          const f = current.factors[key] as Factor;
          const band = bandOf(f.score);
          return (
            <div
              key={key}
              title={MEANING[key]}
              style={{
                background: "var(--color-surface-elevated)",
                border: "1px solid var(--color-surface-border)",
                borderRadius: 14,
                padding: "16px 16px 14px",
                minWidth: 0,
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase", color: "#9ca3af", marginBottom: 10 }}>
                {NAMES[key]}
              </div>
              <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 10 }}>
                <div>
                  <div style={{ fontSize: 38, fontWeight: 700, color: "#fff", lineHeight: 1, fontVariantNumeric: "tabular-nums" }}>
                    {f.score}
                  </div>
                  <div style={{ marginTop: 8, fontSize: 15, fontWeight: 600, color: band.color }}>{band.label}</div>
                </div>
                <Histogram values={f.history} months={current.months} color={band.color} />
              </div>
            </div>
          );
        })}
      </div>

      {/* Derived summary */}
      <div
        style={{
          marginTop: 16, padding: 1, borderRadius: 14,
          background: "linear-gradient(90deg, var(--color-accent), var(--color-profit))",
        }}
      >
        <div style={{ background: "var(--color-surface-elevated)", borderRadius: 13, padding: "14px 18px" }}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: STRONG, marginBottom: 6 }}>
            Derived from the scores
          </div>
          <div style={{ fontSize: 15, lineHeight: 1.5, color: "#f3f4f6" }}>{summarise(current.factors)}</div>
        </div>
      </div>

      {/* Method */}
      <details style={{ marginTop: 12, fontSize: 13, lineHeight: 1.6, color: "#8b95a5" }}>
        <summary style={{ cursor: "pointer", color: "#9ca3af", fontWeight: 600 }}>How are these scores calculated?</summary>
        <div style={{ marginTop: 8 }}>
          <p style={{ margin: "0 0 8px" }}>
            Each factor is a score from 1 to 10: how this stock ranks against{" "}
            {current.universe ? `the ${current.universe} stocks` : "the other stocks"} tracked on DalalStreet, not only
            against its own sector. A 10 means the top tenth. The bars use each month&apos;s prices and the latest annual
            report available at that time, so quality and growth change slowly.
          </p>
          <ul style={{ margin: "0 0 8px", paddingLeft: 18 }}>
            {present.map((k) => (
              <li key={k}>
                <strong style={{ color: "#cbd5e1" }}>{NAMES[k]}:</strong> {MEANING[k]}
              </li>
            ))}
          </ul>
          <p style={{ margin: 0 }}>
            Banks and finance companies are ranked on the same measures as everyone else, which can understate them.
            These scores are for education and are not financial advice.{asOfText ? ` Updated ${asOfText}.` : ""}
          </p>
        </div>
      </details>
    </div>
  );
}
