"use client";
import { useEffect, useMemo, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const FIRST_PEOPLE = 3;
const CLAMP = 330; // characters shown before "Read more"

interface Person {
  name: string;
  title: string;
  age: number | null;
}
interface Profile {
  summary: string;
  sector: string;
  industry: string;
  place: string;
  website: string;
  employees: number | null;
  people: Person[];
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function parse(raw: unknown): Profile | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.available !== true) return null;
  const people: Person[] = [];
  for (const p of Array.isArray(r.people) ? r.people : []) {
    const o = p as Record<string, unknown> | null;
    if (!o || typeof o.name !== "string" || typeof o.title !== "string") continue;
    people.push({ name: o.name, title: o.title, age: typeof o.age === "number" && Number.isFinite(o.age) ? o.age : null });
  }
  const place = [str(r.city), str(r.state), str(r.country)].filter(Boolean).join(", ");
  const site = str(r.website);
  const profile: Profile = {
    summary: str(r.summary), sector: str(r.sector), industry: str(r.industry), place,
    website: site.startsWith("https://") ? site : "",
    employees: typeof r.employees === "number" && Number.isFinite(r.employees) && r.employees > 0 ? r.employees : null,
    people,
  };
  return profile.summary || people.length ? profile : null;
}

function initials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

function pick(people: Person[], re: RegExp): string {
  return people.find((p) => re.test(p.title))?.name ?? "";
}

export default function StockAbout({ symbol }: { symbol: string }): React.JSX.Element {
  const [data, setData] = useState<Profile | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "none">("loading");
  const [more, setMore] = useState(false);
  const [allPeople, setAllPeople] = useState(false);

  useEffect(() => {
    let alive = true;
    setState("loading");
    setData(null);
    setMore(false);
    setAllPeople(false);
    (async () => {
      try {
        const res = await fetch(`${API}/api/stock/${encodeURIComponent(symbol)}/profile`);
        const parsed = res.ok ? parse(await res.json()) : null;
        if (!alive) return;
        setData(parsed);
        setState(parsed ? "ready" : "none");
      } catch {
        if (alive) setState("none");
      }
    })();
    return () => { alive = false; };
  }, [symbol]);

  const points = useMemo(() => {
    if (!data) return [] as [string, string, string?][];
    const chair = pick(data.people, /chair/i);
    const ceo = pick(data.people, /\bceo\b|chief executive|managing director/i);
    const cfo = pick(data.people, /\bcfo\b|chief financial/i);
    const sec = pick(data.people, /company secretary|compliance officer/i);
    const rows: [string, string, string?][] = [
      ["Chairman", chair], ["CEO", ceo], ["CFO", cfo], ["Company secretary", sec],
      ["Sector", data.sector], ["Industry", data.industry], ["Headquarters", data.place],
      ["Employees", data.employees ? new Intl.NumberFormat("en-IN").format(data.employees) : ""],
      ["Website", data.website.replace(/^https:\/\//, ""), data.website],
    ];
    return rows.filter((r) => r[1]);
  }, [data]);

  const card: React.CSSProperties = {
    background: "var(--color-surface-elevated)", border: "1px solid var(--color-surface-border)", borderRadius: 14,
  };
  const half = Math.ceil(points.length / 2);
  const columns = [points.slice(0, half), points.slice(half)];

  return (
    <section aria-label="About Business" style={{ fontFamily: SANS }}>
      <div style={{ display: "flex", alignItems: "center", gap: 16, margin: "32px 0 16px" }}>
        <h3 style={{ margin: 0, fontSize: 20, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>About Business</h3>
        <div style={{ flex: 1, height: 1, background: "var(--color-surface-border)" }} />
      </div>

      {state === "loading" && <div style={{ ...card, padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5" }}>Loading company profile…</div>}
      {state === "none" && <div style={{ ...card, padding: 32, textAlign: "center", fontSize: 13, color: "#8b95a5" }}>Company profile isn&apos;t available yet.</div>}

      {state === "ready" && data && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {data.summary && (
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.65, color: "#d1d5db" }}>
              {more || data.summary.length <= CLAMP ? data.summary : `${data.summary.slice(0, CLAMP).replace(/\s+\S*$/, "")}…`}
              {data.summary.length > CLAMP && (
                <button
                  type="button"
                  onClick={() => setMore((v) => !v)}
                  style={{ marginLeft: 8, padding: 0, fontSize: 13, color: "var(--color-accent)", cursor: "pointer", background: "transparent", border: "none" }}
                >
                  {more ? "Show less" : "Read more"}
                </button>
              )}
            </p>
          )}

          {points.length > 0 && (
            <div style={{ ...card, padding: "16px 20px 8px" }}>
              <div style={{ fontSize: 13, letterSpacing: 0.4, color: "#9ca3af", paddingBottom: 10, borderBottom: "1px solid var(--color-surface-border)" }}>KEY POINTS</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", columnGap: 40 }}>
                {columns.map((col, ci) => (
                  <div key={ci}>
                    {col.map(([label, value, href]) => (
                      <div key={label} style={{ padding: "14px 4px", borderBottom: "1px solid var(--color-surface-border)", fontSize: 13, color: "#c7ccd4" }}>
                        <strong style={{ color: "#e5e7eb", fontWeight: 600 }}>{label}</strong> – {href ? (
                          <a href={href} target="_blank" rel="noopener noreferrer" style={{ color: "#c7ccd4" }}>{value}</a>
                        ) : value}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          )}

          {data.people.length > 0 && (
            <div style={{ ...card, padding: "16px 20px" }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: "#fff", marginBottom: 14 }}>Key People</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 14 }}>
                {(allPeople ? data.people : data.people.slice(0, FIRST_PEOPLE)).map((p) => (
                  <div key={`${p.name}-${p.title}`} style={{ display: "flex", alignItems: "center", gap: 12, padding: 14, border: "1px solid var(--color-surface-border)", borderRadius: 10 }}>
                    <div
                      aria-hidden
                      style={{
                        width: 38, height: 38, borderRadius: 999, flex: "none", display: "grid", placeItems: "center", fontSize: 13, fontWeight: 600,
                        color: "#9ca3af", background: "var(--color-surface-card)", border: "1px solid var(--color-surface-border)",
                      }}
                    >
                      {initials(p.name)}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 600, color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</div>
                      <div style={{ fontSize: 12, color: "#8b95a5", lineHeight: 1.4 }}>{p.title}{p.age ? ` · age ${p.age}` : ""}</div>
                    </div>
                  </div>
                ))}
              </div>
              {data.people.length > FIRST_PEOPLE && (
                <div style={{ textAlign: "right", marginTop: 12 }}>
                  <button
                    type="button"
                    onClick={() => setAllPeople((v) => !v)}
                    style={{ padding: 0, fontSize: 12, color: "#9ca3af", cursor: "pointer", background: "transparent", border: "none" }}
                  >
                    {allPeople ? "Show fewer" : `View all (${data.people.length}) ›`}
                  </button>
                </div>
              )}
            </div>
          )}
          <div style={{ fontSize: 11, color: "#6b7280", lineHeight: 1.5 }}>
            Source: Yahoo Finance company profile. Key points are taken from the officers list and company details; auditor, registrar and
            bankers are not included because no free source provides them.
          </div>
        </div>
      )}
    </section>
  );
}
