"use client";

import { useId, useMemo } from "react";

export interface RrgEntry {
  name: string; kind: string; members: number; ratio: number; momentum: number; quadrant: string; previous: string | null;
  since: string; periods: number; day_pct: number | null; path_ratio: (number | null)[]; path_momentum: (number | null)[];
  headline?: string; company?: string;
}
export interface SectorsResp { available: boolean; benchmark: string; timeframe: string; asof: string; dates: string[]; counts: Record<string, number>; sectors: RrgEntry[]; }
export interface StocksResp { available: boolean; sector: string; kind: string; benchmark: string; timeframe: string; asof: string; dates: string[];
  counts: Record<string, number>; summary: RrgEntry | null; movers: { symbol: string; day_pct: number }[]; stocks: RrgEntry[]; }
export interface StockRrgResp { available: boolean; symbol: string; benchmark?: string; asof?: string; dates?: string[]; stock?: RrgEntry | null; sector?: RrgEntry | null; }

export const QUADRANTS = ["Leading", "Weakening", "Lagging", "Improving"] as const;
export const QUAD_COLOR: Record<string, string> = { Leading: "#4ade80", Weakening: "#fbbf24", Lagging: "#f87171", Improving: "#60a5fa" };
const QUAD_RGB: Record<string, string> = { Leading: "34,197,94", Weakening: "245,158,11", Lagging: "239,68,68", Improving: "59,130,246" };
// Fixed order, assigned by an item's place in the alphabetical list, so a colour follows its name when others are hidden.
export const PALETTE = ["#4ade80", "#38bdf8", "#f59e0b", "#f472b6", "#a78bfa", "#f87171", "#2dd4bf", "#fb923c", "#60a5fa", "#e879f9", "#a3e635", "#facc15"];

export function quadrantOf(r: number | null | undefined, m: number | null | undefined): string | null {
  if (typeof r !== "number" || typeof m !== "number") return null;
  if (r >= 100) return m >= 100 ? "Leading" : "Weakening";
  return m >= 100 ? "Improving" : "Lagging";
}

export interface RrgSeries { id: string; label: string; color: string; ratio: (number | null)[]; mom: (number | null)[]; bold?: boolean; dim?: boolean; }

interface Props {
  series: RrgSeries[];
  upto: number;          // index of the last point drawn
  tail: number;          // how many points of trail
  zoom?: number;
  compact?: boolean;
  selected?: string | null;
  onSelect?: (id: string) => void;
  ariaLabel?: string;
}

const MUTED = "#8b95a5";

export default function RrgChart({ series, upto, tail, zoom = 1, compact = false, selected = null, onSelect, ariaLabel }: Props): React.JSX.Element {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const W = compact ? 400 : 960, H = compact ? 250 : 540;
  const ml = compact ? 10 : 50, mr = compact ? 10 : 18, mt = compact ? 10 : 18, mb = compact ? 22 : 40;
  const pw = W - ml - mr, ph = H - mt - mb;

  // Axes are centred on 100 so the quadrant cross stays in the middle. The span follows the typical spread of all the data
  // (90th percentile, so one old spike does not squash today) and always stretches to hold every point being drawn.
  const { hx, hy } = useMemo(() => {
    const devs = (pick: (s: RrgSeries) => (number | null)[], drawn: boolean) => {
      const out: number[] = [];
      for (const s of series) {
        const a = pick(s);
        const end = Math.min(upto, a.length - 1);
        const from = drawn ? Math.max(0, end - tail + 1) : 0;
        for (let i = from; i <= (drawn ? end : a.length - 1); i++) { const v = a[i]; if (typeof v === "number") out.push(Math.abs(v - 100)); }
      }
      return out.sort((p, q) => p - q);
    };
    const span = (pick: (s: RrgSeries) => (number | null)[]) => {
      const all = devs(pick, false), now = devs(pick, true);
      const p90 = all.length ? all[Math.min(all.length - 1, Math.floor(all.length * 0.9))] : 0;
      const top = now.length ? now[now.length - 1] : 0;
      return Math.max(0.5, p90 * 1.2, top * 1.15);
    };
    return { hx: span(s => s.ratio) / zoom, hy: span(s => s.mom) / zoom };
  }, [series, zoom, upto, tail]);

  const sx = (x: number) => ml + ((x - (100 - hx)) / (2 * hx)) * pw;
  const sy = (y: number) => mt + (1 - (y - (100 - hy)) / (2 * hy)) * ph;
  const cx = sx(100), cy = sy(100);

  const heads: { id: string; x: number; y: number; label: string; color: string; bold: boolean; dim: boolean; text: string }[] = [];
  const trails = series.map(s => {
    const end = Math.min(upto, s.ratio.length - 1);
    const pts: { x: number; y: number }[] = [];
    for (let i = Math.max(0, end - tail + 1); i <= end; i++) {
      const r = s.ratio[i], m = s.mom[i];
      if (typeof r === "number" && typeof m === "number") pts.push({ x: sx(r), y: sy(m) });
    }
    const last = end >= 0 ? { r: s.ratio[end], m: s.mom[end] } : null;
    if (pts.length && last && typeof last.r === "number" && typeof last.m === "number") {
      const q = quadrantOf(last.r, last.m) || "";
      const dim = !!s.dim || (selected != null && selected !== s.id);
      heads.push({ id: s.id, x: pts[pts.length - 1].x, y: pts[pts.length - 1].y, label: s.label, color: s.color, bold: !!s.bold, dim,
        text: `${s.label}: ${q}, RS-Ratio ${last.r.toFixed(1)}, RS-Momentum ${last.m.toFixed(1)}` });
    }
    return { s, pts };
  });

  // Keep labels from sitting on top of each other: push down until each is 12px clear of the one above.
  const gap = compact ? 11 : 13;
  // With many dots, label only the selected one and the six furthest from the centre; the rest show their name on hover.
  const dense = heads.length > 12;
  const far = new Set([...heads].sort((a, b) => Math.hypot(b.x - cx, b.y - cy) - Math.hypot(a.x - cx, a.y - cy)).slice(0, 6).map(h => h.id));
  const labelled = (id: string) => !dense || far.has(id) || id === selected;
  const sorted = heads.filter(h => labelled(h.id)).sort((a, b) => a.y - b.y);
  const labelY = new Map<string, number>();
  let prev = -1e9;
  for (const h of sorted) { const y = Math.max(h.y + 4, prev + gap); labelY.set(h.id, y); prev = y; }

  const fmt = (v: number) => v.toFixed(1);
  const xTicks = [100 - hx, 100 - hx / 2, 100, 100 + hx / 2, 100 + hx];
  const yTicks = [100 - hy, 100 - hy / 2, 100, 100 + hy / 2, 100 + hy];
  const qFont = compact ? 9 : 17;
  const qPad = compact ? 8 : 18;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel || "Relative rotation graph"}
      style={{ width: "100%", height: "auto", display: "block", borderRadius: 12, background: "#05080b", border: "1px solid var(--color-surface-border)" }}>
      <defs>
        {QUADRANTS.map(q => {
          const left = q === "Improving" || q === "Lagging", top = q === "Improving" || q === "Leading";
          return (
            <linearGradient key={q} id={`${uid}${q}`} x1={left ? 0 : 1} y1={top ? 0 : 1} x2={left ? 1 : 0} y2={top ? 1 : 0}>
              <stop offset="0" stopColor={`rgb(${QUAD_RGB[q]})`} stopOpacity="0.30" />
              <stop offset="0.85" stopColor={`rgb(${QUAD_RGB[q]})`} stopOpacity="0" />
            </linearGradient>
          );
        })}
        <clipPath id={`${uid}clip`}><rect x={ml} y={mt} width={pw} height={ph} /></clipPath>
      </defs>

      <rect x={ml} y={mt} width={cx - ml} height={cy - mt} fill={`url(#${uid}Improving)`} />
      <rect x={cx} y={mt} width={ml + pw - cx} height={cy - mt} fill={`url(#${uid}Leading)`} />
      <rect x={ml} y={cy} width={cx - ml} height={mt + ph - cy} fill={`url(#${uid}Lagging)`} />
      <rect x={cx} y={cy} width={ml + pw - cx} height={mt + ph - cy} fill={`url(#${uid}Weakening)`} />

      <g fontSize={qFont} fontWeight={600} letterSpacing="0.14em" fillOpacity={0.6}>
        <text x={ml + qPad} y={mt + qPad + qFont * 0.6} fill={QUAD_COLOR.Improving}>IMPROVING</text>
        <text x={ml + pw - qPad} y={mt + qPad + qFont * 0.6} fill={QUAD_COLOR.Leading} textAnchor="end">LEADING</text>
        <text x={ml + qPad} y={mt + ph - qPad} fill={QUAD_COLOR.Lagging}>LAGGING</text>
        <text x={ml + pw - qPad} y={mt + ph - qPad} fill={QUAD_COLOR.Weakening} textAnchor="end">WEAKENING</text>
      </g>

      <line x1={cx} y1={mt} x2={cx} y2={mt + ph} stroke="#3b4350" strokeDasharray="4 4" />
      <line x1={ml} y1={cy} x2={ml + pw} y2={cy} stroke="#3b4350" strokeDasharray="4 4" />

      {!compact && (
        <g fontSize={10.5} fill={MUTED} style={{ fontVariantNumeric: "tabular-nums" }}>
          {xTicks.map((t, i) => <text key={`x${i}`} x={sx(t)} y={mt + ph + 15} textAnchor="middle">{fmt(t)}</text>)}
          {yTicks.map((t, i) => <text key={`y${i}`} x={ml - 8} y={sy(t) + 3.5} textAnchor="end">{fmt(t)}</text>)}
          <text x={ml + pw / 2} y={H - 6} textAnchor="middle" fontSize={11.5}>RS-Ratio (relative strength vs Nifty 50)</text>
          <text transform={`translate(12 ${mt + ph / 2}) rotate(-90)`} textAnchor="middle" fontSize={11.5}>RS-Momentum</text>
        </g>
      )}
      {compact && (
        <g fontSize={9} fill={MUTED}>
          <text x={ml + pw / 2} y={H - 6} textAnchor="middle">Relative strength →</text>
        </g>
      )}

      <g clipPath={`url(#${uid}clip)`}>
        {trails.map(({ s, pts }) => {
          const dim = !!s.dim || (selected != null && selected !== s.id);
          return pts.length ? (
            <g key={s.id} opacity={dim ? 0.22 : 1}>
              {pts.length > 1 && <polyline points={pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")} fill="none" stroke={s.color}
                strokeWidth={s.bold ? 2.4 : 1.6} strokeLinejoin="round" strokeLinecap="round" opacity={0.9} />}
              {pts.slice(0, -1).map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={compact ? 1.8 : 2.3} fill={s.color} />)}
            </g>
          ) : null;
        })}
      </g>

      {heads.map(h => {
        const nearRight = h.x > ml + pw - (compact ? 70 : 90);
        const showLabel = labelled(h.id);
        const ly = labelY.get(h.id) ?? h.y + 4;
        const r = h.bold ? (compact ? 5.5 : 7) : (compact ? 4.5 : 5.5);
        const clickable = !!onSelect;
        return (
          <g key={h.id} opacity={h.dim ? 0.3 : 1} tabIndex={clickable ? 0 : undefined} role={clickable ? "button" : undefined} aria-label={h.text}
            style={{ cursor: clickable ? "pointer" : "default", outline: "none" }}
            onClick={clickable ? () => onSelect!(h.id) : undefined}
            onKeyDown={clickable ? e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect!(h.id); } } : undefined}>
            <title>{h.text}</title>
            <circle cx={h.x} cy={h.y} r={r} fill={h.color} stroke="#05080b" strokeWidth={2} />
            {showLabel && Math.abs(ly - 4 - h.y) > 10 && <line x1={h.x} y1={h.y} x2={nearRight ? h.x - r - 2 : h.x + r + 2} y2={ly - 4} stroke={h.color} strokeOpacity={0.6} />}
            {showLabel && <text x={nearRight ? h.x - r - 4 : h.x + r + 4} y={ly} textAnchor={nearRight ? "end" : "start"} fontSize={compact ? 10 : 11.5} fontWeight={700}
              fill="#fff" stroke="#05080b" strokeWidth={3} paintOrder="stroke" strokeLinejoin="round">{h.label}</text>}
          </g>
        );
      })}
    </svg>
  );
}
