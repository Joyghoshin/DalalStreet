"use client";

import { useEffect, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

// One shared list of company website domains, fetched once and reused by every logo on the page.
let domains: Record<string, string> | null = null;
let pending: Promise<void> | null = null;
const waiting = new Set<() => void>();

function loadDomains() {
  if (domains || pending) return;
  pending = fetch(`${API}/api/market/logos`)
    .then(r => (r.ok ? r.json() : null))
    .then(d => { domains = d && typeof d.domains === "object" && d.domains ? d.domains : {}; })
    .catch(() => { domains = {}; })
    .finally(() => { pending = null; waiting.forEach(fn => fn()); });
}

function useDomain(symbol: string): string | null | undefined {
  const [, force] = useState(0);
  useEffect(() => {
    if (domains) return;
    const fn = () => force(n => n + 1);
    waiting.add(fn);
    loadDomains();
    return () => { waiting.delete(fn); };
  }, []);
  if (!domains) return undefined;           // still loading
  return domains[symbol] || null;           // null: no website known
}

function hue(s: string) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

/** The company's logo (its website icon). Falls back to a coloured badge with initials. */
export default function CompanyLogo({ symbol, size = 28 }: { symbol: string; size?: number }) {
  const domain = useDomain(symbol);
  const [bad, setBad] = useState(false);
  useEffect(() => { setBad(false); }, [symbol]);
  const radius = Math.round(size * 0.24);
  const showImg = !!domain && !bad;
  const initials = symbol.replace(/[^A-Z0-9]/gi, "").slice(0, 2).toUpperCase();

  return (
    <span
      aria-hidden
      style={{
        width: size, height: size, borderRadius: radius, flex: "none", overflow: "hidden", position: "relative",
        display: "inline-grid", placeItems: "center",
        background: showImg ? "#fff" : `hsl(${hue(symbol)} 45% 30%)`,
        border: "1px solid var(--color-surface-border)",
        fontSize: Math.round(size * 0.38), fontWeight: 700, color: "#e5e7eb", letterSpacing: "0.02em",
      }}
    >
      {showImg ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain!)}&sz=128`}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          referrerPolicy="no-referrer"
          onLoad={e => { if ((e.currentTarget as HTMLImageElement).naturalWidth < 32) setBad(true); }}  // the service sends a 16px globe when it has no icon
          onError={() => setBad(true)}
          style={{ width: "78%", height: "78%", objectFit: "contain" }}
        />
      ) : (
        initials
      )}
    </span>
  );
}
