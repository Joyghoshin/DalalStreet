"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import CompanyLogo from "./CompanyLogo";
import RrgChart, { PALETTE, QUADRANTS, QUAD_COLOR, quadrantOf } from "./RrgChart";
import type { RrgEntry, SectorsResp, StocksResp } from "./RrgChart";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const MUTED = "#8b95a5";

type Tf = "daily" | "weekly";

function useFetch<T>(url: string | null) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: !!url });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!url) { setState({ data: null, error: null, loading: false }); return; }
    let alive = true;
    setState({ data: null, error: null, loading: true });
    fetch(url)
      .then(r => { if (!r.ok) throw new Error(r.status === 503 ? "Rotation data has not been built yet" : `Request failed (${r.status})`); return r.json(); })
      .then(d => { if (alive) setState({ data: d, error: null, loading: false }); })
      .catch(e => { if (alive) setState({ data: null, error: e instanceof Error ? e.message : "Failed to load", loading: false }); });
    return () => { alive = false; };
  }, [url, tick]);
  return { ...state, retry: () => setTick(n => n + 1) };
}

function useWide(min = 1000) {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const on = () => setWide(window.innerWidth >= min);
    on();
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, [min]);
  return wide;
}

const fmtDate = (iso: string | undefined) => {
  if (!iso) return "";
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};
const shortName = (n: string) => n.replace(/^Nifty /, "");
const num = (v: number | null | undefined) => (typeof v === "number" ? v.toFixed(1) : "—");
const pctText = (v: number | null | undefined) => (typeof v === "number" ? `${v >= 0 ? "+" : ""}${v.toFixed(1)}%` : "—");
const pctColor = (v: number | null | undefined) => (typeof v !== "number" || v === 0 ? MUTED : v > 0 ? "var(--color-profit)" : "var(--color-loss)");

const btn: React.CSSProperties = { padding: "6px 12px", borderRadius: 8, border: "1px solid var(--color-surface-border)", background: "transparent", color: "#e5e7eb", cursor: "pointer", fontSize: 13 };
const select: React.CSSProperties = { padding: "7px 10px", borderRadius: 8, border: "1px solid var(--color-surface-border)", background: "var(--color-surface-card)", color: "#e5e7eb", fontSize: 13 };

function Pill({ q }: { q: string | null }) {
  if (!q) return <span style={{ color: MUTED }}>—</span>;
  const c = QUAD_COLOR[q];
  return <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 999, color: c, background: `color-mix(in srgb, ${c} 16%, transparent)` }}>{q}</span>;
}

interface Props { initialSector?: string | null; focusSymbol?: string | null; onClose: () => void; }

export default function SectorRotation({ initialSector = null, focusSymbol = null, onClose }: Props): React.JSX.Element {
  const wide = useWide();
  const [sector, setSector] = useState<string | null>(initialSector);
  const [tf, setTf] = useState<Tf>("daily");
  const [tail, setTail] = useState(10);
  const [zoom, setZoom] = useState(1);
  const [pos, setPos] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(focusSymbol);
  const focusUsed = useRef(false);

  const sectorsRes = useFetch<SectorsResp>(`${API}/api/rrg/sectors?tf=${tf}`);
  const stocksRes = useFetch<StocksResp>(sector ? `${API}/api/rrg/stocks?sector=${encodeURIComponent(sector)}&tf=${tf}` : null);
  const cur = sector ? stocksRes : sectorsRes;
  const stockView = !!sector;

  const entries: RrgEntry[] = useMemo(() => {
    if (stockView) return stocksRes.data?.available ? stocksRes.data.stocks : [];
    return sectorsRes.data?.available ? sectorsRes.data.sectors : [];
  }, [stockView, stocksRes.data, sectorsRes.data]);
  const dates = (stockView ? stocksRes.data?.dates : sectorsRes.data?.dates) || [];
  const last = Math.max(0, dates.length - 1);
  const asof = (stockView ? stocksRes.data?.asof : sectorsRes.data?.asof) || "";

  useEffect(() => { document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = ""; }; }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // a new view starts at the latest day with everything shown
  useEffect(() => {
    setPos(null); setPlaying(false); setHidden(new Set()); setZoom(1);
    setSelected(sector && !focusUsed.current ? focusSymbol : null);
    if (sector) focusUsed.current = true;
  }, [sector, tf, focusSymbol]);
  useEffect(() => { setTail(tf === "daily" ? 10 : 6); }, [tf]);

  const firstIdx = useMemo(() => {
    let f = last;
    for (const e of entries) for (let i = 0; i < e.path_ratio.length && i < f; i++) {
      if (typeof e.path_ratio[i] === "number" && typeof e.path_momentum[i] === "number") { f = i; break; }
    }
    return f;
  }, [entries, last]);
  const at = Math.min(last, Math.max(firstIdx, pos ?? last));

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setPos(p => Math.min(last, (p ?? last) + 1)), 170);
    return () => clearInterval(id);
  }, [playing, last]);
  useEffect(() => { if (playing && at >= last) setPlaying(false); }, [playing, at, last]);

  const colorOf = useMemo(() => {
    const names = entries.map(e => e.name).sort();
    return (n: string) => PALETTE[names.indexOf(n) % PALETTE.length];
  }, [entries]);

  const valuesAt = (e: RrgEntry) => {
    const r = e.path_ratio[at] ?? null, m = e.path_momentum[at] ?? null;
    const q = quadrantOf(r, m);
    let days = 0;
    if (at === last && q === e.quadrant) days = e.periods;
    else for (let i = at; i >= firstIdx && quadrantOf(e.path_ratio[i], e.path_momentum[i]) === q; i--) days++;
    return { r, m, q, days };
  };

  const rows = entries.map(e => ({ e, v: valuesAt(e) })).sort((a, b) => (b.v.r ?? -1e9) - (a.v.r ?? -1e9));
  const counts: Record<string, number> = {};
  for (const x of rows) if (x.v.q) counts[x.v.q] = (counts[x.v.q] || 0) + 1;

  const series = entries.filter(e => !hidden.has(e.name)).map(e => ({
    id: e.name, label: stockView ? e.name : shortName(e.name), color: colorOf(e.name), ratio: e.path_ratio, mom: e.path_momentum, bold: e.name === selected,
  }));

  const toggleHidden = (n: string) => setHidden(h => { const s = new Set(h); if (s.has(n)) s.delete(n); else s.add(n); return s; });
  const togglePlay = () => {
    if (playing) { setPlaying(false); return; }
    if (at >= last) setPos(firstIdx);
    setPlaying(true);
  };

  const sum = stockView ? stocksRes.data?.summary || null : null;
  const sumNow = sum ? valuesAt(sum) : null;
  const sectorLabel = sector ? shortName(sector) : "";
  const isBasket = stockView && stocksRes.data?.kind === "basket";

  return (
    <div role="dialog" aria-label="Sector movement" style={{ position: "fixed", inset: 0, zIndex: 200, overflow: "auto", background: "var(--color-surface)", color: "#e5e7eb", fontFamily: SANS }}>
      <div style={{ maxWidth: 1560, margin: "0 auto", padding: "14px clamp(14px, 2vw, 28px) 40px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, fontSize: 13, color: MUTED }}>
          <nav aria-label="Breadcrumb" style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <button type="button" onClick={() => setSector(null)} style={{ background: "none", border: 0, padding: 0, cursor: stockView ? "pointer" : "default", color: stockView ? MUTED : "#fff", fontSize: 13 }}>Sectors</button>
            {stockView && <><span aria-hidden>›</span><span style={{ color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{sectorLabel}</span></>}
          </nav>
          <button type="button" onClick={onClose} aria-label="Close" style={{ ...btn, width: 34, height: 34, padding: 0, fontSize: 16 }}>✕</button>
        </div>

        {cur.loading && <div style={{ padding: "60px 0", textAlign: "center", color: MUTED }} aria-busy>Loading rotation data…</div>}
        {!cur.loading && (cur.error || !cur.data || !cur.data.available) && (
          <div style={{ padding: "60px 0", textAlign: "center", color: "#d1d5db", lineHeight: 1.6 }}>
            {cur.error ? `Could not load rotation data. ${cur.error}.` : stockView ? "No tracked stocks have enough price history in this sector yet." : "Rotation data is not available yet. It is built by the nightly data run."}
            <div style={{ marginTop: 14, display: "flex", gap: 8, justifyContent: "center" }}>
              <button type="button" style={btn} onClick={cur.retry}>Try again</button>
              {stockView && <button type="button" style={btn} onClick={() => setSector(null)}>Back to all sectors</button>}
            </div>
          </div>
        )}

        {!cur.loading && cur.data && cur.data.available && (
          <>
            <div style={{ display: "grid", gridTemplateColumns: wide ? "minmax(0,1fr) minmax(0,1.5fr)" : "minmax(0,1fr)", gap: 20, marginTop: 14, alignItems: "start" }}>
              <div>
                <h1 style={{ margin: 0, fontSize: "clamp(26px, 3.2vw, 38px)", fontWeight: 700, color: "#fff", letterSpacing: "-0.01em" }}>
                  {stockView ? `${sectorLabel} vs Nifty` : "Sector rotation vs Nifty 50"}
                </h1>
                {stockView && sum && sumNow ? (
                  <div style={{ marginTop: 18, display: "flex", gap: 26, flexWrap: "wrap" }}>
                    <Stat label="RS-Ratio" value={num(sumNow.r)} />
                    <Stat label="RS-Momentum" value={num(sumNow.m)} />
                    <div>
                      <div style={{ fontSize: 12, color: MUTED }}>{at === last ? `Since ${fmtDate(sum.since)}` : "At this date"}</div>
                      <div style={{ marginTop: 4, fontSize: 19, fontWeight: 600, color: "#fff" }}>
                        {at === last && sum.previous && sum.previous !== sum.quadrant ? <>{sum.previous} → <span style={{ color: QUAD_COLOR[sum.quadrant] }}>{sum.quadrant}</span></> : <span style={{ color: sumNow.q ? QUAD_COLOR[sumNow.q] : "#fff" }}>{sumNow.q || "—"}</span>}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div style={{ marginTop: 16, display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {QUADRANTS.map(q => (
                      <span key={q} style={{ fontSize: 12.5, padding: "4px 10px", borderRadius: 999, border: "1px solid var(--color-surface-border)", color: "#d1d5db" }}>
                        <span aria-hidden style={{ display: "inline-block", width: 8, height: 8, borderRadius: 4, background: QUAD_COLOR[q], marginRight: 6 }} />{q} {counts[q] || 0}
                      </span>
                    ))}
                  </div>
                )}
                {stockView && stocksRes.data && stocksRes.data.movers.length > 0 && (
                  <div style={{ marginTop: 22 }}>
                    <div style={{ fontSize: 13, color: "#d1d5db", marginBottom: 8 }}>Top movers today</div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {stocksRes.data.movers.map(m => (
                        <button key={m.symbol} type="button" onClick={() => setSelected(s => (s === m.symbol ? null : m.symbol))}
                          style={{ ...btn, display: "inline-flex", gap: 8, alignItems: "center", background: "var(--color-surface-card)" }}>
                          <span style={{ fontWeight: 600 }}>{m.symbol}</span><span style={{ color: pctColor(m.day_pct), fontWeight: 600 }}>{pctText(m.day_pct)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <div style={{ fontSize: 14, lineHeight: 1.6, color: "#d1d5db" }}>
                {stockView && sum?.headline && <div style={{ color: "#fff", fontWeight: 600, marginBottom: 8 }}>{sum.headline}</div>}
                {stockView ? (
                  <>
                    {isBasket
                      ? <div>{sectorLabel} has no index history of its own here, so it is shown as an equal-weighted basket of {sum?.members ?? "the"} tracked stocks. It is not an NSE index.</div>
                      : <div>The sector line follows the NSE {sectorLabel} index. Stocks below are measured against the Nifty 50, not against their sector.</div>}
                  </>
                ) : (
                  <div>Each dot is a sector. Rightward means it is beating the Nifty 50 over the medium term; upward means that outperformance is picking up. Sectors usually move clockwise: Improving, Leading, Weakening, Lagging. Click a sector name in the table to see its stocks.</div>
                )}
              </div>
            </div>

            <div style={{ marginTop: 22, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 14, fontSize: 13, color: "#d1d5db" }}>
              <span>EOD {fmtDate(asof)}</span>
              {stockView && sum && <span>· {sum.periods} {tf === "daily" ? "sessions" : "weeks"} in this quadrant</span>}
              {stockView && <span>· {counts.Leading || 0} {(counts.Leading || 0) === 1 ? "stock" : "stocks"} leading</span>}
              <span style={{ flex: 1 }} />
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>Benchmark
                <select aria-label="Benchmark" style={select} disabled value="NIFTY 50"><option>NIFTY 50</option></select>
              </label>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>Timeframe
                <select aria-label="Timeframe" style={select} value={tf} onChange={e => setTf(e.target.value as Tf)}>
                  <option value="daily">Daily</option><option value="weekly">Weekly</option>
                </select>
              </label>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>Tail
                <input type="range" min={1} max={30} value={tail} onChange={e => setTail(Number(e.target.value))} aria-label="Tail length" style={{ width: 120 }} />
                <span style={{ width: 22, fontVariantNumeric: "tabular-nums" }}>{tail}</span>
              </label>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: wide ? "minmax(0,1.9fr) minmax(0,1fr)" : "minmax(0,1fr)", gap: 16, marginTop: 14, alignItems: "start" }}>
              <div style={{ padding: 12, borderRadius: 14, background: "var(--color-surface-card)", border: "1px solid var(--color-surface-border)" }}>
                <div style={{ position: "relative" }}>
                  <RrgChart series={series} upto={at} tail={tail} zoom={zoom} selected={selected} onSelect={id => setSelected(s => (s === id ? null : id))}
                    ariaLabel={stockView ? `${sectorLabel} stocks against the Nifty 50` : "Sectors against the Nifty 50"} />
                  <div style={{ position: "absolute", top: 10, left: "50%", transform: "translateX(-50%)", display: "flex", gap: 6 }}>
                    <button type="button" aria-label="Zoom in" onClick={() => setZoom(z => Math.min(4, +(z * 1.4).toFixed(2)))} style={{ ...btn, width: 34, height: 34, padding: 0, background: "#0b0f14" }}>+</button>
                    <button type="button" aria-label="Zoom out" onClick={() => setZoom(z => Math.max(0.6, +(z / 1.4).toFixed(2)))} style={{ ...btn, width: 34, height: 34, padding: 0, background: "#0b0f14" }}>−</button>
                    <button type="button" aria-label="Reset zoom" onClick={() => setZoom(1)} style={{ ...btn, width: 34, height: 34, padding: 0, background: "#0b0f14" }}>↺</button>
                  </div>
                </div>

                <div style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 12, padding: "8px 14px", borderRadius: 999, background: "var(--color-surface)", border: "1px solid var(--color-surface-border)" }}>
                  <button type="button" onClick={togglePlay} aria-label={playing ? "Pause replay" : "Play replay"} style={{ ...btn, width: 32, height: 32, padding: 0, borderRadius: 16 }}>{playing ? "❚❚" : "▶"}</button>
                  <span style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>Replay</span>
                  <input type="range" aria-label="Replay date" min={firstIdx} max={last} value={at} onChange={e => { setPlaying(false); setPos(Number(e.target.value)); }} style={{ flex: 1, minWidth: 0 }} />
                  <span style={{ fontSize: 13, color: "#d1d5db", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{fmtDate(dates[at])}</span>
                </div>

                <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {[...entries].sort((a, b) => a.name.localeCompare(b.name)).map(e => (
                    <button key={e.name} type="button" onClick={() => setSelected(s => (s === e.name ? null : e.name))} aria-pressed={selected === e.name}
                      style={{ padding: "4px 10px", borderRadius: 8, fontSize: 11.5, cursor: "pointer", color: "#e5e7eb", opacity: hidden.has(e.name) ? 0.35 : 1,
                        background: selected === e.name ? `color-mix(in srgb, ${colorOf(e.name)} 25%, transparent)` : "transparent", border: `1px solid ${colorOf(e.name)}` }}>
                      {stockView ? e.name : shortName(e.name)}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ borderRadius: 14, background: "var(--color-surface-card)", border: "1px solid var(--color-surface-border)", overflow: "hidden" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "12px 14px" }}>
                  <div style={{ fontSize: 14, color: "#d1d5db" }}>
                    {stockView && <button type="button" onClick={() => setSector(null)} style={{ ...btn, padding: "2px 8px", marginRight: 8 }}>← Sectors</button>}
                    {entries.length - hidden.size} {stockView ? "stocks" : "sectors"} visible
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button type="button" style={{ ...btn, background: "#16a34a", borderColor: "#16a34a", color: "#fff" }} onClick={() => setHidden(new Set())}>All</button>
                    <button type="button" style={btn} onClick={() => setHidden(new Set(entries.map(e => e.name)))}>None</button>
                  </div>
                </div>
                <div style={{ maxHeight: 560, overflow: "auto" }}>
                  <div role="row" style={{ display: "grid", gridTemplateColumns: "24px minmax(0,1fr) 84px 46px 46px 38px", gap: 8, padding: "8px 14px", fontSize: 11.5, color: MUTED, borderTop: "1px solid var(--color-surface-border)", borderBottom: "1px solid var(--color-surface-border)", position: "sticky", top: 0, background: "var(--color-surface-card)", zIndex: 1 }}>
                    <span /><span>{stockView ? "Stock" : "Sector"}</span><span>Quadrant</span><span title="RS-Ratio" style={{ textAlign: "right" }}>RS</span><span title="RS-Momentum" style={{ textAlign: "right" }}>Mom.</span><span style={{ textAlign: "right" }}>{tf === "daily" ? "Days" : "Wks"}</span>
                  </div>
                  {rows.map(({ e, v }) => (
                    <div key={e.name} role="row" onClick={() => setSelected(s => (s === e.name ? null : e.name))}
                      style={{ display: "grid", gridTemplateColumns: "24px minmax(0,1fr) 84px 46px 46px 38px", gap: 8, alignItems: "center", padding: "9px 14px", cursor: "pointer", fontSize: 13.5,
                        borderBottom: "1px solid var(--color-surface-border)", opacity: hidden.has(e.name) ? 0.45 : 1,
                        background: selected === e.name ? `color-mix(in srgb, ${colorOf(e.name)} 16%, transparent)` : "transparent" }}>
                      <input type="checkbox" checked={!hidden.has(e.name)} onClick={ev => ev.stopPropagation()} onChange={() => toggleHidden(e.name)} aria-label={`Show ${e.name}`} style={{ accentColor: "#16a34a" }} />
                      {stockView ? (
                        <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }} title={e.company || e.name}>
                          <CompanyLogo symbol={e.name} size={20} />
                          <span style={{ fontWeight: 600, color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.name}</span>
                        </span>
                      ) : (
                        <button type="button" onClick={ev => { ev.stopPropagation(); setSector(e.name); }} title={`Show stocks in ${e.name}`}
                          style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, background: "none", border: 0, padding: 0, cursor: "pointer", textAlign: "left", color: "#fff", fontWeight: 600, fontSize: 13.5 }}>
                          <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: colorOf(e.name), flex: "0 0 auto" }} />
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{shortName(e.name)}</span>
                          {e.kind === "basket" && <span style={{ fontSize: 10, fontWeight: 600, color: MUTED, border: "1px solid var(--color-surface-border)", borderRadius: 4, padding: "0 4px" }}>basket</span>}
                          <span aria-hidden style={{ color: MUTED }}>›</span>
                        </button>
                      )}
                      <Pill q={v.q} />
                      <span style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{num(v.r)}</span>
                      <span style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{num(v.m)}</span>
                      <span style={{ textAlign: "right", color: MUTED, fontVariantNumeric: "tabular-nums" }}>{v.q ? v.days : "—"}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <p style={{ marginTop: 16, fontSize: 12, lineHeight: 1.6, color: MUTED, maxWidth: 980 }}>
              RS-Ratio and RS-Momentum are worked out from daily closes against the Nifty 50. They are an approximation of the JdK method, so figures will differ a little from other tools.
              Sectors marked basket are equal-weighted groups of the stocks we track, not NSE indices. Past rotation does not predict future returns. For information only, not investment advice.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontSize: 12, color: MUTED }}>{label}</div>
      <div style={{ marginTop: 4, fontSize: 24, fontWeight: 700, color: "#fff", fontVariantNumeric: "tabular-nums" }}>{value}</div>
    </div>
  );
}
