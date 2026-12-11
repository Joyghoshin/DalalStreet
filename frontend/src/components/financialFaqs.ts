// Plain-English answers built only from the financial statements on the page. A question is left out
// when the numbers behind it are missing, and nothing is estimated.

export interface FaqPeriod {
  label: string;
  end: string | null;
}
export interface FaqRow {
  id: string;
  values: (number | null)[];
}
export interface FaqStatement {
  periods: FaqPeriod[];
  rows: FaqRow[];
}
export interface FaqData {
  unit: string; // "Cr" for rupees in crore, otherwise e.g. "US$ Mn"
  quarterly: { income?: FaqStatement };
  annual: { income?: FaqStatement; balance?: FaqStatement; cashflow?: FaqStatement };
}
export interface Faq {
  q: string;
  a: string;
}

const DAY = 24 * 60 * 60 * 1000;

function num(v: number, d: number): string {
  return v.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
}

/** "₹6,171 crore" or "US$19,277 million". Always positive; callers say loss or outflow in words. */
function money(v: number, unit: string): string {
  const a = Math.abs(v);
  const n = num(a, a >= 100 ? 0 : 1);
  return unit === "Cr" ? `₹${n} crore` : `${unit.replace(" Mn", "")}${n} million`;
}

function pct(v: number, d = 1): string {
  return `${num(Math.abs(v), d)}%`;
}

function series(st: FaqStatement | undefined, id: string): (number | null)[] | null {
  const row = st?.rows.find((r) => r.id === id);
  return row && row.values.length === st!.periods.length ? row.values : null;
}

function lastIndex(vals: (number | null)[] | null): number {
  if (!vals) return -1;
  for (let i = vals.length - 1; i >= 0; i--) if (vals[i] !== null) return i;
  return -1;
}

function endMs(p: FaqPeriod | undefined): number | null {
  if (!p || !p.end) return null;
  const t = Date.parse(p.end);
  return Number.isFinite(t) ? t : null;
}

/** Index of the period about `months` before period i (within a month either way), or -1. */
function indexBefore(st: FaqStatement, i: number, months: number): number {
  const t = endMs(st.periods[i]);
  if (t === null) return -1;
  const target = t - months * 30.44 * DAY;
  let best = -1;
  let bestGap = 40 * DAY;
  for (let j = 0; j < i; j++) {
    const tj = endMs(st.periods[j]);
    if (tj !== null && Math.abs(tj - target) < bestGap) {
      best = j;
      bestGap = Math.abs(tj - target);
    }
  }
  return best;
}

function change(now: number, before: number | null): number | null {
  return before !== null && before > 0 ? ((now - before) / before) * 100 : null;
}

/** A margin like "−12.5%" or "9.8%"; a tiny negative that rounds to zero prints as "0.0%". */
function sp(v: number): string {
  const r = Math.round(v * 10) / 10;
  return `${r < 0 ? "−" : ""}${num(Math.abs(r), 1)}%`;
}

function movement(g: number): string {
  return g >= 0 ? `up ${pct(g)}` : `down ${pct(g)}`;
}

function marginSeries(st: FaqStatement | undefined, id: string): (number | null)[] | null {
  const rev = series(st, "revenue");
  const v = series(st, id);
  if (!rev || !v) return null;
  return rev.map((r, i) => (r !== null && r > 0 && v[i] !== null ? ((v[i] as number) / r) * 100 : null));
}

export function buildFinancialFaqs(name: string, d: FaqData): Faq[] {
  const faqs: Faq[] = [];
  const unit = d.unit;
  const qInc = d.quarterly.income;
  const aInc = d.annual.income;

  // 1. Revenue in the latest quarter (or year when there are no quarters)
  const useQ = !!qInc && lastIndex(series(qInc, "revenue")) >= 0;
  const revSt = useQ ? qInc : aInc;
  const rev = series(revSt, "revenue");
  const ri = lastIndex(rev);
  if (revSt && rev && ri >= 0) {
    const now = rev[ri] as number;
    const label = revSt.periods[ri].label;
    let a = `${name} reported revenue of ${money(now, unit)} in ${label}.`;
    const prevI = ri > 0 ? ri - 1 : -1;
    const gapOk = prevI >= 0 && (endMs(revSt.periods[ri]) ?? 0) - (endMs(revSt.periods[prevI]) ?? 0) < (useQ ? 110 : 400) * DAY;
    const qoq = gapOk ? change(now, rev[prevI]) : null;
    const yoyI = useQ ? indexBefore(revSt, ri, 12) : -1;
    const yoy = yoyI >= 0 ? change(now, rev[yoyI]) : null;
    const parts: string[] = [];
    if (qoq !== null) parts.push(`${movement(qoq)} from ${revSt.periods[prevI].label}`);
    if (yoy !== null) parts.push(`${movement(yoy)} from ${revSt.periods[yoyI].label}`);
    if (!useQ && qoq !== null) parts.length = 1;
    if (parts.length) a += ` That is ${parts.join(" and ")}.`;
    faqs.push({ q: `What was ${name}'s revenue in the latest ${useQ ? "quarter" : "year"}?`, a });
  }

  // 2. Profitable?
  const qNp = series(qInc, "netprofit");
  const aNp = series(aInc, "netprofit");
  const qi = lastIndex(qNp);
  const ai = lastIndex(aNp);
  if (qi >= 0 || ai >= 0) {
    const sentences: string[] = [];
    const signs: boolean[] = [];
    const say = (v: number, label: string, scope: string) =>
      v >= 0 ? `a net profit of ${money(v, unit)} in ${label}${scope}` : `a net loss of ${money(v, unit)} in ${label}${scope}`;
    if (qi >= 0) {
      const v = qNp![qi] as number;
      signs.push(v >= 0);
      sentences.push(`${name} reported ${say(v, qInc!.periods[qi].label, "")}.`);
      // The last four quarters, only when they are four consecutive reported quarters.
      if (qi >= 3 && qNp!.slice(qi - 3, qi + 1).every((x) => x !== null)) {
        const span = (endMs(qInc!.periods[qi]) ?? 0) - (endMs(qInc!.periods[qi - 3]) ?? 0);
        if (span > 0 && span < 300 * DAY) {
          const total = qNp!.slice(qi - 3, qi + 1).reduce<number>((s, x) => s + (x as number), 0);
          sentences.push(`Over the last four quarters it came to ${total >= 0 ? "a profit" : "a loss"} of ${money(total, unit)}.`);
        }
      }
    }
    if (ai >= 0) {
      const v = aNp![ai] as number;
      signs.push(v >= 0);
      sentences.push(`For ${aInc!.periods[ai].label} the full-year result was ${v >= 0 ? "a profit" : "a loss"} of ${money(v, unit)}.`);
    }
    const lead = signs.every(Boolean) ? "Yes." : signs.every((s) => !s) ? "No." : "Mixed.";
    faqs.push({ q: `Is ${name} profitable?`, a: `${lead} ${sentences.join(" ")}` });
  }

  // 3. Margins
  const m = (st: FaqStatement | undefined) => ({ op: marginSeries(st, "opprofit"), net: marginSeries(st, "netprofit") });
  const marginSt = useQ ? qInc : aInc;
  if (marginSt) {
    const { op, net } = m(marginSt);
    const idx = Math.max(lastIndex(op), lastIndex(net));
    const mk = (s: (number | null)[] | null, label: string): string | null => {
      const i = lastIndex(s);
      if (!s || i < 0 || i !== idx) return null;
      const v = s[i] as number;
      let t = `${label} was ${sp(v)} in ${marginSt.periods[i].label}`;
      const prev = i > 0 ? s[i - 1] : null;
      const yI = useQ ? indexBefore(marginSt, i, 12) : -1;
      const bits: string[] = [];
      if (prev !== null && prev !== undefined) bits.push(`${v >= prev ? "up" : "down"} from ${sp(prev)} in ${marginSt.periods[i - 1].label}`);
      if (yI >= 0 && s[yI] !== null) bits.push(`${v >= (s[yI] as number) ? "up" : "down"} from ${sp(s[yI] as number)} a year earlier`);
      if (bits.length) t += `, ${bits.join(" and ")}`;
      return t + ".";
    };
    const out = [mk(op, "Operating margin"), mk(net, "Net margin")].filter((x): x is string => !!x);
    if (out.length) {
      faqs.push({
        q: `How are ${name}'s margins trending?`,
        a: `${out.join(" ")} Margin is profit as a share of revenue, so a rising margin means the company keeps more of each rupee it sells.`.replace("rupee it sells", unit === "Cr" ? "rupee it sells" : "dollar it sells"),
      });
    }
  }

  // 4. Growth over the years
  const aRev = series(aInc, "revenue");
  const arI = lastIndex(aRev);
  if (aInc && aRev && arI >= 1 && aRev[arI - 1] !== null) {
    const now = aRev[arI] as number;
    const g1 = change(now, aRev[arI - 1]);
    let a = "";
    if (g1 !== null) a = `Revenue was ${money(now, unit)} in ${aInc.periods[arI].label}, ${movement(g1)} from ${money(aRev[arI - 1] as number, unit)} in ${aInc.periods[arI - 1].label}.`;
    const base = arI >= 3 ? aRev[arI - 3] : null;
    if (g1 !== null && base !== null && base > 0 && now > 0) {
      const cagr = (Math.pow(now / base, 1 / 3) - 1) * 100;
      a += ` Over the last three years it grew at ${pct(cagr)} a year${cagr < 0 ? " (shrinking)" : ""}.`;
    }
    if (a) faqs.push({ q: `How fast is ${name}'s revenue growing?`, a });
  }

  // 5. Debt
  const bal = d.annual.balance;
  const debt = series(bal, "debt");
  const di = lastIndex(debt);
  if (bal && debt && di >= 0) {
    const v = debt[di] as number;
    const label = bal.periods[di].label;
    let a = `${name} had total borrowings of ${money(v, unit)} at ${label}.`;
    const eq = series(bal, "equity");
    if (eq && eq[di] !== null && (eq[di] as number) > 0) a += ` Against shareholders' equity of ${money(eq[di] as number, unit)}, that is a debt-to-equity ratio of ${num(v / (eq[di] as number), 2)}.`;
    const nd = series(bal, "net_debt");
    if (nd && nd[di] !== null) a += (nd[di] as number) < 0 ? ` Net of cash it holds ${money(nd[di] as number, unit)} more than it owes.` : ` Net of cash, its debt is ${money(nd[di] as number, unit)}.`;
    faqs.push({ q: `How much debt does ${name} have?`, a });
  }

  // 6. Cash flow
  const cf = d.annual.cashflow;
  const cfo = series(cf, "cfo");
  const ci = lastIndex(cfo);
  if (cf && cfo && ci >= 0) {
    const label = cf.periods[ci].label;
    const v = cfo[ci] as number;
    let a = `In ${label}, ${name} ${v >= 0 ? "generated" : "used"} ${money(v, unit)} ${v >= 0 ? "from" : "in"} operations.`;
    const fcf = series(cf, "fcf");
    if (fcf && fcf[ci] !== null) a += ` Free cash flow, which is what is left after capital spending, was ${(fcf[ci] as number) < 0 ? "negative at " : ""}${money(fcf[ci] as number, unit)}.`;
    else {
      const cx = series(cf, "capex");
      if (cx && cx[ci] !== null) a += ` Capital expenditure was ${money(cx[ci] as number, unit)}.`;
    }
    faqs.push({ q: `Does ${name} generate cash?`, a });
  }
  return faqs;
}
