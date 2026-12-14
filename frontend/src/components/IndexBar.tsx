"use client";
import { useEffect, useState, useRef } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

interface IndexData {
  name:      string;
  symbol:    string;
  price:     number;
  change:    number;
  changePct: number;
}

function IndexTicker({ index }: { index: IndexData }) {
  const [flash, setFlash] = useState("");
  const prev  = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (prev.current === null) { prev.current = index.price; return; }
    if (index.price === prev.current) return;
    if (timer.current) clearTimeout(timer.current);
    setFlash(index.price > prev.current ? "flash-green" : "flash-red");
    prev.current = index.price;
    timer.current = setTimeout(() => setFlash(""), 800);
  }, [index.price]);

  const isUp = index.change >= 0;

  return (
    <div className={flash} style={{
      display: "flex", alignItems: "center", gap: 10,
      flexShrink: 0, padding: "4px 14px",
      borderRight: "1px solid var(--color-surface-border)",
    }}>
      {/* Exchange badge */}
      <span style={{
        fontSize: 10, fontWeight: 700, letterSpacing: "0.05em",
        padding: "1px 5px", borderRadius: 4,
        background: index.name.includes("SENSEX")
          ? "#1e3a5f" : "#1a3a2a",
        color: index.name.includes("SENSEX")
          ? "#60a5fa" : "#4ade80",
        border: `1px solid ${index.name.includes("SENSEX")
          ? "#2563eb" : "#16a34a"}`,
      }}>
        {index.name.includes("SENSEX") ? "BSE" : "NSE"}
      </span>

      {/* Index name */}
      <span style={{ fontSize: 11, color: "#9ca3af", fontWeight: 500 }}>
        {index.name}
      </span>

      {/* Price */}
      <span style={{
        fontSize: 13, fontFamily: "monospace",
        fontWeight: 700, color: "#fff",
      }}>
        {index.price > 0
          ? index.price.toLocaleString("en-IN", { maximumFractionDigits: 2 })
          : "—"}
      </span>

      {/* Change */}
      <span style={{
        fontSize: 11, fontFamily: "monospace", fontWeight: 600,
        color: isUp ? "var(--color-profit)" : "var(--color-loss)",
        display: "flex", alignItems: "center", gap: 2,
      }}>
        <span style={{
          display: "inline-block",
          animation: isUp ? "bounceUp 1s ease infinite" : "bounceDown 1s ease infinite",
        }}>
          {isUp ? "▲" : "▼"}
        </span>
        {Math.abs(index.change).toFixed(2)}
        <span style={{ opacity: 0.8 }}>
          ({Math.abs(index.changePct).toFixed(2)}%)
        </span>
      </span>
    </div>
  );
}

function SectorChip({ index }: { index: IndexData }) {
  const isUp = index.change >= 0;
  const color = isUp ? "var(--color-profit)" : "var(--color-loss)";
  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 8, flexShrink: 0,
      padding: "4px 16px", borderRight: "1px solid var(--color-surface-border)", whiteSpace: "nowrap",
    }}>
      <span style={{ fontSize: 11, color: "#9ca3af", fontWeight: 500 }}>{index.name}</span>
      <span style={{ fontSize: 12, fontFamily: "monospace", fontWeight: 700, color: "#fff" }}>
        {index.price.toLocaleString("en-IN", { maximumFractionDigits: 2 })}
      </span>
      <span style={{ fontSize: 11, fontFamily: "monospace", fontWeight: 600, color }}>
        {isUp ? "▲" : "▼"} {Math.abs(index.changePct).toFixed(2)}%
      </span>
    </div>
  );
}

// A strip that scrolls left (or right) forever and pauses on hover or touch.
function Marquee({ items, label, reverse }: { items: IndexData[]; label: string; reverse?: boolean }) {
  const [paused, setPaused] = useState(false);
  if (items.length === 0) return <div style={{ flex: 1 }} />;
  const seconds = Math.max(40, items.length * 4);
  return (
    <div
      className="ds-marquee-wrap"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={() => setPaused(true)}
      onTouchEnd={() => setPaused(false)}
      aria-label={label}
      style={{
        flex: 1, minWidth: 160, overflow: "hidden",
        WebkitMaskImage: "linear-gradient(to right, transparent 0, #000 24px, #000 calc(100% - 24px), transparent 100%)",
        maskImage: "linear-gradient(to right, transparent 0, #000 24px, #000 calc(100% - 24px), transparent 100%)",
      }}
    >
      <div
        className="ds-marquee-track"
        style={{
          ["--ds-marquee-s" as any]: `${seconds}s`,
          animationDirection: reverse ? "reverse" : "normal",
          animationPlayState: paused ? "paused" : "running",
        }}
      >
        {[0, 1].map(copy => (
          <div key={copy} style={{ display: "flex" }} aria-hidden={copy === 1}>
            {items.map(idx => <SectorChip key={`${copy}-${idx.name}`} index={idx} />)}
          </div>
        ))}
      </div>
    </div>
  );
}

function toRows(list: any): IndexData[] {
  if (!Array.isArray(list)) return [];
  return list.map((x: any) => ({
    name: String(x.name), symbol: String(x.name), price: Number(x.price),
    change: Number(x.change), changePct: Number(x.changePct),
  })).filter((x: IndexData) => x.price > 0);
}

export default function IndexBar() {
  const [indices, setIndices] = useState<IndexData[]>([]);
  const [sectors, setSectors] = useState<IndexData[]>([]);
  const [bse,     setBse]     = useState<IndexData[]>([]);
  const [time,    setTime]    = useState("");

  async function fetchIndices() {
    try {
      const data = await fetch(`${API}/api/market/indices`).then(r => r.json());
      if (Array.isArray(data)) setIndices(data);
    } catch (e) {
      console.warn("Index fetch failed:", e);
    }
  }

  async function fetchStrips() {
    try {
      const d = await fetch(`${API}/api/market/sector-indices`).then(r => r.json());
      setSectors(toRows(d?.indices));
    } catch (e) {
      console.warn("Sector index fetch failed:", e);
    }
    try {
      const d = await fetch(`${API}/api/market/bse-indices`).then(r => r.json());
      setBse(toRows(d?.indices));
    } catch (e) {
      console.warn("BSE index fetch failed:", e);
    }
  }

  useEffect(() => {
    fetchIndices();
    const interval = setInterval(fetchIndices, 5000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    fetchStrips();
    const interval = setInterval(fetchStrips, 60000);
    return () => clearInterval(interval);
  }, []);

  // Live clock
  useEffect(() => {
    const tick = () => setTime(
      new Date().toLocaleTimeString("en-IN", {
        hour: "2-digit", minute: "2-digit", second: "2-digit",
        timeZone: "Asia/Kolkata",
      })
    );
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);

  const nifty  = indices.find(i => i.name === "NIFTY 50");
  const sensex = indices.find(i => i.name === "SENSEX");
  const nse = [...sectors];
  const bank = indices.find(i => i.name === "NIFTY BANK" && i.price > 0);
  if (bank && !nse.some(s => s.name === "Nifty Bank")) nse.unshift({ ...bank, name: "Nifty Bank" });

  const row: React.CSSProperties = { display: "flex", alignItems: "center", minWidth: 0 };

  return (
    <>
      <style>{`
        @keyframes bounceUp {
          0%,100% { transform: translateY(0); }
          50%      { transform: translateY(-2px); }
        }
        @keyframes bounceDown {
          0%,100% { transform: translateY(0); }
          50%      { transform: translateY(2px); }
        }
        @keyframes dsMarquee {
          from { transform: translateX(0); }
          to   { transform: translateX(-50%); }
        }
        .ds-marquee-track { display: flex; width: max-content; animation: dsMarquee var(--ds-marquee-s, 120s) linear infinite; }
        @media (prefers-reduced-motion: reduce) {
          .ds-marquee-track { animation: none; }
          .ds-marquee-wrap { overflow-x: auto !important; }
        }
      `}</style>

      {/* Row 1 — NSE: NIFTY 50 pinned, sector indices scroll */}
      <div style={row}>
        <div style={{ display: "flex", alignItems: "center", flexShrink: 0 }}>
          {nifty ? <IndexTicker index={nifty} /> : (
            <span style={{ fontSize: 12, color: "var(--color-muted)", padding: "0 8px" }}>Loading indices…</span>
          )}
        </div>
        <Marquee items={nse} label="NSE sector indices" />
        <div style={{ fontSize: 12, fontFamily: "monospace", color: "#6b7280", padding: "0 12px", flexShrink: 0 }}>
          🕐 IST {time}
        </div>
      </div>

      {/* Row 2 — BSE: SENSEX pinned, other BSE indices scroll the other way (end-of-day values) */}
      <div style={{ ...row, marginTop: 2, borderTop: "1px solid var(--color-surface-border)", paddingTop: 2 }}>
        <div style={{ display: "flex", alignItems: "center", flexShrink: 0 }}>
          {sensex && <IndexTicker index={sensex} />}
        </div>
        {bse.length > 0 && (
          <span title="BSE index values are end-of-day closes" style={{
            fontSize: 9, fontWeight: 700, letterSpacing: "0.06em", color: "#6b7280",
            border: "1px solid var(--color-surface-border)", borderRadius: 4, padding: "1px 5px", marginLeft: 8, flexShrink: 0,
          }}>EOD</span>
        )}
        <Marquee items={bse} label="BSE indices" reverse />
      </div>
    </>
  );
}
