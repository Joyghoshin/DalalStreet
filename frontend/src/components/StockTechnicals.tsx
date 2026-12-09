"use client";
import { useEffect, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

type Tone = "bullish" | "bearish" | "neutral";

interface Indicator {
  key: string;
  label: string;
  value: number;
  signal: string;
  tone: Tone;
}
interface MovingAverage {
  period: number;
  sma: number | null;
  ema: number | null;
  vs_price: string | null;
}
interface PriceChange {
  period: string;
  change_pct: number;
  low: number;
  high: number;
}
interface VolumeBar {
  date: string;
  volume: number;
  up: boolean;
}
interface Technicals {
  as_of: string;
  price: number;
  summary: { bullish: number; bearish: number; neutral: number; total: number; position: number };
  indicators: Indicator[];
  moving_averages: MovingAverage[];
  pivots: { s3: number; s2: number; s1: number; p: number; r1: number; r2: number; r3: number; basis_date?: string } | null;
  price_change: PriceChange[];
  beta: { period: string; value: number }[];
  volume: { last: number; avg20: number; ratio: number | null; bars: VolumeBar[] } | null;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const TONES: Tone[] = ["bullish", "bearish", "neutral"];

function parse(body: unknown): Technicals | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const s = b.summary as Record<string, unknown> | undefined;
  if (!s || !isNum(b.price) || !Array.isArray(b.indicators)) return null;
  const indicators = (b.indicators as Record<string, unknown>[]).filter(
    (i) => i && typeof i.label === "string" && isNum(i.value) && typeof i.signal === "string" && TONES.includes(i.tone as Tone),
  ) as unknown as Indicator[];
  if (indicators.length === 0) return null;
  const mas = Array.isArray(b.moving_averages)
    ? ((b.moving_averages as Record<string, unknown>[]).filter((m) => m && isNum(m.period)) as unknown as MovingAverage[])
    : [];
  const piv = b.pivots as Record<string, unknown> | null;
  const pivots =
    piv && ["s3", "s2", "s1", "p", "r1", "r2", "r3"].every((k) => isNum(piv[k])) ? (piv as unknown as Technicals["pivots"]) : null;
  const pc = Array.isArray(b.price_change)
    ? ((b.price_change as Record<string, unknown>[]).filter(
        (p) => p && typeof p.period === "string" && isNum(p.change_pct) && isNum(p.low) && isNum(p.high),
      ) as unknown as PriceChange[])
    : [];
  const beta = Array.isArray(b.beta)
    ? ((b.beta as Record<string, unknown>[]).filter((x) => x && typeof x.period === "string" && isNum(x.value)) as unknown as Technicals["beta"])
    : [];
  const v = b.volume as Record<string, unknown> | null;
  const volume =
    v && isNum(v.last) && isNum(v.avg20) && Array.isArray(v.bars)
      ? ({
          last: v.last,
          avg20: v.avg20,
          ratio: isNum(v.ratio) ? v.ratio : null,
          bars: (v.bars as Record<string, unknown>[]).filter((x) => x && isNum(x.volume)) as unknown as VolumeBar[],
        } as Technicals["volume"])
      : null;
  return {
    as_of: typeof b.as_of === "string" ? b.as_of : "",
    price: b.price,
    summary: {
      bullish: Number(s.bullish) || 0,
      bearish: Number(s.bearish) || 0,
      neutral: Number(s.neutral) || 0,
      total: Number(s.total) || indicators.length,
      position: isNum(s.position) ? Math.min(100, Math.max(0, s.position)) : 50,
    },
    indicators,
    moving_averages: mas,
    pivots,
    price_change: pc,
    beta,
    volume,
  };
}

const inr = (n: number, d = 1) => n.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (n: number, d = 1) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${inr(Math.abs(n), d)}`;
const GREEN = "var(--color-profit)";
const RED = "var(--color-loss)";
const toneColor = (t: Tone) => (t === "bullish" ? GREEN : t === "bearish" ? RED : "#d1d5db");

const CARD: React.CSSProperties = {
  background: "var(--color-surface-elevated)",
  border: "1px solid var(--color-surface-border)",
  borderRadius: 14,
  padding: "18px 20px",
  minWidth: 0,
};
const CAPS: React.CSSProperties = { fontSize: 12, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: "#9ca3af" };
const TH: React.CSSProperties = { ...CAPS, fontSize: 11, padding: "8px 0", fontWeight: 600 };

const EXPLAIN: Record<string, string> = {
  rsi: "Relative Strength Index: how fast the price has been rising or falling, from 0 to 100. Above 70 is commonly called overbought, below 30 oversold.",
  macd: "MACD: the gap between a fast and a slow moving average. Bullish when its line is above its signal line, bearish when below.",
  adx: "Average Directional Index: how strong a trend is, whichever way it points. Below 20 means little trend, above 25 a clear one.",
  atr: "Average True Range: the typical daily price swing in rupees. Expanding means swings are larger than their recent average.",
  stoch: "Stochastic %K: where the close sits within the last 14 days' range. Above 80 is commonly called overbought, below 20 oversold.",
  cci: "Commodity Channel Index: how far the price is from its 20-day average. Above +100 is stretched upward, below −100 stretched downward.",
  willr: "Williams %R: where the close sits within the last 14 days' range, from −100 to 0. Above −20 is commonly called overbought, below −80 oversold.",
  roc: "Rate of Change: the percentage move over the last 12 sessions. Positive means the price is higher than 12 sessions ago.",
};

function SignalSummary({ s }: { s: Technicals["summary"] }) {
  return (
    <div style={{ ...CARD, padding: "16px 20px" }}>
      <div style={{ ...CAPS, marginBottom: 10 }}>Signal summary · {s.total} indicators</div>
      <div style={{ display: "flex", alignItems: "center", gap: 20, flexWrap: "wrap" }}>
        <div style={{ position: "relative", flex: "1 1 260px", height: 26, minWidth: 0 }} role="img" aria-label={`${s.bullish} bullish, ${s.bearish} bearish, ${s.neutral} neutral indicators`}>
          <div
            style={{
              position: "absolute", left: 0, right: 0, top: 4, height: 8, borderRadius: 4,
              background: "linear-gradient(90deg, #b4483c 0%, #d9962b 40%, #f2c230 55%, #3fcf8e 100%)",
            }}
          />
          <div
            style={{
              position: "absolute", left: `${s.position}%`, top: 14, transform: "translateX(-50%)",
              width: 0, height: 0, borderLeft: "6px solid transparent", borderRight: "6px solid transparent", borderBottom: "9px solid #fff",
            }}
          />
        </div>
        <div style={{ display: "flex", gap: 18, fontSize: 12, color: "#d1d5db", flexWrap: "wrap" }}>
          {[
            ["Bullish", s.bullish, GREEN],
            ["Bearish", s.bearish, RED],
            ["Neutral", s.neutral, "#f2c230"],
          ].map(([label, n, color]) => (
            <div key={label as string} style={{ textAlign: "left" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: color as string, display: "inline-block" }} />
                {label}
              </div>
              <div style={{ marginLeft: 14, color: "#9ca3af", fontVariantNumeric: "tabular-nums" }}>{n}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function VolumeCard({ v }: { v: NonNullable<Technicals["volume"]> }) {
  const bars = v.bars;
  const max = Math.max(...bars.map((b) => b.volume), v.avg20, 1);
  const H = 96;
  const ratio = v.ratio;
  return (
    <div style={CARD}>
      <div style={CAPS}>Volume vs 20-day average</div>
      <div style={{ marginTop: 10, display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 28, fontWeight: 700, color: "#fff", fontVariantNumeric: "tabular-nums" }}>
          {ratio !== null ? `${inr(ratio, 1)}×` : "—"}
        </span>
        <span style={{ fontSize: 12, color: "#9ca3af" }}>last session vs average</span>
      </div>
      <div style={{ position: "relative", height: H, marginTop: 14, display: "flex", alignItems: "flex-end", gap: 2 }} role="img" aria-label="Daily volume for the last 30 sessions">
        <div
          style={{
            position: "absolute", left: 0, right: 0, bottom: `${(v.avg20 / max) * 100}%`,
            borderTop: "1px dashed rgba(255,255,255,0.35)", pointerEvents: "none",
          }}
        />
        {bars.map((b) => (
          <div
            key={b.date}
            title={`${b.date}: ${b.volume.toLocaleString("en-IN")} shares`}
            style={{
              flex: 1, minWidth: 2, height: `${Math.max(2, (b.volume / max) * 100)}%`, borderRadius: "2px 2px 0 0",
              background: b.up ? "color-mix(in srgb, var(--color-profit) 70%, transparent)" : "color-mix(in srgb, var(--color-loss) 70%, transparent)",
            }}
          />
        ))}
      </div>
      <div style={{ marginTop: 12, fontSize: 12, lineHeight: 1.6, color: "#8b95a5" }}>
        Last {inr(v.last, 0)} · 20-day average {inr(v.avg20, 0)} shares.
        <br />
        Green bar = price closed up that day, red = down. Dashed line = 20-day average.
      </div>
    </div>
  );
}

function PriceChangeCard({ rows, price }: { rows: PriceChange[]; price: number }) {
  return (
    <div style={CARD}>
      <div style={CAPS}>Price-change analysis</div>
      <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 14 }}>
        {rows.map((r) => {
          const span = r.high - r.low;
          const pos = span > 0 ? Math.min(100, Math.max(0, ((price - r.low) / span) * 100)) : 50;
          const up = r.change_pct >= 0;
          return (
            <div key={r.period} title={`${r.period} low ₹${inr(r.low, 2)} to high ₹${inr(r.high, 2)}`}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, fontWeight: 700 }}>
                <span style={{ color: "#e5e7eb" }}>{r.period}</span>
                <span style={{ color: up ? GREEN : RED, fontVariantNumeric: "tabular-nums" }}>{signed(r.change_pct, 1)}%</span>
              </div>
              <div style={{ position: "relative", height: 6, marginTop: 6, background: "rgba(255,255,255,0.08)", borderRadius: 3 }}>
                <div
                  style={{
                    position: "absolute", left: `${pos}%`, top: 10, transform: "translateX(-50%)", width: 0, height: 0,
                    borderLeft: "6px solid transparent", borderRight: "6px solid transparent", borderBottom: "9px solid #fff",
                  }}
                />
              </div>
              <div style={{ height: 12 }} />
            </div>
          );
        })}
      </div>
      <div style={{ fontSize: 12, lineHeight: 1.6, color: "#8b95a5" }}>
        Range = period low to period high
        <br />
        Marker = price now
      </div>
    </div>
  );
}

function BetaCard({ rows }: { rows: Technicals["beta"] }) {
  return (
    <div style={CARD}>
      <div style={CAPS} title="How strongly the stock moved with the Nifty 50 on daily returns. 1.0 moves with the market, above 1 more, below 1 less.">
        Beta ladder
      </div>
      <div style={{ marginTop: 10 }}>
        {rows.map((r, i) => (
          <div
            key={r.period}
            style={{
              display: "flex", justifyContent: "space-between", padding: "9px 0", fontSize: 13,
              borderTop: i === 0 ? "none" : "1px solid var(--color-surface-border)",
            }}
          >
            <span style={{ color: "#e5e7eb", fontWeight: 600 }}>{r.period}</span>
            <span style={{ color: "#fff", fontVariantNumeric: "tabular-nums" }}>{r.value < 0 ? "−" : ""}{inr(Math.abs(r.value), 2)}</span>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 8, fontSize: 12, lineHeight: 1.6, color: "#8b95a5" }}>Against the Nifty 50, on daily returns.</div>
    </div>
  );
}

function IndicatorsTable({ rows }: { rows: Indicator[] }) {
  return (
    <div style={CARD}>
      <div style={CAPS}>Indicators</div>
      <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 6, fontSize: 14, fontVariantNumeric: "tabular-nums" }}>
        <thead>
          <tr>
            <th style={{ ...TH, textAlign: "left" }}>Indicator</th>
            <th style={{ ...TH, textAlign: "right" }}>Value</th>
            <th style={{ ...TH, textAlign: "right" }}>Signal</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const dec = r.key === "cci" ? 0 : r.key === "atr" || r.key === "macd" ? 2 : 1;
            const showSign = r.key === "macd" || r.key === "cci" || r.key === "roc";
            return (
              <tr key={r.key} style={{ borderTop: "1px solid var(--color-surface-border)" }}>
                <td style={{ padding: "11px 0" }}>
                  <span
                    title={EXPLAIN[r.key]}
                    style={{ color: "#d1d5db", fontWeight: 500, textDecoration: "underline dotted #6b7280", textUnderlineOffset: 3, cursor: "help" }}
                  >
                    {r.label}
                  </span>
                </td>
                <td style={{ padding: "11px 0", textAlign: "right", color: "#fff", fontWeight: 600 }}>
                  {showSign ? signed(r.value, dec) : inr(r.value, dec)}
                </td>
                <td style={{ padding: "11px 0", textAlign: "right", fontSize: 12, fontWeight: 700, letterSpacing: "0.03em", color: toneColor(r.tone) }}>
                  {r.signal}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MovingAverages({ rows, price }: { rows: MovingAverage[]; price: number }) {
  return (
    <div style={CARD}>
      <div style={CAPS}>Moving averages · price ₹{inr(price, 2)}</div>
      <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 6, fontSize: 14, fontVariantNumeric: "tabular-nums" }}>
        <thead>
          <tr>
            <th style={{ ...TH, textAlign: "left" }}>Period</th>
            <th style={{ ...TH, textAlign: "right" }}>SMA</th>
            <th style={{ ...TH, textAlign: "right" }}>EMA</th>
            <th style={{ ...TH, textAlign: "right" }}>vs price</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.period} style={{ borderTop: "1px solid var(--color-surface-border)" }}>
              <td style={{ padding: "11px 0", color: "#d1d5db" }}>{m.period}</td>
              <td style={{ padding: "11px 0", textAlign: "right", color: m.sma === null ? "#6b7280" : "#fff", fontWeight: 600 }}>{m.sma === null ? "—" : inr(m.sma, 1)}</td>
              <td style={{ padding: "11px 0", textAlign: "right", color: m.ema === null ? "#6b7280" : "#fff", fontWeight: 600 }}>{m.ema === null ? "—" : inr(m.ema, 1)}</td>
              <td
                style={{
                  padding: "11px 0", textAlign: "right", fontSize: 12, fontWeight: 700, letterSpacing: "0.03em",
                  color: m.vs_price === "ABOVE" ? GREEN : m.vs_price === "BELOW" ? RED : m.vs_price === "MIXED" ? "#d1d5db" : "#6b7280",
                }}
              >
                {m.vs_price ?? "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ marginTop: 8, fontSize: 12, lineHeight: 1.6, color: "#8b95a5" }}>
        A 300-day average needs about 15 months of prices, so it is left out for newer listings.
      </div>
    </div>
  );
}

function Pivots({ p, price }: { p: NonNullable<Technicals["pivots"]>; price: number }) {
  const levels = [
    ["S3", p.s3],
    ["S2", p.s2],
    ["S1", p.s1],
    ["P", p.p],
    ["R1", p.r1],
    ["R2", p.r2],
    ["R3", p.r3],
  ] as const;
  const vals = levels.map((l) => l[1]);
  let pos = 0;
  if (price >= vals[vals.length - 1]) pos = 100;
  else if (price > vals[0]) {
    for (let i = 0; i < vals.length - 1; i++) {
      if (price >= vals[i] && price < vals[i + 1]) {
        const span = vals[i + 1] - vals[i];
        pos = ((i + (span > 0 ? (price - vals[i]) / span : 0)) / (vals.length - 1)) * 100;
        break;
      }
    }
  }
  return (
    <div style={CARD}>
      <div style={CAPS}>Pivots classic{p.basis_date ? <span style={{ textTransform: "none", letterSpacing: 0, fontWeight: 400, color: "#6b7280" }}> · from {p.basis_date}</span> : null}</div>
      <div style={{ position: "relative", margin: "30px 6px 0" }}>
        <div
          style={{
            position: "absolute", left: -6, right: -6, top: -2, transform: "none", height: 9, borderRadius: 5,
            background: "linear-gradient(90deg, #b4483c 0%, #d9962b 35%, #f2c230 50%, #3fcf8e 100%)",
          }}
        />
        <div style={{ height: 7 }} />
        <div
          style={{
            position: "absolute", left: `${pos}%`, top: -28, transform: "translateX(-50%)", background: RED, color: "#fff",
            fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 4, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums",
          }}
        >
          PRICE {inr(price, 1)}
        </div>
        <div style={{ position: "absolute", left: `${pos}%`, top: -4, width: 2, height: 13, background: "#fff", transform: "translateX(-50%)" }} />
        <div style={{ display: "flex", justifyContent: "space-between", marginTop: 14 }}>
          {levels.map(([name, v]) => (
            <div key={name} style={{ textAlign: "center", fontSize: 10, color: name === "P" ? "#fff" : "#9ca3af", fontVariantNumeric: "tabular-nums", flex: 1 }}>
              <div style={{ fontWeight: 700 }}>{name}</div>
              <div style={{ marginTop: 2 }}>{inr(v, price < 100 ? 1 : 0)}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function StockTechnicals({ symbol }: { symbol: string }): React.JSX.Element {
  const [data, setData] = useState<Technicals | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "none">("loading");

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    setData(null);
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/technicals`);
        if (!res.ok) throw new Error(String(res.status));
        const parsed = parse(await res.json());
        if (cancelled) return;
        if (parsed) {
          setData(parsed);
          setState("ok");
        } else setState("none");
      } catch {
        if (!cancelled) setState("none");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [symbol]);

  const heading = (
    <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16 }}>
      <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>Technicals</h3>
      <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
    </div>
  );

  if (state !== "ok" || !data) {
    return (
      <div style={{ fontFamily: SANS }}>
        {heading}
        <div
          style={{
            padding: 24, textAlign: "center", color: state === "loading" ? "#6b7280" : "#8b95a5", fontSize: 14,
            background: state === "loading" ? "transparent" : "var(--color-surface-elevated)",
            border: state === "loading" ? "none" : "1px solid var(--color-surface-border)", borderRadius: 14,
          }}
        >
          {state === "loading"
            ? "Loading technicals…"
            : "Technicals are not available for this stock right now. They need about two years of daily prices and refresh every 15 minutes."}
        </div>
      </div>
    );
  }

  const cards: React.ReactNode[] = [];
  if (data.volume) cards.push(<VolumeCard key="vol" v={data.volume} />);
  if (data.price_change.length > 0) cards.push(<PriceChangeCard key="pc" rows={data.price_change} price={data.price} />);
  if (data.beta.length > 0) cards.push(<BetaCard key="beta" rows={data.beta} />);

  return (
    <div style={{ fontFamily: SANS }}>
      {heading}
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <SignalSummary s={data.summary} />

        {cards.length > 0 && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: 16 }}>{cards}</div>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))", gap: 16, alignItems: "start" }}>
          <IndicatorsTable rows={data.indicators} />
          <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
            {data.moving_averages.length > 0 && <MovingAverages rows={data.moving_averages} price={data.price} />}
            {data.pivots && <Pivots p={data.pivots} price={data.price} />}
          </div>
        </div>

        <div style={{ fontSize: 12, color: "#6b7280", lineHeight: 1.6 }}>
          Calculated from daily prices{data.as_of ? ` up to ${data.as_of}` : ""}, adjusted for splits and dividends. These describe what the price has been
          doing; they are not a recommendation to buy or sell.
        </div>
      </div>
    </div>
  );
}
