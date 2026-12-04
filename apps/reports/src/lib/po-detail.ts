// ─────────────────────────────────────────────────────────────────────────────
// PO / procurement detail — pure logic shared by the Job Hour Details →
// Procurement drawer (JobProcurement.tsx / PoDetailPanel.tsx) and any other
// caller that needs one PO's detail without a whole BOM page around it (e.g.
// Build Readiness's Upcoming Unlocks, which only has jobId/poNumber/supplier
// and fetches the rest on click via a Server Action).
//
// No "use client", no "server-only" — safe to import from a Server Action
// (build-readiness-po-actions.ts) as well as a client component
// (JobProcurement.tsx), same as hours-filters.ts.
// ─────────────────────────────────────────────────────────────────────────────

import type { BomNode, BomPart, JobBom, PoLineGroup, Vendor } from "@/lib/job-bom";
import type { PartsCostLine } from "@/lib/sync-totaleto";
import { normPn, lineLeftoverKey, type WindowAttribution } from "@/lib/parts-cost-window-attribution";
import { alternateKeys, classifyUnmatched, type MatchReason } from "@/lib/parts-match-reason";
import { normalizeVendor } from "@/lib/vendor-normalize";
import { isNonPoLine, isSdcBillingLine } from "@/lib/parts-actual-sdc";
import { isUncoveredPart } from "@/lib/job-bom-rules";
import { lineLeftToInvoice } from "@/lib/left-to-invoice";

// A minimal shape shared by BOM leaf parts (Assemblies detail table) and the
// flattened Parts List rows — enough to drill + copy.
export type DrillablePart = { id: number; pn: string };

export const DAY = 86_400_000;

// ── Status model ─────────────────────────────────────────────────────────────
// One derived status per part (mirrors the Scheduler's _procPartStatus). Time-
// relative keys (overdue/soon) resolve against a `now` passed by the caller.
//
// `stock` and `process` exist because a requirement with no purchase order is
// not automatically a procurement gap: it can be coming out of inventory or
// being built in-house on an ETO process schedule. Those used to fall through
// to "NO PO" (red) or "ON ORDER" (blue, with no PO to point at) — both wrong.
// `noPO` is now only what job-bom-rules.ts calls genuinely uncovered.

// ── What the PO COLUMN shows for one part (2026-08-28) ──────────────────────
//
// A separate question from `partStatus` above (which answers "how is this
// requirement doing"), and it needs its own rule because the PO cell was
// deriving one inline — and getting it wrong in BOTH directions.
//
// What the cell used to do, in three places:
//
//     poId ? <link> : source === "stock" ? STOCK
//                   : source === "process" ? PROCESS
//                   : <red NO PO>
//
// That is the raw "po_number is blank" definition, not the actionable one, so:
//
//   OVER-LABELLED  Every held part and every already-received part with no PO
//                  painted red. Measured live: job 6000 showed 65 red rows
//                  against 0 actionable; 1148 showed 59 against 0; 1154 32
//                  against 0; 1129 91 against 24. All of the extras were
//                  exactly `hold` or `received`.
//   UNDER-LABELLED The reverse, and the more dangerous one: a part whose PO row
//                  exists but carries POQty 0 or -1 covers nothing, so
//                  `sourceFor` correctly calls it uncovered — but the cell saw
//                  a poId and rendered a PO link, hiding a real gap. Live
//                  examples: 1147 PO 104393 (qty 0), 1143 PO 103689 (qty -1),
//                  1162 PO 106098 (qty 0).
//
// So the red state is now decided by `isUncoveredPart` — the SAME rule the No
// Purchase Order card, the readiness line and the Parts List filter count with
// — and it is checked FIRST, so a stale zero-quantity PO cannot mask a gap.
// Everything else with a blank PO gets a truthful non-red state instead.
export type PoCellState =
  | { kind: "po"; po: string }
  /** Covered by an inventory pull — legitimately needs no PO. */
  | { kind: "stock" }
  /** Built in-house on an ETO process schedule — legitimately needs no PO. */
  | { kind: "process" }
  /** Already satisfied. Whatever route it arrived by, there is nothing to raise. */
  | { kind: "received" }
  /** Paused in ETO. Chasing a PO for something on hold is not an action. */
  | { kind: "hold" }
  /** A genuine, actionable purchasing gap. `stalePo` is a PO that exists but covers no quantity. */
  | { kind: "none"; stalePo: string | null };

export function poCellState(
  p: Pick<BomPart, "status" | "hold" | "source"> & { poId?: string | null; poNumber?: string | null },
): PoCellState {
  // FIRST, so a PO row that covers nothing cannot present as covered.
  if (isUncoveredPart(p)) return { kind: "none", stalePo: p.poNumber ?? p.poId ?? null };
  // `poNumber` first (2026-09-14): on a FlatPart it is the PO of the newest
  // purchase line — the same line the row's supplier and purchased date come from
  // (see flattenBomParts) — while `poId` is the BOM's own PO line, which job-bom.ts
  // orders by supplier NAME, so it is the alphabetically-first vendor's PO rather
  // than the current one. A raw BomPart has no poNumber and still reads poId.
  const po = p.poNumber ?? p.poId;
  if (po) return { kind: "po", po: String(po) };
  if (p.source === "stock") return { kind: "stock" };
  if (p.source === "process") return { kind: "process" };
  if (p.status === "received") return { kind: "received" };
  // Held AND uncovered already returned "none"? No — isUncoveredPart excludes
  // held parts on purpose, so a held part with no PO lands here and reads as
  // paused rather than as a gap somebody should act on.
  if (p.hold) return { kind: "hold" };
  return { kind: "received" };
}

export type StatusKey = "received" | "hold" | "noPO" | "overdue" | "soon" | "ordered" | "stock" | "process";
export type PartStatus = { key: StatusKey; label: string; cls: string; sub: string };

export function partStatus(
  p: { status: BomPart["status"]; source?: BomPart["source"]; hold: boolean; expectedDate: string | null; requiredDate: string | null; poId?: string | null; poNumber?: string | null },
  now: number,
): PartStatus {
  if (p.status === "received") return { key: "received", label: "RECEIVED", cls: "received", sub: "" };
  if (p.hold) return { key: "hold", label: "ON HOLD", cls: "hold", sub: "in ETO" };
  if (p.status === "noPO") return { key: "noPO", label: "NO PO", cls: "noPO", sub: "" };
  if (p.source === "stock") return { key: "stock", label: "FROM STOCK", cls: "stock", sub: "inventory pull" };
  if (p.source === "process") return { key: "process", label: "IN PROCESS", cls: "process", sub: "built in-house" };
  const due = p.expectedDate || p.requiredDate;
  if (due) {
    const t = new Date(due).getTime();
    if (!Number.isNaN(t)) {
      const diff = Math.ceil((t - now) / DAY);
      if (diff < 0) return { key: "overdue", label: "OVERDUE", cls: "overdue", sub: `${Math.abs(diff)}d late` };
      if (diff <= 14) return { key: "soon", label: "DUE SOON", cls: "soon", sub: `in ${diff}d` };
      return { key: "ordered", label: "ON ORDER", cls: "ordered", sub: `in ${diff}d` };
    }
  }
  return { key: "ordered", label: "ON ORDER", cls: "ordered", sub: "" };
}

export const STATUS_PILL: Record<StatusKey, string> = {
  received: "bg-sdc-green-bg text-sdc-green-text",
  ordered: "bg-sdc-blue-light text-sdc-blue-dark",
  soon: "bg-sdc-yellow-bg text-sdc-yellow-text",
  overdue: "bg-sdc-red-bg text-sdc-red-text",
  noPO: "border border-sdc-red-border bg-white text-sdc-red-text",
  hold: "bg-sdc-gray-100 text-sdc-gray-600",
  // Covered, just not by a purchase order — read as progress, not as a gap.
  stock: "bg-sdc-green-bg/70 text-sdc-green-text",
  process: "bg-sdc-blue-light text-sdc-blue-dark",
};

// Light row tint per status — same hues as the status pills, applied to the
// whole Parts-List row so status reads at a glance (with a slightly stronger
// tint on hover). The drill-flash (inline style) still wins over these.
export const STATUS_ROW_BG: Record<StatusKey, string> = {
  received: "bg-sdc-green-bg/90 hover:bg-sdc-green-bg",
  ordered: "bg-sdc-blue-light/75 hover:bg-sdc-blue-light/95",
  soon: "bg-sdc-yellow-bg/90 hover:bg-sdc-yellow-bg",
  overdue: "bg-sdc-red-bg/90 hover:bg-sdc-red-bg",
  noPO: "bg-sdc-red-bg/45 hover:bg-sdc-red-bg/80",
  hold: "bg-sdc-gray-100 hover:bg-sdc-gray-100",
  stock: "bg-sdc-green-bg/50 hover:bg-sdc-green-bg/80",
  process: "bg-sdc-blue-light/60 hover:bg-sdc-blue-light/90",
};

export const COST_BASIS_NOTE: Record<BomPart["costBasis"], string> = {
  po: "This job's purchase order price",
  pull: "Inventory pull price — issued from stock, no PO",
  bom: "Cost entered on the BOM line",
  lastCost: "Last purchased price (LPP) from the item master — no PO on this job",
  listCost: "List price from the item master — no PO and no purchase history",
  none: "No price on the PO, the BOM line or the item master",
};

// True where the price came from something other than a committed PO line, so
// the cell can mark itself as an estimate.
export const isEstimatedCost = (b: BomPart["costBasis"]) => b !== "po" && b !== "none";

export function num(n: number): string {
  return (Math.round(n) || 0).toLocaleString();
}

// Compact date — "Dec 14". Formats a passed ISO string only. "—" for empty/bad.
// "Jan 23 '26" — month, day and a two-digit year (2026-09-13, by request: the
// three Parts List date columns read without a year, and a procurement table
// routinely spans one). Every procurement date cell goes through here, so the
// Purchased and Invoiced columns pick the year up too rather than sitting in the
// same row as three dated neighbours without one.
export function fmtDate(s: string | null | undefined): string {
  if (!s) return "—";
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "—";
  // A calendar date ("2026-09-04", or midnight-UTC of one) parses as UTC midnight, which
  // a US-timezone locale formatter then renders as the PREVIOUS day (Sep 4 -> "Sep 3").
  // Those are dates, not instants, so format them in UTC; a real timestamp stays local.
  const calendarDate = /^\d{4}-\d{2}-\d{2}(T00:00:00(\.0+)?Z)?$/.test(s);
  const tz = calendarDate ? "UTC" : undefined;
  const monthDay = d.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: tz });
  const year = calendarDate ? d.getUTCFullYear() : d.getFullYear();
  return `${monthDay} '${String(year % 100).padStart(2, "0")}`;
}

// Days between two ISO dates (b − a), or null if either is missing/invalid.
export function daysBetween(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!a || !b) return null;
  const da = new Date(a).getTime();
  const db = new Date(b).getTime();
  if (Number.isNaN(da) || Number.isNaN(db)) return null;
  return Math.round((db - da) / DAY);
}

// PM-facing section (spec) label overrides — DISPLAY ONLY, keyed by SpecID.
// Matches the Scheduler's SECTION_LABEL_OVERRIDE so both apps read the same.
export const SECTION_LABEL_OVERRIDE: Record<number, string> = {
  10: "Mechanical Design and Build",
  30: "Control-Related Parts",
  40: "Machine Testing-Related Parts",
  90: "Spare Parts",
};

export function sectionLabelFor(section: BomNode): string {
  const specId = typeof section.id === "string" ? Number(section.id.replace(/\D/g, "")) : Number(section.id);
  const title = SECTION_LABEL_OVERRIDE[specId] ?? section.desc ?? "";
  return `Section ${specId}${title ? ` — ${title}` : ""}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Flatten + join
// ─────────────────────────────────────────────────────────────────────────────

// isNonPoLine now lives with the one SDC-billing definition (parts-actual-sdc.ts).
export { isNonPoLine };

// A BOM leaf part enriched with its parent assembly + the joined PO purchase
// line (category / purchased / invoiced / PO#) and derived lead/due.
// The section a non-BOM row belongs to. A real section id is Total ETO's own
// SpecID, so this string cannot collide with one, and the grouping and filter code
// that reads sectionId keeps working with no special case.
export const NON_BOM_SECTION_ID = "__NON_BOM__";

// Non-BOM rows carry no delivery state: there is no BOM part to be waiting for, so
// a "received" or "late" reading would be an invention. `noPO` is the existing key
// for "nothing to track here".
const NON_BOM_STATUS: PartStatus = { key: "noPO", label: "Not on BOM", sub: "", cls: "text-sdc-muted" };

/**
 * One PURCHASE ORDER's worth of a part, for the part detail panel.
 *
 * The Parts List row stays one row per part — the money on it is the sum of
 * every PO the part was ever bought on, which is the whole reason the row's own
 * unit price is a blend rather than any single purchase's. This is the
 * breakdown behind that blend: one entry per PO, each keeping its OWN price,
 * quantity, invoiced amount and dates, because averaging them is exactly the
 * thing that loses the information someone opens the panel to find. Job 1116's
 * 2090-CTFB-MADD-CFF05 was bought at $166.66, $220.00 and $169.16 on three
 * different POs; no single number describes that honestly.
 *
 * Reconciles by construction, not by a later check: each entry applies the same
 * share division `flattenBomParts` applies to the row (see `shareOf`), and
 * summing a linear function over a partition of the lines gives the same answer
 * as summing it over all of them. `tests/parts-po-breakdown.test.ts` pins that
 * against live jobs anyway, because "by construction" is a claim about code that
 * can stop being true.
 */
export type PartPoGroup = {
  /**
   * The Total ETO ids of the purchase lines in this group — `pod:<PurchaseDetailID>`
   * for PO lines. The group key, and the panel's React key: two POs can share a
   * number across suppliers, and a part can appear twice on ONE PO (33 of job
   * 1116's 1045 part/PO pairs do), so neither the PO number nor the part number
   * identifies a row here.
   */
  lineIds: string[];
  poNumber: string | null;
  supplier: string | null;
  /** Purchase lines rolled into this ONE PO — >1 when a PO carries the part twice. */
  lineCount: number;
  qty: number;
  /**
   * `totalPrice / qty` — the effective unit cost for this PO, so unit × qty is
   * exactly the total shown beside it. Null when qty is 0 (job 1116 has plenty:
   * cancelled lines and zero-quantity corrections), because the alternative is
   * printing Infinity.
   */
  unitPrice: number | null;
  totalPrice: number;
  invoicedAmount: number;
  leftToInvoice: number;
  purchaseDate: string | null;
  invoicedDate: string | null;
  /** From the BOM's own PO lines, joined by lineId — null when unmatched. */
  expectedDate: string | null;
  deliveredDate: string | null;
  /**
   * Received on THIS PO's lines (tblReceiverLog by PurchaseDetailID), same weighting as
   * `qty`. Null when no line matched the BOM's PO lines, so "0" always means a real zero.
   * The BOM part's own `receivedQty` is job-wide (every PO for the item), which is right
   * for readiness and wrong under one PO's heading.
   */
  receivedQty: number | null;
  /** The section (POD.SpecID) of the first matched line; null when unknown. */
  specId: number | null;
};

/** What the BOM's own PO lines say about one purchase line, keyed by lineId. */
export type PoLineFacts = {
  expectedDate: string | null;
  receivedDate: string | null;
  receivedQty?: number;
  specId?: number | null;
};

export type FlatPart = BomPart & {
  /**
   * Why this row exists: "matched" for a BOM part, a `join-*` reason for one the
   * corrected join recovered, or the classification of a purchase line that has no
   * BOM row at all. Every purchase line on the job now reaches the table under one
   * of these, so no money is reported only as a footer summary (2026-09-02).
   */
  matchReason: MatchReason;
  /** True for a synthesized row standing for purchase lines with no BOM part. */
  nonBom: boolean;
  /**
   * How many purchase lines this ONE row is summing.
   *
   * REPORTED 2026-09-03, and it is the whole reason that report happened. Job 1101's
   * credit-card row read PO `07.26 CC`, purchased `Jul 30`, unit `$210`, total
   * `$9,840` — so it looked like a single $9,840 invoice, and it did not even
   * self-add (6 x $210.36 is not $9,840). It was in fact SIX monthly card invoices
   * grouped into one row, because non-BOM lines with no part number group by
   * description and every one of them is described "MISC CC".
   *
   * The money was always right. The row just presented one member's PO number, date
   * and unit price as if they described the whole group. Carrying the count lets the
   * cells say "+5 more" instead of quietly picking one.
   *
   * 1 for an ordinary row, so `> 1` is the only test any renderer needs.
   */
  lineCount: number;
  /**
   * Every PO this part was bought on, newest first — the part detail panel's
   * source, and the honest form of the money the row sums into one figure.
   *
   * Always LIFETIME, even when an Invoiced+range window is active. The window
   * scopes `invoicedAmount` by part number (attributeInvoicedWindow), not per
   * purchase line, so there is no windowed figure to put here; the panel says so
   * rather than showing a lifetime number under a windowed heading.
   */
  poBreakdown: PartPoGroup[];
  /**
   * Invoiced + range only: the invoice events inside the window behind this row's windowed
   * Invoiced $, grouped by PO. `poBreakdown` stays the part's whole history (the whole-job
   * reconciliation reads it); the table swaps this in for what it shows and sums.
   */
  windowPoBreakdown?: PartPoGroup[];
  /**
   * How many UNITS were actually bought, summed over every PO — not `qty`.
   *
   * `qty` is the BOM requirement (`eps.ItemQty`) and stays that way: readiness,
   * the RECEIVED status and the coverage bars all compare it against
   * receivedQty, so repurposing it would move numbers all over the app. The two
   * genuinely differ — job 1116's 2198-C1004-ERS is required once and was bought
   * five times across three POs — and conflating them is what made the old row
   * fail to self-add.
   *
   * This is the quantity `effectiveUnitPrice` divides into, so
   * `effectiveUnitPrice x purchasedQty === totalPrice` exactly.
   */
  purchasedQty: number;
  /**
   * `totalPrice / purchasedQty` — what a unit of this part actually cost the
   * job, blended across every PO when there is more than one.
   *
   * The Unit $ column printed the NEWEST line's price beside a Total covering
   * the whole group, so `Qty 6 x $210.36` visibly failed to make `$9,840`; that
   * was replaced with an em dash in 2026-09-03, which was honest but answered
   * nothing. This is the number that makes the row self-add, and the part panel
   * is where the individual PO prices it blends stay visible and unaveraged.
   *
   * Null when nothing was purchased (the row's total is then a BOM estimate) or
   * when the purchased quantity nets to zero — job 1116 carries cancelled and
   * correcting lines whose quantities cancel out, and `x / 0` is Infinity.
   */
  effectiveUnitPrice: number | null;
  parentPN: string;
  parentDesc: string;
  sectionId: string;
  sectionLabel: string;
  category: string | null;
  purchasedDate: string | null;
  invoicedDate: string | null;
  poNumber: string | null;
  leadDays: number | null;
  st: PartStatus;
  // Power BI "Parts Cost" money fields — from the matched PartsCostLine.
  totalPrice: number; // line totalPrice (fallback unitPrice * qty), always lifetime
  invoicedAmount: number; // lifetime, OR window-scoped when an Invoiced+range window is active
  // null when a window is active: totalPrice stays lifetime while invoicedAmount
  // becomes window-scoped, so "% of lifetime committed value invoiced THIS
  // window" and "lifetime committed minus this window's invoiced slice" are
  // both numbers with no coherent business meaning — not shown rather than
  // silently mixing a monthly figure with a lifetime one (the exact
  // anti-pattern sync-totaleto.ts's own comments repeatedly call out).
  pctInvoiced: number | null; // round(invoiced / total * 100)
  leftToSpend: number | null; // totalPrice - invoicedAmount
  /**
   * Every BOM row this part sits on, in walk order, when there is more than one
   * (2026-12-03). The row itself is the FIRST of them (one row per part, `seen` in
   * flattenBomParts); the PO panel uses these to show the row of the section the PO
   * line was bought for (`scopePartToPo`). Display only: readiness never reads it.
   */
  placements?: BomPlacement[];
};

/** One BOM row of a part: where it sits and that row's own requirement. */
export type BomPlacement = {
  sectionId: string;
  sectionLabel: string;
  parentPN: string;
  parentDesc: string;
  part: BomPart;
};

/** Total ETO's SpecID behind a section id ("S40" → 40); null for the non-BOM section. */
export function specIdOfSection(sectionId: string): number | null {
  if (sectionId === NON_BOM_SECTION_ID) return null;
  const n = Number(sectionId.replace(/\D/g, ""));
  return sectionId && Number.isFinite(n) ? n : null;
}

// The Parts List "Parent Assembly" cell's own text, shared with its sort
// accessor (partsListSortColumns in PoDetailPanel.tsx) so the two can never
// disagree about what a parentless part reads as.
export function parentLineFor(p: FlatPart): string {
  return p.parentPN ? `${p.parentPN}${p.parentDesc ? ` — ${p.parentDesc}` : ""}` : "Loose parts";
}

// Every BOM leaf part flattened + enriched + deduped by part id, so this is a
// true procurement buy-list (each physical part once) — the source for the
// Parts List table, the two summary cards, the top readiness line, and any
// other caller (e.g. a Server Action) that needs one job's full buy-list
// without rendering it.
//
// `activeAttribution` mirrors JobProcurement's own Invoiced+range window
// feature: null (the default) means every figure is lifetime, which is what
// every caller other than JobProcurement.tsx itself wants.
/**
 * Group a part's purchase lines into one entry per PO.
 *
 * `divide` is the caller's share divisor for lines it does not wholly own — the
 * same `shareOf` the row's own money goes through. Passed in rather than looked
 * up here so this function has no opinion about sharing: it partitions and sums,
 * and the caller decides what a line is worth. That is what makes the entries
 * add up to the row exactly, for any divisor.
 *
 * Ordered newest purchase first, which is the order the row's own "primary" PO
 * comes from — so the first entry here IS the PO the Parts List row displays.
 */
export function groupLinesByPo(
  exact: PartsCostLine[],
  alt: PartsCostLine[],
  divide: number,
  dateIndex: Map<string, PoLineFacts>,
): PartPoGroup[] {
  // Keyed by supplier + PO number, NOT by part number: a part bought twice on one
  // PO is one row in this panel, summing both lines, and `lineCount` says so. A
  // null PO number (extra costs) groups under its own single bucket rather than
  // merging with every other null.
  //
  // Supplier is part of the key (2026-09-11) because a PO NUMBER is not a PO: two
  // suppliers can each raise "100815", and the type comment above already said so
  // while this map keyed on the number alone — which would have summed two
  // different vendors' purchases into one row wearing the first vendor's name.
  // The PO drawer this panel opens (onOpenPo) is addressed by supplier + number
  // for the same reason. Vendor names are normalized first, so a trailing space
  // in the feed cannot split one PO into two.
  const buckets = new Map<string, { lines: PartsCostLine[]; weight: number[] }>();
  const add = (l: PartsCostLine, weight: number) => {
    const key = l.poNumber == null ? `\u0000nopo:${l.lineId}` : `${normalizeVendor(l.supplier) ?? ""}::${l.poNumber}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { lines: [], weight: [] }));
    b.lines.push(l);
    b.weight.push(weight);
  };
  for (const l of exact) add(l, 1 / (divide || 1));
  for (const l of alt) add(l, 1);

  const out: PartPoGroup[] = [];
  for (const [, b] of buckets) {
    const w = (f: (l: PartsCostLine) => number) =>
      b.lines.reduce((sum, l, i) => sum + (Number(f(l)) || 0) * b.weight[i], 0);
    const first = b.lines[0];
    const qty = w((l) => l.quantity);
    const totalPrice = w((l) => l.totalPrice);
    // The newest date across the group's lines, matching how the row picks its
    // own displayed purchase date.
    const newest = (pick: (l: PartsCostLine) => string | null) =>
      b.lines.reduce<string | null>((best, l) => {
        const v = pick(l);
        return v && (!best || v > best) ? v : best;
      }, null);
    // Dates come from the BOM's PO lines, matched on the stable line id. A group
    // is "delivered" on the newest receipt any of its lines has.
    const dated = b.lines.map((l) => dateIndex.get(l.lineId)).filter(Boolean) as PoLineFacts[];
    // Receipts on these lines, weighted like `qty` so the two compare.
    let receivedQty: number | null = null;
    let specId: number | null = null;
    for (let i = 0; i < b.lines.length; i++) {
      const f = dateIndex.get(b.lines[i].lineId);
      if (f?.receivedQty != null) receivedQty = (receivedQty ?? 0) + f.receivedQty * b.weight[i];
      if (specId == null && f?.specId != null) specId = f.specId;
    }
    const newestOf = (pick: (d: PoLineFacts) => string | null) =>
      dated.reduce<string | null>((best, d) => {
        const v = pick(d);
        return v && (!best || v > best) ? v : best;
      }, null);
    const groupSupplier = normalizeVendor(first.supplier);
    // SDC never invoices itself for a PO it is the supplier on (same rule
    // tm-parts-source.ts already applies to Part Invoiced Amount) — an SDC line is not a
    // real external invoice and nothing is still owed against it. Judged per LINE through
    // the one shared rule (parts-actual-sdc.ts), never on the group's or the row's name.
    const sdcLine = (l: PartsCostLine) => isSdcBillingLine(l);
    out.push({
      lineIds: b.lines.map((l) => l.lineId),
      poNumber: first.poNumber,
      supplier: groupSupplier,
      lineCount: b.lines.length,
      qty,
      // Guarded, not merely divided: job 1116 carries zero-quantity purchase
      // lines (cancellations, corrections), and `x / 0` is Infinity, which
      // renders as "$Infinity" rather than as the "no meaningful unit price"
      // it actually is.
      unitPrice: qty !== 0 ? totalPrice / qty : null,
      totalPrice,
      invoicedAmount: w((l) => (sdcLine(l) ? 0 : l.actualAmount)),
      leftToInvoice: w((l) => (sdcLine(l) ? 0 : lineLeftToInvoice(l))),
      purchaseDate: newest((l) => l.purchaseDate),
      invoicedDate: newest((l) => l.invoicedDate),
      expectedDate: newestOf((d) => d.expectedDate),
      deliveredDate: newestOf((d) => d.receivedDate),
      receivedQty,
      specId,
    });
  }
  // Newest purchase first; a group with no date sorts last rather than first,
  // the same "nulls last" convention every sortable column here uses.
  out.sort((a, b2) => (b2.purchaseDate ?? "").localeCompare(a.purchaseDate ?? ""));
  return out;
}

export function flattenBomParts(bom: JobBom, partsLines: PartsCostLine[], activeAttribution: WindowAttribution | null = null): FlatPart[] {
  // Expected / received date per purchase line, keyed by the stable id both
  // queries build from POD.PurchaseDetailID. Built once for the whole job.
  const poLineDates = new Map<string, PoLineFacts>();
  for (const v of bom.vendors ?? []) {
    for (const po of v.pos) {
      for (const l of po.lines) {
        if (l.lineId) poLineDates.set(l.lineId, { expectedDate: l.expectedDate, receivedDate: l.receivedDate, receivedQty: l.receivedQty, specId: l.specId ?? null });
      }
    }
  }
  // ── Purchase lines join a BOM row on Total ETO's item id, not on text (2026-10-08) ──
  //
  // A BOM row's `id` IS the item id (job-bom.ts: ChildID) and a purchase line carries
  // the same key (`itemId`, POD.ItemID). The part number text each side shows is a
  // DIFFERENT field — the BOM prints the item master's ItemCompanyID, the line prints
  // the supplier's own spelling — and joining on it is what made the 34-of-1083 spelling
  // mismatches on job 1116, the alternate-spelling recovery below, and the share
  // division for two rows with one part number necessary at all.
  //
  // So a line WITH an item id belongs to the BOM row of that item and to no other, and
  // can never be claimed by text. Only a line with no item id (Extra Costs and non-PO AP
  // lines: freight, fees, tariffs, card charges) goes in the text index, and keeps the
  // old exact / recovered / shared matching, because text is all it has.
  const itemLineIndex = new Map<number, PartsCostLine[]>();
  const lineIndex = new Map<string, PartsCostLine[]>();
  for (const l of partsLines ?? []) {
    if (l.itemId != null) {
      const arr = itemLineIndex.get(l.itemId);
      if (arr) arr.push(l);
      else itemLineIndex.set(l.itemId, [l]);
      continue;
    }
    const key = normPn(l.partNumber);
    if (!key) continue;
    const arr = lineIndex.get(key);
    if (arr) arr.push(l);
    else lineIndex.set(key, [l]);
  }

  // ── Recovering lines the exact-key join misses (2026-09-02) ───────────────
  //
  // normPn only folds case and whitespace, so an upstream part number that differs
  // by punctuation, a job suffix or leading zeros lands on no BOM row and its money
  // was reported as "non-BOM". Measured on job 1101: 4 lines, $635, for a part the
  // BOM does carry.
  //
  // Every alternate is a deterministic transform of a BOM part's OWN number and is
  // only accepted when it resolves to a part number the BOM already has, so this
  // recovers spellings of the same part — it never invents a match between two
  // genuinely different numbers.
  //
  // Built BELOW, after `shareCount` has walked the BOM, from purchase-line keys
  // that are NOT themselves BOM part numbers (2026-09-14). The first version
  // registered every key's alternates first-writer-wins, and the exact spelling's
  // OWN alternate competed with the misspelling's for the same slot: with
  // `MASTN20_325` (BOM, exact) and `MASTN20-325` (hyphen, lines only) both
  // folding to `MASTN20325`, whichever SQL happened to return first claimed the
  // slot. If the exact key won, the lookup handed the part its own exact lines
  // (already counted, skipped) and the hyphen lines stayed orphaned — so whether
  // $635 of job 1101 was recovered depended on row order. A BOM part's exact key
  // never enters this map now, so it cannot shadow a spelling that needs recovery,
  // and two non-BOM spellings folding to one key are merged rather than the
  // second dropped.
  const altLookup = new Map<string, PartsCostLine[]>();
  const usedLines = new Set<PartsCostLine>();
  // Lines taken by a RECOVERY specifically. An exact-key claim is unconditional
  // (two BOM rows sharing a part number are both entitled to it, and `shareOf`
  // splits it) — but it must not re-take a line that an earlier part already
  // recovered under a looser spelling, or the same line is counted twice.
  //
  // This is order-dependent and that is the whole point: measured on 11 active
  // jobs, 1104 over-counted by $8 and 1125 by $169, in both cases a part whose
  // alternate spelling was recovered BEFORE the part holding the exact key was
  // reached. Nine other jobs reconciled to the cent, which is exactly why a guard
  // that reports the difference beats one that absorbs it.
  const altClaimed = new Set<PartsCostLine>();
  for (const arr of lineIndex.values()) {
    arr.sort((a, b) => (b.purchaseDate ?? "").localeCompare(a.purchaseDate ?? ""));
  }
  for (const arr of itemLineIndex.values()) {
    arr.sort((a, b) => (b.purchaseDate ?? "").localeCompare(a.purchaseDate ?? ""));
  }

  const out: FlatPart[] = [];
  const seen = new Set<number>();
  // Every BOM row of each part, including the ones `seen` drops (see FlatPart.placements).
  const placementsById = new Map<number, BomPlacement[]>();
  const now = Date.now();

  const sumLines = (lines: PartsCostLine[], f: (l: PartsCostLine) => number) => {
    let total = 0;
    for (const l of lines) total += f(l);
    return total;
  };

  // ── How many BOM rows share a part number ─────────────────────────────────
  //
  // Summing a part's whole PO history onto its row is right when the part has ONE
  // row. When the same part number appears on two BOM rows, both would claim the
  // full amount and the table would over-count — trading an under-count for an
  // over-count, which is not an improvement.
  //
  // So the part's money is divided evenly across the rows carrying it, and the
  // column still sums to exactly what the job spent on that part. Measured on job
  // 1101: 529 BOM rows, 528 distinct part numbers — exactly one part repeats, so
  // this divisor is 1 for 527 of them. It exists for correctness, not because it
  // is load-bearing on any job seen so far.
  //
  // A pre-pass rather than a post-pass over `out`, so `enrich` stays a single
  // expression per field and there is no second place where a row's money can be
  // rewritten after the fact.
  const shareCount = new Map<string, number>();
  {
    const counted = new Set<number>();
    const countPart = (part: BomPart) => {
      if (counted.has(part.id)) return;
      counted.add(part.id);
      const key = normPn(part.pn);
      if (key) shareCount.set(key, (shareCount.get(key) ?? 0) + 1);
    };
    const countNode = (node: BomNode) => {
      if (node.self) countPart(node.self);
      for (const part of node.parts) countPart(part);
      for (const child of node.children) countNode(child);
    };
    for (const section of bom.roots) {
      for (const part of section.parts) countPart(part);
      for (const child of section.children) countNode(child);
    }
  }
  const shareOf = (pn: string) => shareCount.get(normPn(pn)) || 1;

  // The recovery index — see altLookup's own comment above for why BOM keys are
  // excluded and collisions merged.
  for (const [key, lines] of lineIndex) {
    if (shareCount.has(key)) continue;
    for (const alt of alternateKeys(key)) {
      const existing = altLookup.get(alt.key);
      if (existing) existing.push(...lines);
      else altLookup.set(alt.key, [...lines]);
    }
  }

  const enrich = (p: BomPart, parentPN: string, parentDesc: string, sectionId: string, sectionLabel: string) => {
    const placement: BomPlacement = { sectionId, sectionLabel, parentPN, parentDesc, part: p };
    const placed = placementsById.get(p.id);
    if (placed) placed.push(placement);
    else placementsById.set(p.id, [placement]);
    if (seen.has(p.id)) return;
    seen.add(p.id);
    // ── Exact lines AND differently-spelled ones, together ──────────────────
    //
    // The first version of this only tried the looser keys when the exact one
    // missed entirely, and that is not the shape the problem takes. Job 1101 has a
    // BOM part `MASTN20_325` (underscore) with purchase lines under BOTH
    // `MASTN20_325` and `MASTN20-325` (hyphen): the exact key hit, so recovery
    // never ran, and the hyphen lines stayed orphaned in the non-BOM bucket while
    // the part they belong to sat right there showing a smaller cost.
    //
    // So every spelling is collected, not just the first that resolves. Deduped by
    // line identity, and `usedLines` makes the claim exclusive — the first BOM part
    // to reach a line owns it, so two parts whose numbers collapse to the same
    // loose key cannot both count it.
    // The exact key is claimed UNCONDITIONALLY, `usedLines` notwithstanding: two BOM
    // rows carrying the same part number are both entitled to it, and `shareOf`
    // below is what stops that being a double-count. Skipping an already-claimed
    // line here instead left the second row with nothing while the first still
    // divided its money in two — half the part's cost simply disappearing. Measured
    // on job 1101 as $566 the footer's own guard then reported as unaccounted,
    // which is exactly the job that guard exists to do.
    // ── Exact and recovered lines are divided DIFFERENTLY ───────────────────
    //
    // `shareOf` exists because two BOM rows carrying the same part number are both
    // entitled to that part's exact lines, so each takes a share. Recovered lines
    // are not like that: a differently-spelled line is claimed by exactly ONE row
    // (`usedLines`), so dividing it by a share sends the rest of it nowhere.
    //
    // Measured across 11 active jobs after the first version: 9 reconciled to the
    // cent and 2 did not — 1104 short by $8, 1125 by $169 — and both were jobs
    // where recovery had fired on a part that also shares its number with another
    // BOM row. Same defect twice, found only because the footer's guard reports the
    // difference instead of absorbing it.
    // The row's own purchases, by item id: every one is wholly this row's (the BOM walk
    // emits each item id once — `seen` above), so unlike the text lines below they take
    // no share. `exactLines` / `altLines` are now ONLY lines that had no item id.
    const itemLines = itemLineIndex.get(p.id) ?? [];
    const exactLines = (lineIndex.get(normPn(p.pn)) ?? []).filter((l) => !altClaimed.has(l));
    const altLines: PartsCostLine[] = [];
    let recovered: MatchReason | null = null;
    for (const alt of alternateKeys(p.pn)) {
      const hit = altLookup.get(alt.key);
      if (!hit) continue;
      for (const l of hit) {
        if (usedLines.has(l) || exactLines.includes(l) || altLines.includes(l)) continue;
        altLines.push(l);
        altClaimed.add(l);
        recovered = recovered ?? alt.reason;
      }
    }
    const collected = [...itemLines, ...exactLines, ...altLines];
    const pnLines = collected.length > 0 ? collected : null;
    /** Exact lines take a share; recovered lines belong wholly to this row. */
    const splitSum = (f: (l: PartsCostLine) => number) =>
      sumLines(itemLines, f) + sumLines(exactLines, f) / shareOf(p.pn) + sumLines(altLines, f);
    // "no-purchase", not "non-bom": a row with no line IS a BOM part, it just has
    // nothing bought against it yet, so its money below is the BOM's own estimate
    // rather than spend. Conflating the two put estimate money into a total meant
    // to reconcile against purchase lines — job 1101, $3,630 of stock and
    // not-yet-ordered parts inflating a figure compared against actual PO spend.
    const matchReason: MatchReason = !pnLines ? "no-purchase" : (recovered ?? "matched");
    if (pnLines) for (const l of pnLines) usedLines.add(l);
    // ── The display fields come from ONE line: the newest purchase (2026-09-14) ──
    //
    // `line` was `pnLines[0]` — the newest EXACT line, or the first recovered one
    // when there were no exact lines — and it supplied only the dates and the
    // category, while PO # and supplier preferred the BOM's own PO line
    // (`p.poId`, `p.supplier`). job-bom.ts's poIndex takes `[0]` of a list
    // ORDERED BY supplier name, so on a part bought from two vendors the row wore
    // the alphabetically-first vendor's PO and name beside the newest purchase's
    // date — three cells describing two different purchases, and DEVLOG §70's
    // "PO # = newest purchase line's PO" did not hold. The newest line across
    // every spelling now supplies PO #, supplier, purchased and invoiced dates and
    // category together, and the BOM PO line is the fallback only when the part
    // has no purchase lines at all. Ties on date keep the exact-key line, which
    // sorts first.
    const line = pnLines
      ? pnLines.reduce((best, l) => ((l.purchaseDate ?? "") > (best.purchaseDate ?? "") ? l : best), pnLines[0])
      : null;
    // ── Vendor names normalized here, once (2026-09-03) ────────────────────
    //
    // This is the single point every Parts List consumer reads through — the table,
    // the supplier/manufacturer filter options, the search haystack, the sort, the
    // card view and the export all take their vendor strings from FlatPart. So
    // normalizing here is what makes the filter list agree with the table, which was
    // the reported bug: SDC appeared under several names and picking one option
    // returned a subset of the job's SDC parts.
    //
    // lib/vendor-normalize.ts holds the mapping and the two lookalikes it refuses to
    // merge. The RAW value is untouched on the underlying PartsCostLine, so anything
    // reconciling against Total ETO still can.
    //
    // From the newest purchase line when there is one, the BOM's PO line otherwise
    // — the same source `poNumber` and `purchasedDate` below use, so the three
    // cells describe one purchase.
    const supplier = normalizeVendor(line ? line.supplier : p.supplier);
    // ── EVERY PO line for this part, not just the newest (2026-09-02) ────────
    //
    // This read `line.totalPrice` — the single newest PO line — as the part's cost.
    // Measured on job 1101: 2,132 PO lines across 579 part numbers, so 1,553 lines
    // (73%) belonged to a part's earlier POs and were represented nowhere. The
    // footer read Invoiced $290,266 against the Parts Cost card's $730,483 for the
    // same job, and the difference was not scope or filtering — it was money the
    // table simply never looked at.
    //
    // A part bought three times has cost the job all three, so the money columns sum
    // every line the part has. `line` is still the newest and still supplies the
    // DISPLAY fields (PO #, supplier, dates, category): those are properties of a
    // purchase, not of the part, and the newest is the useful one to show.
    const totalPrice = pnLines ? splitSum((l) => l.totalPrice) : p.unitPrice * p.qty;

    // Lifetime by default. When an Invoiced+range window is active AND
    // resolved, invoicedAmount becomes exactly what was invoiced against THIS
    // part's number within that window (attributeInvoicedWindow already
    // summed across every PO line the part has ever had, not just the newest
    // one lineIndex shows), and pctInvoiced/leftToSpend become null rather
    // than mixing a windowed figure with totalPrice's lifetime one.
    const windowedInvoiced = activeAttribution?.byPartNumber.get(normPn(p.pn));
    // Invoiced in the window against THIS item (by id) — whole, no share.
    const windowedItemInvoiced = activeAttribution?.byItemId.get(p.id) ?? 0;
    // Same change on the invoiced side, and note WHICH field: `actualAmount`, the
    // GL-posted slice — the app's one definition of Parts Actual, and the field
    // getPartsCostFinancials sums for the card. This used `invoicedAmount` (billed,
    // including documents flagged never-to-export), which on 1101 is $749,981
    // against a GL-posted $730,483. Two of this table's columns were therefore
    // measured on a different basis from the card they sit beside.
    //
    // The windowed figure is already summed across every line by
    // attributeInvoicedWindow, so it only needs the same share division.
    // SDC is excluded per LINE (the window's SDC lines are already left out of
    // `windowedInvoiced` by attributeInvoicedWindow), not by this row's one displayed
    // supplier: a part bought from both SDC and an outside supplier keeps the outside
    // invoice. Job 1150's 1150-F-008 showed SDC's $1,500 as invoiced because the newest PO
    // was Pemco's; and the reverse case zeroed an outside supplier's money when the newest
    // PO happened to be SDC's.
    const invoicedAmount = activeAttribution
      ? windowedItemInvoiced + (windowedInvoiced ?? 0) / shareOf(p.pn)
      : pnLines
        ? splitSum((l) => (isSdcBillingLine(l) ? 0 : l.actualAmount))
        : 0;
    const pctInvoiced = activeAttribution
      ? null
      : totalPrice > 0
        ? Math.round((invoicedAmount / totalPrice) * 100)
        : invoicedAmount > 0
          ? 100
          : 0;
    // `alt` is the "belongs wholly to this row" slot of groupLinesByPo: item-id lines and
    // recovered lines are both that, so the breakdown sums to the same totals above.
    const poBreakdown = groupLinesByPo(exactLines, [...itemLines, ...altLines], shareOf(p.pn), poLineDates);
    // Invoiced + range: the invoice events behind this row's windowed Invoiced $, shown as
    // its expanded PO lines instead of the part's whole history (see scopePartToWindow).
    const windowPoBreakdown = activeAttribution
      ? groupLinesByPo(
          activeAttribution.linesByPartNumber.get(normPn(p.pn)) ?? [],
          activeAttribution.linesByItemId.get(p.id) ?? [],
          shareOf(p.pn),
          poLineDates,
        )
      : undefined;
    const purchasedQty = poBreakdown.reduce((sum, g) => sum + g.qty, 0);
    const flat: FlatPart = {
      ...p,
      // After the spread, so it overrides the BomPart's raw value.
      // `?? ""` keeps BomPart's non-nullable `manufacturer: string` contract — a blank
      // stays blank rather than becoming null, which is what every consumer of a BOM
      // row already expects.
      manufacturer: normalizeVendor(p.manufacturer) ?? "",
      parentPN,
      parentDesc,
      sectionId,
      sectionLabel,
      category: line?.category ?? null,
      purchasedDate: line?.purchaseDate ?? null,
      invoicedDate: line?.invoicedDate ?? null,
      // Same line as the two dates above and `supplier` — see `line`.
      poNumber: line ? line.poNumber : (p.poId ?? null),
      supplier,
      leadDays: daysBetween(line?.purchaseDate ?? null, p.expectedDate),
      st: partStatus(p, now),
      totalPrice,
      invoicedAmount,
      pctInvoiced,
      // ── The ONE shared kernel (2026-09-03) ────────────────────────────────
      //
      // `lineLeftToInvoice` is `totalPrice − actualAmount` per line, and this used to
      // spell that out here. Identical arithmetic — share division is linear, so
      // splitSum of the difference is the difference of the splitSums — but no longer
      // a SECOND copy of it. Monthly ETC calls the same function over the same lines,
      // which is what stops the two drifting apart again (lib/left-to-invoice.ts).
      //
      // Signed on purpose: the aggregate floor belongs on a total, never on one row,
      // and this column shows genuine over-invoicing as a negative.
      //
      // Built in-house (`p.source === "process"`) or pulled from inventory
      // (`p.source === "stock"`) is zeroed regardless (2026-09-16, in-house;
      // extended to stock pulls 2026-09-17, by request — an item pulled from
      // stock is never invoiced by anyone either): with no purchase lines, the
      // `pnLines` fallback below reads `totalPrice - invoicedAmount` as
      // `totalPrice - 0`, i.e. the BOM's own cost ESTIMATE, which is not money
      // any supplier invoice will ever be raised against. Left as a real (if
      // estimated) figure in Total $ — just not counted as still owed.
      // Bought FROM Steven Douglas Corp (2026-09-17, by request) joins that same
      // zeroed set for the same reason: SDC does not invoice itself, so nothing
      // is ever "left to invoice" on a line it supplied.
      //
      // EVERY row with no purchase lines owes $0 (2026-10-08, by request), not just
      // those three. The three were the cases someone had noticed; the rule behind them is
      // that nothing bought means nothing to be invoiced, and Monthly ETC already reads it
      // that way (it sums purchase lines only). A part that is simply not bought yet — or
      // whose only purchase the "Rewind to" cutoff removed — was the gap: job 1161 at 09/30
      // read $23 here against ETC's $11,243. Its estimate stays in Total $ and in the
      // footer's "not bought yet" line, and is never reported as spend.
      // A row's purchase lines decide its figure whatever its source (2026-11-06, by request).
      // This used to force `process` and `stock` rows to $0 outright. That was written for
      // rows with NO lines, where the old `totalPrice - invoicedAmount` fallback read the BOM
      // estimate as owed — and the "no lines → $0" branch below now covers exactly that. For a
      // row that DOES have lines it only hid money: job 1106's KQ2L07-34A was bought and
      // invoiced ($1,186.56), then reversed and re-sourced from stock, so its lines net to
      // −$1,186.56 — Monthly ETC and Analysis showed that, the Parts List showed $0.
      leftToSpend: activeAttribution ? null : pnLines ? splitSum((l) => (isSdcBillingLine(l) ? 0 : lineLeftToInvoice(l))) : 0,
      matchReason,
      nonBom: false,
      // A BOM part bought three times is three lines under one row, same as below.
      lineCount: pnLines?.length ?? 1,
      // Same lines, same share divisor, partitioned by PO — so these entries sum
      // to `totalPrice` / `invoicedAmount` above rather than being a second,
      // independently-derived set of numbers that could drift from them.
      poBreakdown,
      windowPoBreakdown,
      purchasedQty,
      // Derived from the SAME two fields the row displays, not recomputed from
      // the lines — so "unit x purchased qty = total" is an identity here rather
      // than an arithmetic coincidence that a later edit could break.
      effectiveUnitPrice: purchasedQty !== 0 ? totalPrice / purchasedQty : null,
    };
    out.push(flat);
  };

  const walk = (node: BomNode, sectionId: string, sectionLabel: string) => {
    // A "Both Assembly and Contents" assembly is itself one of the things to
    // buy (job-bom-rules.ts: BomNode.self). It belongs in the buy-list next to
    // the loose parts, not only in the tree.
    if (node.self) enrich(node.self, node.pn, node.desc, sectionId, sectionLabel);
    for (const p of node.parts) enrich(p, node.pn, node.desc, sectionId, sectionLabel);
    for (const c of node.children) walk(c, sectionId, sectionLabel);
  };

  for (const section of bom.roots) {
    const sectionId = String(section.id);
    const sectionLabel = sectionLabelFor(section);
    // Loose parts directly under the section have no parent assembly.
    for (const p of section.parts) enrich(p, "", "", sectionId, sectionLabel);
    for (const c of section.children) walk(c, sectionId, sectionLabel);
  }
  for (const flat of out) {
    const placed = placementsById.get(flat.id);
    if (placed && placed.length > 1) flat.placements = placed;
  }

  // ── Every remaining purchase line becomes a real row (2026-09-02) ─────────
  //
  // These are the lines no BOM part claimed. They used to reach the screen only as a
  // footer sentence — "$88,643 sits on 90 part numbers with no BOM row" — which is
  // an assertion the reader cannot check and cannot act on. Measured on job 1101
  // that sentence stood for 471 purchase lines: freight, tariffs, outside processes,
  // supplier fees, expense reimbursements, discounts, and parts bought against a
  // superseded revision. Each is now a row, carrying its own classified reason.
  //
  // Grouped by part number so the table reads as one row per thing bought rather
  // than 180 identical "Shipping" lines — the same grain the BOM rows use, and the
  // money is the same either way. `usedLines` is what keeps this disjoint from the
  // matched set: a line consumed by a BOM row (including one recovered by the
  // corrected join) can never also appear here, so matched ∩ non-BOM is empty by
  // construction rather than by a later reconciliation step.
  const leftovers = new Map<string, PartsCostLine[]>();
  for (const l of partsLines ?? []) {
    if (usedLines.has(l)) continue;
    const key = lineLeftoverKey(l);
    const arr = leftovers.get(key);
    if (arr) arr.push(l);
    else leftovers.set(key, [l]);
  }
  // Windowed Invoiced view: money invoiced in the window against something with no
  // purchase line to group under (a non-PO card charge, say) still gets its row, built
  // from the window's own lines — otherwise it vanishes and the table total falls short
  // of the month's spend. SDC-supplied rows stay $0 below ("SDC never invoices itself").
  if (activeAttribution) {
    for (const [key, w] of activeAttribution.nonBomByKey) if (!leftovers.has(key)) leftovers.set(key, w.lines);
  }

  let syntheticId = -1;
  for (const [, lines] of leftovers) {
    const first = lines[0];
    const totalPrice = sumLines(lines, (l) => l.totalPrice);
    const supplier = normalizeVendor(first.supplier);
    // Same per-LINE "SDC never invoices itself" rule as the BOM branch above (PO-backed SDC
    // lines only — a non-PO AP invoice from SDC, job 1106's "Adjustment to match Sage", is
    // real). In a window the SDC lines are already out of nonBomByKey.
    const nonBomWindow = activeAttribution?.nonBomByKey.get(lineLeftoverKey(first));
    const invoicedAmount = activeAttribution
      ? (nonBomWindow?.amount ?? 0)
      : sumLines(lines, (l) => (isSdcBillingLine(l) ? 0 : l.actualAmount));
    const reason = classifyUnmatched(first.partNumber, first.description, totalPrice, null);
    const nonBomBreakdown = groupLinesByPo(lines, [], 1, poLineDates);
    const nonBomPurchasedQty = nonBomBreakdown.reduce((sum, g) => sum + g.qty, 0);
    out.push({
      // Negative synthetic ids: BomPart ids are Total ETO's own positive keys, so
      // these cannot collide with a real part, and anything keyed on id (the drill
      // target, the row key) keeps working without a special case.
      id: syntheticId--,
      pn: first.partNumber ?? "",
      desc: first.description ?? "",
      qty: lines.reduce((s2, l) => s2 + l.quantity, 0),
      unitPrice: first.unitPrice,
      supplier,
      // BomPart.manufacturer is non-nullable; a purchase line's may be null.
      manufacturer: normalizeVendor(first.manufacturer) ?? "",
      poId: first.poNumber,
      expectedDate: null,
      requiredDate: null,
      receivedDate: null,
      parentPN: "",
      parentDesc: "",
      sectionId: NON_BOM_SECTION_ID,
      sectionLabel: "Not on the BOM",
      category: first.category,
      purchasedDate: first.purchaseDate,
      invoicedDate: first.invoicedDate,
      poNumber: first.poNumber,
      leadDays: null,
      st: NON_BOM_STATUS,
      // ── The fourteen fields the `as FlatPart` cast used to hide ──────────────
      //
      // Removed 2026-09-04, chasing `NaN%` on the readiness bar. The cast silenced a
      // missing-property check, and `receivedQty` was one of fourteen required BomPart
      // fields these synthesized rows never set — so `Math.min(undefined, qty)` was NaN,
      // `coveredQty` was NaN, and a NaN numerator over a perfectly good total printed
      // `NaN%`. Every one of the other thirteen was the same accident waiting on a
      // different consumer.
      //
      // A non-BOM row stands for purchase lines with NO BOM requirement, so these are
      // not placeholders — they are what that actually means:
      //
      //   nothing was required, so nothing is outstanding and nothing was pulled
      poQty: lines.reduce((s2, l) => s2 + l.quantity, 0),
      receivedQty: 0,
      pullQty: 0,
      //   the money came from the purchase line itself, not from a BOM or a price list
      costBasis: "po",
      source: "po",
      //   there is no BOM edge, so there is no release status to report. "assemblyOnly"
      //   is the one that does not ask anything to be exploded into contents.
      release: "assemblyOnly",
      isAssembly: false,
      //   dates the BOM would have carried; a purchase line has only its own
      originalDate: null,
      revisedDate: null,
      poDate: first.purchaseDate,
      //   "ordered", NOT "noPO", and this one is load-bearing. `isUncoveredPart` is
      //   `status === "noPO" && !hold`, so "noPO" here would have turned every non-BOM
      //   row into a procurement gap — on job 1101 that is 95 rows, taking the readiness
      //   line's "4 uncovered" to 99. These rows are the opposite of a gap: each one
      //   stands for a purchase that HAS been made and simply has no BOM requirement
      //   behind it. `st` above still displays "Not on BOM", which is the fact a reader
      //   needs; this is the fact the coverage rules need.
      //
      //   Before the cast was removed this field was `undefined`, so the count came out
      //   right by accident — undefined is not "noPO". It is right by rule now.
      status: "ordered",
      hold: false,
      //   change-packet tagging is a BOM-release concept
      packetId: null,
      packetLabel: null,
      totalPrice,
      invoicedAmount,
      pctInvoiced: activeAttribution ? null : totalPrice > 0 ? Math.round((invoicedAmount / totalPrice) * 100) : invoicedAmount > 0 ? 100 : 0,
      // Same shared kernel as the BOM branch above. These rows own their lines
      // outright (no share split), so it is a plain sum — except an SDC-supplied
      // line, which is never left to invoice for the same reason as the BOM branch.
      leftToSpend: activeAttribution ? null : lines.reduce((s2, l) => s2 + (isSdcBillingLine(l) ? 0 : lineLeftToInvoice(l)), 0),
      matchReason: reason,
      nonBom: true,
      lineCount: lines.length,
      // Divisor 1: a non-BOM row owns its lines outright — `usedLines` makes the
      // leftover set disjoint from every matched row, so there is nobody to share
      // with. Job 1101's "MISC CC" row is the case this panel was needed for:
      // six monthly card invoices under one row, which the table used to present
      // as a single $9,840 purchase dated Jul 30.
      poBreakdown: nonBomBreakdown,
      windowPoBreakdown: activeAttribution ? groupLinesByPo(nonBomWindow?.lines ?? [], [], 1, poLineDates) : undefined,
      purchasedQty: nonBomPurchasedQty,
      effectiveUnitPrice: nonBomPurchasedQty !== 0 ? totalPrice / nonBomPurchasedQty : null,
    });
  }

  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// PO grouping
// ─────────────────────────────────────────────────────────────────────────────

export const NO_PO_KEY = "__NO_PO__";

// Whether a Parts List row gets a drop-down of PO sub-rows. One PO means the
// sub-row would repeat the parent row's own figures, so the row has no chevron,
// no click-to-expand, and nothing to unfold; the PO # cell already opens that PO.
export function hasPoSubRows(p: Pick<FlatPart, "poBreakdown">): boolean {
  return p.poBreakdown.length > 1;
}

// Whether a Parts List row's money cells are a SUBTOTAL of the sub-rows drawn under it
// (2026-10-12). An open part shows its money twice — once on the row, once split across
// its POs — and the footer counts only the row, so a reader adding up what is on screen
// overshoots. The row's money is dimmed while it is open, with a hover note.
//
// Not under the "Left to invoice" filter: it hides the POs with no balance, so the
// sub-rows left no longer sum to the row and the note would be false.
export function moneyIsSubtotal(p: Pick<FlatPart, "poBreakdown">, open: boolean, onlyLeftToInvoice: boolean): boolean {
  return open && !onlyLeftToInvoice && hasPoSubRows(p);
}

export const SUBTOTAL_MONEY_NOTE = "Total of the rows below. Not counted twice in the footer.";

export type PoGroup = {
  poKey: string;
  poNumber: string | null;
  parts: FlatPart[];
  received: number;
  total: number;
  expected: string | null; // soonest expected date among the PO's parts
  status: "received" | "ordered" | "noPO";
  pastDue: boolean;
};

// Build one PO's group (received/expected/status rollup) from the parts
// sharing a supplier + PO key. Shared by the Card view and the table/assembly
// PO-panel.
export function makePoGroup(poKey: string, poParts: FlatPart[]): PoGroup {
  const isNoPo = poKey === NO_PO_KEY;
  const received = poParts.filter((p) => p.st.key === "received").length;
  const total = poParts.length;
  let expected: string | null = null;
  for (const p of poParts) {
    if (p.expectedDate && (!expected || p.expectedDate.slice(0, 10) < expected.slice(0, 10))) expected = p.expectedDate;
  }
  const pastDue = poParts.some((p) => p.st.key === "overdue");
  const status: PoGroup["status"] = isNoPo ? "noPO" : received >= total ? "received" : "ordered";
  // The PO number is the KEY, not `poParts[0].poNumber` (2026-09-14): since
  // `partsOnPo` resolves a PO through every part's breakdown groups, the first
  // part's own displayed PO can be a different (newer) one.
  return { poKey, poNumber: isNoPo ? null : poKey, parts: poParts, received, total, expected, status, pastDue };
}

// ── Resolving one PO across the buy-list (2026-09-14) ───────────────────────
//
// A part carries ONE displayed PO (its newest purchase) but may have been bought
// on several — `poBreakdown` lists them all. The PO drawer used to find its parts
// by `p.supplier === sup && p.poNumber === po`, so a part bought on POs A (older)
// and B (newer) was only ever found under B: clicking A from the part panel or an
// unfolded sub-row (both of which hand over A's supplier + number) matched
// nothing, and the caller returned in silence. These helpers look through the
// groups instead, and the drawer then shows each part at THAT PO's own figures
// (`scopePartToPo`) rather than its lifetime totals under a single PO's heading.

/** What a part with no supplier is shown and keyed as. */
export const UNKNOWN_SUPPLIER = "Unknown supplier";

/** One comparable key per supplier: normalized spelling, or the unknown bucket. */
export function supplierKey(supplier: string | null | undefined): string {
  const n = normalizeVendor(supplier);
  return n == null || n === UNKNOWN_SUPPLIER ? UNKNOWN_SUPPLIER : n;
}

/** The part's group for this supplier + PO, if it was bought on it. */
export function findPoGroup(p: FlatPart, supplier: string | null, poNumber: string): PartPoGroup | undefined {
  const sup = supplierKey(supplier);
  return p.poBreakdown.find((g) => g.poNumber === poNumber && supplierKey(g.supplier) === sup);
}

/**
 * Every part with a purchase on this supplier + PO — through the breakdown
 * groups, not the single displayed PO. A part whose displayed PO matches but
 * whose groups do not (a part with no purchase lines, showing the BOM's own PO
 * line) is still included, so a PO that is raised but not yet in the purchase
 * pipeline can be opened. A null PO number is the "parts without PO" bucket per
 * supplier, exactly as before.
 */
export function partsOnPo(parts: readonly FlatPart[], supplier: string | null, poNumber: string | null): FlatPart[] {
  const sup = supplierKey(supplier);
  if (poNumber == null) return parts.filter((p) => p.poNumber == null && supplierKey(p.supplier) === sup);
  return parts.filter((p) => (p.poNumber === poNumber && supplierKey(p.supplier) === sup) || findPoGroup(p, supplier, poNumber) !== undefined);
}

/**
 * The part as it stands on ONE PO: money, quantity, unit price, line count and
 * purchase/invoice dates from that PO's own group, everything BOM-side (Qty,
 * description, required/expected/received dates, status) unchanged.
 *
 * Unchanged when the part has no group for the PO (nothing bought on it — its
 * figures are already the BOM estimate) and for the no-PO bucket, whose groups
 * are per-line extra costs with no single PO to scope to.
 *
 * And the PO's own line, not the job's (2026-12-03, display only). Job 1101's
 * gripper 0305521 sits on specs 10–14 and on spec 40; PO 107664 buys spec 40's
 * three and has received none. The panel showed spec 10's row (Qty 1, parent
 * 1101-C-000) because a part keeps its first BOM row, and RECEIVED because the
 * part's receipts add up every PO on the job (the earlier POs brought 40). So:
 *   • the BOM row is the one in the section the PO line was bought for
 *     (`placements`, matched on POD.SpecID), else the part's first row;
 *   • received, delivered, expected and the status are this PO's lines';
 *   • a non-BOM row (Shipping: 189 across 194 lines on the job) shows this PO's
 *     quantity and price, not the job's.
 * Readiness never reads a scoped part: it stays job-wide, as Build Readiness has it.
 */
export function scopePartToPo(p: FlatPart, supplier: string | null, poNumber: string | null, now: number): FlatPart {
  if (poNumber == null) return p;
  const g = findPoGroup(p, supplier, poNumber);
  if (!g) return p;
  return {
    ...p,
    ...(p.nonBom ? { qty: g.qty, poQty: g.qty, unitPrice: g.unitPrice ?? p.unitPrice } : onThisPoLine(p, g, now)),
    poNumber: g.poNumber,
    supplier: g.supplier,
    purchasedDate: g.purchaseDate,
    invoicedDate: g.invoicedDate,
    totalPrice: g.totalPrice,
    invoicedAmount: g.invoicedAmount,
    pctInvoiced: g.totalPrice > 0 ? Math.round((g.invoicedAmount / g.totalPrice) * 100) : g.invoicedAmount > 0 ? 100 : 0,
    leftToSpend: g.leftToInvoice,
    lineCount: g.lineCount,
    poBreakdown: [g],
    purchasedQty: g.qty,
    effectiveUnitPrice: g.unitPrice,
  };
}

/** A BOM part's row and receipt fields as they stand on one PO's lines (see scopePartToPo). */
function onThisPoLine(p: FlatPart, g: PartPoGroup, now: number): Partial<FlatPart> {
  const here = g.specId == null ? undefined : p.placements?.find((pl) => specIdOfSection(pl.sectionId) === g.specId);
  const row: Partial<FlatPart> = here
    ? {
        qty: here.part.qty,
        release: here.part.release,
        isAssembly: here.part.isAssembly,
        requiredDate: here.part.requiredDate,
        hold: here.part.hold,
        packetId: here.part.packetId,
        packetLabel: here.part.packetLabel,
        parentPN: here.parentPN,
        parentDesc: here.parentDesc,
        sectionId: here.sectionId,
        sectionLabel: here.sectionLabel,
      }
    : {};
  // No PO line matched (the BOM's PO query failed or missed it): keep the job-wide receipts.
  const line: Partial<FlatPart> =
    g.receivedQty == null
      ? {}
      : {
          receivedQty: g.receivedQty,
          receivedDate: g.receivedQty > 0 ? g.deliveredDate : null,
          expectedDate: g.expectedDate ?? p.expectedDate,
          status: g.qty > 0 && g.receivedQty >= g.qty ? "received" : g.qty > 0 ? "ordered" : p.status,
        };
  const next = { ...p, ...row, ...line };
  return { ...row, ...line, st: partStatus(next, now) };
}

// Matches a real PO ("PO 1234") against a bare int and a zero-padded string
// alike (TotalETO's own inconsistency, not the Scheduler's parseInt-based
// match). Returns undefined when there's no match, which is the signal to
// keep the BOM-derived counts.
export function findAuthoritativePo(vendors: Vendor[] | undefined, poNumber: string | null): PoLineGroup | undefined {
  if (!vendors?.length || !poNumber) return undefined;
  const target = parseInt(poNumber, 10);
  for (const v of vendors) {
    for (const po of v.pos) {
      if (po.poId === poNumber) return po;
      const a = parseInt(po.poId, 10);
      if (!Number.isNaN(a) && !Number.isNaN(target) && a === target) return po;
    }
  }
  return undefined;
}

// Authoritative supplier rollup (received / itemCount across all the
// supplier's POs), matched by vendor name. Undefined when the supplier has no
// PO data.
//
// Both sides normalized (2026-09-14). The card's `supplier` is a FlatPart's —
// already through normalizeVendor, so SDC reads "Steven Douglas Corp (SDC)" —
// while `Vendor.name` is Total ETO's raw `CName` ("Steven Douglas Corp."). A raw
// comparison never matched the SDC card, which silently fell back to the
// BOM-derived bar. Several raw vendor rows can fold to one normalized name, so
// they are summed rather than the first one taken.
export function authoritativeVendorRollup(vendors: Vendor[] | undefined, supplier: string): { received: number; itemCount: number; pct: number } | undefined {
  if (!vendors?.length) return undefined;
  const key = supplierKey(supplier).toLowerCase();
  const matched = vendors.filter((x) => supplierKey(x.name).toLowerCase() === key);
  if (!matched.length) return undefined;
  let received = 0;
  let itemCount = 0;
  for (const v of matched) {
    for (const po of v.pos) {
      received += po.received;
      itemCount += po.itemCount;
    }
  }
  if (itemCount === 0) return undefined;
  return { received, itemCount, pct: Math.round((received / itemCount) * 100) };
}

// ─────────────────────────────────────────────────────────────────────────────
// A date range scopes a grouped row to the POs inside it (2026-10-06)
//
// A row stands for every PO a part was ever bought on. Judged on its newest PO alone, a
// range that ended before that PO hid the whole row; kept whole, it dragged the part's
// out-of-range POs into the columns and the footer. Job 1150, Purchase to 9/30: the
// "Expense reimbursement" row carried a 10/2 invoice and VMI a 10/5 PO, so Total $ read
// $2,444 high and Invoiced $ $2,213 high, and both rows listed October POs under a
// September filter.
//
// The money fields of a row are, by construction, the sum of its poBreakdown groups
// (tests/parts-po-breakout.test.ts pins that), so scoping a row is re-summing the groups
// that are in range — no second calculation. The whole-job reconciliation reads the
// UNSCOPED rows, so it still balances.

const dayOf = (v: string | null | undefined): string | null => (v ? v.slice(0, 10) : null);

// A missing date can sit inside an open-ended range but not a closed one (2026-10-07).
// "To 10/7" with no start means everything up to then, and a row with no date at all
// (a BOM part nothing has been bought against) is not after 10/7, so it stays; it
// vanished on any bound before, even for a row that owed $7,650. With both bounds set
// the user asked for a window, and a row with no date cannot be placed in it.
export function dayInRange(v: string | null | undefined, from: string, to: string): boolean {
  const day = dayOf(v);
  if (!day) return !(from && to);
  return !(from && day < from) && !(to && day > to);
}

const newestDay = (groups: PartPoGroup[], pick: (g: PartPoGroup) => string | null): string | null =>
  groups.reduce<string | null>((best, g) => {
    const v = pick(g);
    return v && (!best || v > best) ? v : best;
  }, null);

/** Re-sums a row from the given PO groups. `groups` is already ordered newest purchase first. */
function rebuildFromGroups(p: FlatPart, groups: PartPoGroup[], poBreakdown: PartPoGroup[]): FlatPart {
  const totalPrice = groups.reduce((s, g) => s + g.totalPrice, 0);
  const purchasedQty = groups.reduce((s, g) => s + g.qty, 0);
  const head = poBreakdown[0];
  return {
    ...p,
    totalPrice,
    purchasedQty,
    effectiveUnitPrice: purchasedQty !== 0 ? totalPrice / purchasedQty : null,
    lineCount: poBreakdown.reduce((s, g) => s + g.lineCount, 0),
    poBreakdown,
    purchasedDate: newestDay(poBreakdown, (g) => g.purchaseDate) ?? p.purchasedDate,
    invoicedDate: newestDay(poBreakdown, (g) => g.invoicedDate) ?? p.invoicedDate,
    poNumber: head ? head.poNumber : p.poNumber,
    supplier: head?.supplier ?? p.supplier,
    ...(p.nonBom ? { qty: purchasedQty, poQty: purchasedQty } : {}),
  };
}

/**
 * Purchase / Exp Date / Delivered / Invoiced-before-the-window-resolves: the row keeps only
 * the PO groups `keep` accepts, and its money, dates and PO list follow. Null when none are
 * in range. A row with no PO groups (a BOM estimate) is returned as is — the caller judges
 * it on its own date.
 */
export function scopePartToGroups(p: FlatPart, keep: (g: PartPoGroup) => boolean): FlatPart | null {
  if (p.poBreakdown.length === 0) return p;
  const kept = p.poBreakdown.filter(keep);
  if (kept.length === 0) return null;
  if (kept.length === p.poBreakdown.length) return p;
  const totalPrice = kept.reduce((s, g) => s + g.totalPrice, 0);
  const invoicedAmount = kept.reduce((s, g) => s + g.invoicedAmount, 0);
  const inHouse = p.source === "process" || p.source === "stock";
  const next = rebuildFromGroups(p, kept, kept);
  return {
    ...next,
    invoicedAmount,
    pctInvoiced: p.pctInvoiced === null ? null : totalPrice > 0 ? Math.round((invoicedAmount / totalPrice) * 100) : invoicedAmount > 0 ? 100 : 0,
    leftToSpend: p.leftToSpend === null || inHouse ? p.leftToSpend : kept.reduce((s, g) => s + g.leftToInvoice, 0),
  };
}

/**
 * Invoiced + a range (window resolved). The row's Invoiced $ is already the window's; this
 * swaps its expanded PO lines for the window's own invoice events (so they add up to it) and
 * limits Total $ to what had been purchased by the end date — a PO placed after `to` is not
 * part of "through 9/30".
 */
export function scopePartToWindow(p: FlatPart, to: string): FlatPart {
  const win = p.windowPoBreakdown;
  if (!win) return p;
  const committed = p.poBreakdown.filter((g) => !to || !g.purchaseDate || dayOf(g.purchaseDate)! <= to);
  const next = rebuildFromGroups(p, committed.length > 0 || p.poBreakdown.length === 0 ? committed : [], win);
  return {
    ...next,
    // No PO history at all (a BOM estimate): nothing to re-sum, keep the row's own Total $.
    totalPrice: p.poBreakdown.length === 0 ? p.totalPrice : next.totalPrice,
    purchasedQty: p.poBreakdown.length === 0 ? p.purchasedQty : next.purchasedQty,
    effectiveUnitPrice: p.poBreakdown.length === 0 ? p.effectiveUnitPrice : next.effectiveUnitPrice,
    invoicedAmount: p.invoicedAmount,
  };
}
