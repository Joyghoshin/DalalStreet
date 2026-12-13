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

export default function IndexBar() {
  const [indices, setIndices] = useState<IndexData[]>([]);
  const [sectors, setSectors] = useState<IndexData[]>([]);
  const [time,    setTime]    = useState("");
  const [paused,  setPaused]  = useState(false);

  async function fetchIndices() {
    try {
      const data = await fetch(`${API}/api/market/indices`).then(r => r.json());
      if (Array.isArray(data)) setIndices(data);
    } catch (e) {
      console.warn("Index fetch failed:", e);
    }
  }

  async function fetchSectors() {
    try {
      const d = await fetch(`${API}/api/market/sector-indices`).then(r => r.json());
      if (d && Array.isArray(d.indices)) {
        setSectors(d.indices.map((x: any) => ({
          name: String(x.name), symbol: String(x.name), price: Number(x.price),
          change: Number(x.change), changePct: Number(x.changePct),
        })).filter((x: IndexData) => x.price > 0));
      }
    } catch (e) {
      console.warn("Sector index fetch failed:", e);
    }
  }

  useEffect(() => {
    fetchIndices();
    const interval = setInterval(fetchIndices, 5000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    fetchSectors();
    const interval = setInterval(fetchSectors, 60000);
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

  // NIFTY 50 and SENSEX stay in place; every other index scrolls.
  const pinned = indices.filter(i => i.name === "NIFTY 50" || i.name === "SENSEX");
  const scrolling = [...sectors];
  const bank = indices.find(i => i.name === "NIFTY BANK" && i.price > 0);
  if (bank && !scrolling.some(s => s.name === "Nifty Bank")) {
    scrolling.unshift({ ...bank, name: "Nifty Bank" });
  }
  // Two copies side by side; the track slides left by one copy and loops without a visible jump
  const seconds = Math.max(40, scrolling.length * 4);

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

      <div style={{ display: "flex", alignItems: "center", gap: 0, minWidth: 0 }}>
        {/* Pinned: NIFTY 50 and SENSEX */}
        <div style={{ display: "flex", alignItems: "center", flexShrink: 0 }}>
          {pinned.length === 0 ? (
            <span style={{ fontSize: 12, color: "var(--color-muted)", padding: "0 8px" }}>
              Loading indices…
            </span>
          ) : (
            pinned.map((idx) => <IndexTicker key={idx.name} index={idx} />)
          )}
        </div>

        {/* Scrolling sector indices */}
        <div
          className="ds-marquee-wrap"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onTouchStart={() => setPaused(true)}
          onTouchEnd={() => setPaused(false)}
          aria-label="Nifty sector indices"
          style={{
            flex: 1, minWidth: 160, overflow: "hidden",
            WebkitMaskImage: "linear-gradient(to right, transparent 0, #000 24px, #000 calc(100% - 24px), transparent 100%)",
            maskImage: "linear-gradient(to right, transparent 0, #000 24px, #000 calc(100% - 24px), transparent 100%)",
          }}
        >
          {scrolling.length > 0 && (
            <div
              className="ds-marquee-track"
              style={{
                ["--ds-marquee-s" as any]: `${seconds}s`,
                animationPlayState: paused ? "paused" : "running",
              }}
            >
              {[0, 1].map(copy => (
                <div key={copy} style={{ display: "flex" }} aria-hidden={copy === 1}>
                  {scrolling.map(idx => <SectorChip key={`${copy}-${idx.name}`} index={idx} />)}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Live IST clock */}
        <div style={{
          fontSize: 12, fontFamily: "monospace",
          color: "#6b7280", padding: "0 12px", flexShrink: 0,
        }}>
          🕐 IST {time}
        </div>
      </div>
    </>
  );
}
