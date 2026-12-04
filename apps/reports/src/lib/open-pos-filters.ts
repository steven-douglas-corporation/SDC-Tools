import { hasInvoiceBalance } from "@/lib/left-to-invoice";
import { onlyLooseParts } from "@/lib/open-pos-assemblies";
import { addDays, isChargeLine, poDates, stateCounts, vsRequired, type OpenPoLine, type OpenPoMoney, type OpenPoRow, type PoDates } from "@/lib/open-pos-rules";

// ── Open POs' Advanced filters: checkboxes by category (2026-11-16) ───────────────────────
//
// Basic is the one Money pick. Advanced splits the same questions, and a few more, into
// categories of checkboxes. Within a category a PO needs ANY ticked box; across categories it
// needs ALL of them (an empty category does not filter). So "Late" + "Partly invoiced" is the
// POs that are late and invoiced in part. (No supplier group: the search finds POs by supplier.)
//
// Every test is on the whole PO, with the same figures the rest of the page uses: the line
// states (lineState via stateCounts), the money measures (moneyOf), and for "Vs required" the
// PO's next line still to arrive against its BOM required date (poDates + vsRequired), the same
// line as the cards' Expected and Required columns. Pure, no React: tested on its own.

// Received and invoiced are separate groups, each one question with answers that do not overlap
// (2026-11-16: the mixed options "Received, not invoiced" / "Invoiced, not received" became a
// pick in each, e.g. All here + Not invoiced yet). Timing is what is still to come: late or not.
// Expected week and Tracking were added 2026-12-02 (by request): "filter by week" and "POs shipped
// with tracking".
// Assembly was added 2026-12-03 (by request): turn POs of loose parts on and off. The same day
// Expected week became Expected: before today, in n days, later, not dated yet (by request).
// Exclude loose parts moved here from Basic 2026-12-04 (by request: Basic now lists every PO, and
// hiding the loose-parts-only ones is a choice). Its own group of one box, since a box that HIDES
// can't sit in Assembly, where any ticked box lets a PO through.
export type AdvCategory = "received" | "timing" | "invoiced" | "required" | "expected" | "tracking" | "assembly" | "looseParts" | "jobStatus";
export type AdvFilters = Record<AdvCategory, ReadonlySet<string>>;

export const NO_ADV_FILTERS: AdvFilters = {
  received: new Set(),
  timing: new Set(),
  invoiced: new Set(),
  required: new Set(),
  expected: new Set(),
  tracking: new Set(),
  assembly: new Set(),
  looseParts: new Set(),
  jobStatus: new Set(),
};

export type AdvContext = {
  today: string;
  /** BOM required date per line (`pod:<id>`), for "Vs required". */
  requiredByLine: ReadonlyMap<string, string>;
  /** Job status per job number (Active, HeadStart). */
  jobStatus: ReadonlyMap<string, string>;
  /** PO numbers with a tracking number in Total ETO or the Scheduler (loadOpenPoTracking); empty until read. */
  trackedPos: ReadonlySet<string>;
  /**
   * Per PO number, where its part lines sit (open-pos-assemblies.ts assemblyStatusOf): "in" an
   * assembly, "loose" (a section's loose parts, or not on the BOM), "nodata" (its job has no
   * assemblies in Build Readiness yet). A PO can be more than one. Empty until read.
   */
  assemblyOf: ReadonlyMap<string, ReadonlySet<string>>;
  /** The n of "Expected in n days", shared by Basic's pick and Advanced's Expected group. */
  soonDays: number;
};

/** The fixed options of each fixed category, in the order shown, with their hover text. */
export const ADV_OPTIONS: Record<"received" | "timing" | "invoiced" | "required" | "tracking" | "assembly" | "looseParts", { id: string; label: string; tip: string }[]> = {
  received: [
    { id: "all", label: "All here", tip: "Every part on the PO has arrived (shipping, fee and tariff charges aside)" },
    { id: "partly", label: "Partly received", tip: "Some of the order has arrived and the rest is still to come" },
    { id: "none", label: "Nothing received yet", tip: "None of the order has arrived" },
  ],
  timing: [
    { id: "late", label: "Late", tip: "Parts past their expected date (the vendor's re-promised date when there is one) and still not here" },
    { id: "coming", label: "Coming", tip: "Parts still expected: today or later, or not dated yet" },
  ],
  invoiced: [
    { id: "none", label: "Not invoiced yet", tip: "Nothing has been invoiced (GL-posted) on the PO" },
    { id: "partly", label: "Partly invoiced", tip: "Some of the PO has been invoiced and some is still to be: Left to invoice is above $0.00" },
    { id: "fully", label: "Fully invoiced", tip: "Invoiced in full: Left to invoice is $0.00" },
    { id: "over", label: "Invoiced more than ordered", tip: "Invoices posted add up to more than the PO's value: Left to invoice is below $0.00" },
  ],
  required: [
    { id: "after", label: "Arrives after it's required", tip: "The next part to arrive is expected after the BOM's required date for it" },
    { id: "inTime", label: "Arrives in time", tip: "The next part to arrive is expected on or before the BOM's required date for it" },
    { id: "noBom", label: "Not on the BOM", tip: "The next part to arrive has no required date: it is not on the job's BOM" },
  ],
  tracking: [
    {
      id: "has",
      label: "Has a tracking number",
      tip: "A tracking number is typed on the PO in Total ETO (the PO header's Custom2 field), or, when Total ETO has none, in the Scheduler's Vendor POs. Notes that aren't tracking numbers don't count",
    },
  ],
  // A PO with parts both in assemblies and loose is in both; tick one to see only POs with it.
  // (2026-12-03, by request: "Loose parts" alone lists them, to go through with the buyer.)
  assembly: [
    { id: "in", label: "In an assembly", tip: "A part on the PO is in an assembly on its job's BOM, as Build Readiness last read it" },
    {
      id: "loose",
      label: "Loose parts",
      tip: "A part on the PO is in no assembly: a section's own loose parts, or a part not on the job's BOM at all (often a part-number or BOM data error). Charges such as shipping don't count",
    },
    { id: "nodata", label: "No assembly data yet", tip: "The PO's job has no assemblies in Build Readiness yet: they come with its next refresh" },
  ],
  looseParts: [
    {
      id: "exclude",
      label: "Exclude loose parts",
      tip: "Hide POs whose parts still due are all loose (in no assembly, or not on the BOM).",
    },
  ],
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Dec 7" from `YYYY-MM-DD`. */
const monthDay = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`;

// ── Expected in n days (2026-12-03) ────────────────────────────────────────────────────────
//
// By request, in place of Expected this week / next week (Basic) and the eight calendar weeks
// (Advanced's Expected week): the PO's next part to arrive (poDates, the cards' Expected column)
// is expected from today through today + n, the n typed beside it. Basic's pick is that alone;
// Advanced's Expected group splits every PO still to come four ways around it: before today
// (late), in n days, later, and not dated yet. A PO with everything here is in none of them.

export const SOON_DAYS_DEFAULT = 7;
export const SOON_DAYS_MAX = 365;
/** A typed n as a whole number of days, 1 to SOON_DAYS_MAX. */
export const clampSoonDays = (n: number) => Math.min(SOON_DAYS_MAX, Math.max(1, Math.round(n)));

export type ExpectedBand = "before" | "soon" | "later" | "none";

/**
 * Where a PO's next part to arrive falls against today and n days on: "before" today, "soon"
 * (today through today + `days`), "later", "none" (not dated yet); null when nothing is still to
 * arrive. Pass `jobId` for one job's lines of a split PO.
 */
export function expectedBand(r: OpenPoRow, today: string, days: number, jobId?: string): ExpectedBand | null {
  const d = poDates(r.items, jobId);
  if (!d.outstanding) return null;
  if (!d.expected) return "none";
  if (d.expected < today) return "before";
  return d.expected <= addDays(today, days) ? "soon" : "later";
}

/**
 * The same bands for ONE line's own expected date (not the PO's next part); null when nothing of
 * it is still to arrive, or it isn't a part line with receipt data (a charge, a credit).
 */
export function lineBand(l: OpenPoLine, today: string, days: number): ExpectedBand | null {
  if (l.quantity <= 0 || isChargeLine(l) || l.receivedQty == null || l.receivedQty >= l.quantity) return null;
  if (!l.expected) return "none";
  if (l.expected < today) return "before";
  return l.expected <= addDays(today, days) ? "soon" : "later";
}

/**
 * Which lines' deliveries the readiness "once they arrive" counts (2026-12-03, by request): with
 * a pick or ticks about WHEN parts arrive, only the lines that fall in it, so "once the POs
 * expected in 7 days arrive" doesn't count a line of theirs due in 60. Basic: Expected in n days
 * (lines in the n days) and Late (late lines). Advanced: the Expected and Timing ticks. Anything
 * else: undefined, every line still to come.
 */
export function readinessLines(
  pick: { basic: true; tile: string } | { basic: false; expected: ReadonlySet<string>; timing: ReadonlySet<string> },
  today: string,
  days: number,
): ((l: OpenPoLine) => boolean) | undefined {
  if (pick.basic) {
    if (pick.tile === "soon") return (l) => lineBand(l, today, days) === "soon";
    if (pick.tile === "late") return (l) => lineBand(l, today, days) === "before";
    return undefined;
  }
  const { expected, timing } = pick;
  if (!expected.size && !timing.size) return undefined;
  return (l) => {
    const b = lineBand(l, today, days);
    if (!b) return false;
    const timed = !timing.size || (b === "before" ? timing.has("late") : timing.has("coming"));
    return timed && (!expected.size || expected.has(b));
  };
}

/** Is the next part to arrive expected from `today` through `today` + `days`? Pass `jobId` for one job's lines. */
export const expectedWithin = (r: OpenPoRow, today: string, days: number, jobId?: string) => expectedBand(r, today, days, jobId) === "soon";

/** The days "Expected in n days" covers, for hover text: "Dec 3–Dec 10". */
export const soonRange = (today: string, days: number) => `${monthDay(today)}–${monthDay(addDays(today, days))}`;

/**
 * Advanced's Expected options, in order, for `today` and n. "soon" and "later" sit together
 * under one heading that carries n and the dates (2026-12-03, by request): Within and After.
 */
export function expectedOptions(today: string, days: number): { id: ExpectedBand; label: string; tip: string }[] {
  const dayWord = days === 1 ? "day" : "days";
  const end = monthDay(addDays(today, days));
  return [
    { id: "before", label: "Before today", tip: "Next part expected before today: late and still not here" },
    { id: "soon", label: "Within", tip: `Next part expected within the next ${days} ${dayWord}: today through ${end} (${soonRange(today, days)})` },
    { id: "later", label: "After", tip: `Next part expected after the next ${days} ${dayWord}: after ${end}` },
    { id: "none", label: "Not dated yet", tip: "Parts still to come, with no expected date in Total ETO" },
  ];
}

/** Does one PO pass one option of one category? */
export function matchesOption(r: OpenPoRow, cat: AdvCategory, opt: string, ctx: AdvContext): boolean {
  switch (cat) {
    case "received": {
      // Part lines at PO price (moneyOf): what has arrived against what was ordered.
      const m = r.money;
      if (!r.receiptsKnown || m.ordered <= 0) return false;
      if (opt === "all") return m.notReceived <= 0;
      if (opt === "partly") return r.partiallyReceived;
      if (opt === "none") return m.received <= 0;
      return false;
    }
    case "timing": {
      const s = stateCounts(r.items, ctx.today);
      if (opt === "late") return s.outstanding > 0;
      if (opt === "coming") return s.coming > 0;
      return false;
    }
    case "invoiced": {
      // Invoiced is GL-posted, the app's one definition; Left to invoice is the shared per-line
      // formula, signed. The four answers do not overlap.
      const posted = Math.abs(r.invoiced) >= 0.005;
      if (opt === "none") return !posted;
      if (opt === "partly") return posted && hasInvoiceBalance(r.leftToInvoice) && r.leftToInvoice > 0;
      if (opt === "fully") return posted && !hasInvoiceBalance(r.leftToInvoice);
      if (opt === "over") return hasInvoiceBalance(r.leftToInvoice) && r.leftToInvoice < 0;
      return false;
    }
    case "required": {
      const d = poDates(r.items, undefined, ctx.requiredByLine);
      if (!d.outstanding) return false;
      if (opt === "noBom") return !d.required;
      const v = vsRequired(d.expected, d.required);
      if (!v) return false;
      return opt === "after" ? !v.onTime : opt === "inTime" ? v.onTime : false;
    }
    case "expected":
      return expectedBand(r, ctx.today, ctx.soonDays) === opt;
    case "tracking":
      return opt === "has" && ctx.trackedPos.has(r.poNumber);
    case "assembly":
      return ctx.assemblyOf.get(r.poNumber)?.has(opt) ?? false;
    case "looseParts":
      return opt === "exclude" && !onlyLooseParts(ctx.assemblyOf.get(r.poNumber));
    case "jobStatus":
      return r.jobIds.some((j) => ctx.jobStatus.get(j) === opt);
  }
}

const CATEGORIES: AdvCategory[] = ["received", "timing", "invoiced", "required", "expected", "tracking", "assembly", "looseParts", "jobStatus"];

/** A PO passes when, in every category with something ticked, it matches one of the ticks. */
export function advMatch(r: OpenPoRow, f: AdvFilters, ctx: AdvContext, skip?: AdvCategory): boolean {
  for (const cat of CATEGORIES) {
    // `?.`: filters kept from before a group existed (a page that stayed open across an
    // update) have no entry for it, which is nothing ticked.
    const ticks = f[cat];
    if (cat === skip || !ticks?.size) continue;
    let any = false;
    for (const opt of ticks) if ((any = matchesOption(r, cat, opt, ctx))) break;
    if (!any) return false;
  }
  return true;
}

export const advActive = (f: AdvFilters) => CATEGORIES.some((c) => (f[c]?.size ?? 0) > 0);

/** One timeline row's dates (poDates): its next part to arrive is expected after the BOM needs it. */
export const datesArriveAfter = (d: PoDates) => d.outstanding && vsRequired(d.expected, d.required)?.onTime === false;

/**
 * The timeline's Basic pick "Arrives after it's required" (2026-11-20): a PO with a timeline row
 * that would draw red. Supplier rows date the whole PO, project rows each job's own lines, so a
 * PO split across jobs counts when either way of dating it arrives after. The timeline then
 * keeps only the rows that do (datesArriveAfter).
 */
export function arrivesAfterRequired(r: OpenPoRow, requiredByLine: ReadonlyMap<string, string>): boolean {
  if (datesArriveAfter(poDates(r.items, undefined, requiredByLine))) return true;
  return r.jobIds.length > 1 && r.jobIds.some((j) => datesArriveAfter(poDates(r.items, j, requiredByLine)));
}

/**
 * Does one job's share of a PO meet a Basic pick? (2026-11-30, by request.) A pick tests the
 * whole PO, and a PO split across jobs went on every job's project card, so a job whose own
 * lines had all arrived was pulled in under Late with "2/2 received · $0 late". Project cards
 * (and the "on N jobs" counts) now list a PO under a job only when that job's lines meet the
 * pick too. All open keeps a job's share while it owes a delivery or an invoice, the same
 * open rule as the whole PO (open-pos-rules.ts), so a received but not yet invoiced share
 * stays. A PO on one job is unchanged: its one share is the whole PO.
 * Expected in n days (2026-12-03) goes by the job's own next part to arrive. (Basic's Has
 * tracking box is a fact about the whole PO, so it narrows the POs, not the jobs.)
 */
export function shareMeetsPick(
  r: OpenPoRow,
  jobId: string,
  pick: "all" | "after" | "soon" | keyof OpenPoMoney,
  today: string,
  requiredByLine: ReadonlyMap<string, string>,
  soonDays: number = SOON_DAYS_DEFAULT,
): boolean {
  const share = r.shares.find((s) => s.jobId === jobId);
  if (!share) return false;
  // By this job's own next part to arrive, as its card's Expected column does.
  if (pick === "soon") return expectedWithin(r, today, soonDays, jobId);
  if (pick === "after") return datesArriveAfter(poDates(r.items, jobId, requiredByLine));
  if (pick === "all") {
    const s = stateCounts(r.items, today, jobId);
    return s.coming + s.outstanding > 0 || hasInvoiceBalance(share.money.leftToInvoice);
  }
  if (pick === "leftToInvoice") return hasInvoiceBalance(share.money.leftToInvoice);
  return share.money[pick] > 0;
}

/**
 * How many POs each option would leave: those passing every OTHER category's ticks that match
 * this option. So a count reads as "tick this (too) and you get N", within its own category's
 * any-of and on top of the rest.
 */
export function advCounts(rows: readonly OpenPoRow[], f: AdvFilters, ctx: AdvContext, options: Record<AdvCategory, readonly string[]>): Record<AdvCategory, Record<string, number>> {
  const out = {} as Record<AdvCategory, Record<string, number>>;
  for (const cat of CATEGORIES) {
    const base = rows.filter((r) => advMatch(r, f, ctx, cat));
    out[cat] = Object.fromEntries((options[cat] ?? []).map((opt) => [opt, base.filter((r) => matchesOption(r, cat, opt, ctx)).length]));
  }
  return out;
}
