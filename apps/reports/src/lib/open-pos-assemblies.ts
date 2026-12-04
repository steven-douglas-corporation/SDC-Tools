import { quantityReadiness } from "@/lib/job-bom-rules";
import { READINESS_PARTS_VERSION, readinessPartsVersion, type AssemblyPart, type AssemblyParts, type ReadinessParts } from "@/lib/build-readiness-assembly-parts";
import { isLooseUnitKey } from "@/lib/build-readiness-tree";
import { isChargeLine, type OpenPoLine, type OpenPoRow } from "@/lib/open-pos-rules";

export { isLooseUnitKey };

// ── Open POs: Split by assembly (2026-12-03, by request) ─────────────────────────────────
//
// Project cards can list a job's POs under the assembly each line's part belongs to, with
// assembly readiness on each heading, now and once the POs shown arrive. The assemblies and
// their parts come from the Build Readiness pass (build-readiness-assembly-parts.ts); the PO
// lines are the page's own. A line joins an assembly by Total ETO's ItemID: the PO line's
// itemId is the BOM part's id. Pure, no React, no I/O: tested on its own.
//
// Readiness is Build Readiness's quantity formula (quantityReadiness): over the assembly's parts
// (its own, or with the tree everything under it, 2026-12-04), each part's quantity in hand capped
// at what the BOM needs, over what it needs.
//   now    in hand: PO receipts plus stock pulled.
//   after  in hand plus what is still to arrive on the POs shown (by request: it follows the
//          filters, so "Expected in 7 days" reads as readiness once those deliveries land).
// In hand and still-to-arrive are per part across the whole job, as the BOM counts receipts:
// a part used in two assemblies counts toward both, the same as on Build Readiness.

/** A set of parts' readiness as Open POs gets it: totals over ALL the parts, details of those on open POs. */
export type ReadinessBase = {
  /** Over every part (quantityReadiness). */
  requiredQty: number;
  coveredQty: number;
  /** Only the parts on the page's open PO lines, by ItemID: [quantity needed, in hand]. */
  items: Record<string, [qty: number, inHand: number]>;
  /**
   * How many of the parts NOT in `items` are short (in hand below what's needed): on no PO the
   * page has, so no PO will bring them (2026-12-04, for "100% by"). Absent counts as none.
   */
  shortNotOnPos?: number;
};

/** One assembly as Open POs gets it. */
export type OpenPoAssembly = ReadinessBase & { key: string; label: string };

export type JobAssemblies = {
  /** When Build Readiness last walked this job's BOM, ISO. */
  computedAt: string;
  units: OpenPoAssembly[];
  /**
   * The assembly tree (2026-12-04): sections and assemblies, each rolled up over everything under
   * it, cut down to those with a part on the page's PO lines, parents first (assemblyTreeFor).
   * Empty for a copy older than version 2: the page then lists the assemblies flat.
   */
  tree: TreeNode[];
  /**
   * The whole job (2026-12-03), for the project card's readiness bar: the same parts and
   * formula as Build Readiness's job figure. Null when the pass stored no job parts, or the
   * BOM needs nothing yet (nothing released).
   */
  job: ReadinessBase | null;
};

/**
 * Would a Build Readiness refresh bring this job's readiness? (2026-12-04, for Open POs' "needs a
 * refresh" prompt.) Yes when the last pass did read its BOM ("ok", or "notReleased": a BOM with
 * nothing released yet) but the stored copy is missing, or older than the page needs
 * (READINESS_PARTS_VERSION): the pass ran before the deploy that added or changed it. No for a
 * job with no BOM ("empty") or whose read failed ("failed"): they have no copy by design, and the
 * page already says so on their cards. Pure.
 *
 * Nor for a row the latest finished pass didn't write (`computedAt` before its `lastPassStart`):
 * a job the pass no longer covers keeps its old row, and no refresh will change it (2026-12-04,
 * seen in dev). The caller passes no `lastPassStart` while a pass runs or after one was cut off,
 * so rows judge by their copy alone and the prompt stays until each job is refreshed.
 */
export function readinessOutdated(status: string, assemblyPartsJson: string | null, computedAt?: Date, lastPassStart?: Date | null): boolean {
  if (status !== "ok" && status !== "notReleased") return false;
  if (computedAt && lastPassStart && computedAt.getTime() < lastPassStart.getTime()) return false;
  const v = readinessPartsVersion(assemblyPartsJson);
  return v == null || v < READINESS_PARTS_VERSION;
}

/** The heading for PO lines whose part is not on the job's BOM at all (or is a charge). */
export const NO_ASSEMBLY = "";

// ── Loose parts (2026-12-03, by request) ─────────────────────────────────────────────────
// A part line that is in no real assembly: a section's own "Loose parts" (on the BOM, under no
// assembly), or a part not on the BOM at all (NO_ASSEMBLY), which the Parts List also reads as
// "Loose parts". Opening such a PO shows nothing an assembly is waiting on, so Advanced can
// exclude them, or list only them to check with the buyer for data errors.
// Charges (shipping, fees, tariffs) are not parts and count as neither.
/** Is this heading key a loose-parts one: not on the BOM, or a section's loose parts? */
export const isLooseKey = (key: string) => key === NO_ASSEMBLY || isLooseUnitKey(key);

const safe = (n: unknown) => {
  const v = typeof n === "number" ? n : Number(n);
  return Number.isFinite(v) && v > 0 ? v : 0;
};

/**
 * A job's stored assemblies, cut down to those with a part on its open PO lines (`itemIds`),
 * each carrying its totals over ALL its parts and the details of only those parts.
 */
export function assembliesForItems(units: readonly AssemblyParts[], itemIds: ReadonlySet<number>): OpenPoAssembly[] {
  const out: OpenPoAssembly[] = [];
  for (const u of units) {
    if (!u || !Array.isArray(u.parts)) continue;
    const r = readinessForItems(u.parts, itemIds);
    if (Object.keys(r.items).length === 0) continue;
    out.push({ key: String(u.key), label: String(u.label ?? ""), ...r });
  }
  return out;
}

/** A set of parts' totals over all of them, and the details of those in `itemIds`. */
export function readinessForItems(parts: readonly AssemblyPart[], itemIds: ReadonlySet<number>): ReadinessBase {
  const items: ReadinessBase["items"] = {};
  let shortNotOnPos = 0;
  for (const [id, qty, inHand] of parts)
    if (itemIds.has(id)) items[String(id)] = [safe(qty), safe(inHand)];
    else if (safe(qty) > safe(inHand)) shortNotOnPos++;
  const r = quantityReadiness(parts.map(([, qty, inHand]) => ({ qty, receivedQty: inHand })));
  return { requiredQty: r.requiredQty, coveredQty: r.coveredQty, items, shortNotOnPos };
}

// ── The assembly tree (2026-12-04, by request) ───────────────────────────────────────────
//
// Split by assembly lists a job's POs in the BOM's own hierarchy, as Job Details' Parts List
// does: section, assembly, sub-assembly, down to the POs. Each heading's readiness is over
// EVERYTHING under it, Job Details' assembly figure (statsForRoots: every part below once, the
// first edge), so "A" reads 50% → 100% when its "AA" was already ready and "AB" goes 0% → 100%.
// Needs a version 2 copy (parents and sections); an older one gives no tree.

/** One heading of the tree: a section, an assembly, or a section's loose parts, over everything under it. */
export type TreeNode = ReadinessBase & { key: string; label: string; parent: string | null; kind: "section" | "assembly" | "loose" };

/** A section's node key: apart from every unit key, which never starts with "§". */
export const sectionNodeKey = (sectionKey: string) => `§${sectionKey}`;

/**
 * A job's tree, cut down to the headings with a part on the page's PO lines (`itemIds`) below
 * them, parents before children, in the BOM's order. Empty when the copy has no tree (older
 * than version 2). Pure.
 */
export function assemblyTreeFor(parts: ReadinessParts, itemIds: ReadonlySet<number>): TreeNode[] {
  const { units, sections } = parts;
  if (!sections || units.some((u) => u.parent === undefined || u.section === undefined)) return [];
  const children = new Map<string, AssemblyParts[]>();
  const tops = new Map<string, AssemblyParts[]>();
  for (const u of units) {
    if (u.parent) children.set(u.parent, [...(children.get(u.parent) ?? []), u]);
    else tops.set(u.section!, [...(tops.get(u.section!) ?? []), u]);
  }
  // Everything under a unit once, its own parts first: the first edge, as statsForRoots keeps.
  const below = new Map<string, AssemblyPart[]>();
  const partsUnder = (u: AssemblyParts, seen = new Set<string>()): AssemblyPart[] => {
    const done = below.get(u.key);
    if (done) return done;
    if (seen.has(u.key)) return [];
    seen.add(u.key);
    const all = dedupeParts([u.parts, ...(children.get(u.key) ?? []).map((c) => partsUnder(c, seen))]);
    below.set(u.key, all);
    return all;
  };
  const out: TreeNode[] = [];
  const add = (key: string, label: string, parent: string | null, kind: TreeNode["kind"], all: AssemblyPart[]) => {
    if (all.some(([id]) => itemIds.has(id))) out.push({ key, label, parent, kind, ...readinessForItems(all, itemIds) });
  };
  for (const sec of sections) {
    const top = sectionNodeKey(sec.key);
    add(top, sec.label, null, "section", dedupeParts((tops.get(sec.key) ?? []).map((u) => partsUnder(u))));
    for (const u of units) if (u.section === sec.key) add(u.key, u.label, u.parent || top, isLooseUnitKey(u.key) ? "loose" : "assembly", partsUnder(u));
  }
  return out;
}

/** Parts lists joined, each part once: the first time it comes. */
function dedupeParts(lists: readonly (readonly AssemblyPart[])[]): AssemblyPart[] {
  const seen = new Set<number>();
  const out: AssemblyPart[] = [];
  for (const list of lists)
    for (const p of list)
      if (!seen.has(p[0])) {
        seen.add(p[0]);
        out.push(p);
      }
  return out;
}

/** A heading's path from the top of the tree down to it (its own key last); just the key when it isn't in the tree. */
export function treePath(key: string, nodes: ReadonlyMap<string, Pick<TreeNode, "parent">>): string[] {
  const path: string[] = [];
  for (let at: string | null = key, guard = 0; at != null && guard < 64; guard++) {
    path.unshift(at);
    at = nodes.get(at)?.parent ?? null;
  }
  return path;
}

// ── When a heading reaches 100% (2026-12-04, by request) ───────────────────────────────────
//
// From the expected dates of EVERY open PO of the job (by request, not the filters: "Expected in
// 7 days" would leave most headings unable to finish). Each part still short takes its open
// lines in the order they are expected until what's still to come covers what's missing; the
// date of the line that does is when that part is complete, and a heading is complete when its
// last part is. It can't finish on open POs when a short part is on no PO, or its open lines
// don't cover what's missing; its date isn't known when the line that would finish a part has
// no expected date.

export type ReadyBy = { kind: "ready" } | { kind: "date"; date: string } | { kind: "undated"; parts: number } | { kind: "short"; parts: number };

/** A part line of this job with some of it still to come (and receipt data to say so). */
const isDueLine = (l: OpenPoLine, jobId: string) =>
  l.jobId === jobId && l.itemId != null && l.quantity > 0 && !isChargeLine(l) && l.receivedQty != null && l.receivedQty < l.quantity;

/** One job's open part lines still to come, per ItemID: quantity left and expected date. */
export function dueByItem(rows: readonly OpenPoRow[], jobId: string): Map<number, { qty: number; expected: string | null }[]> {
  const by = new Map<number, { qty: number; expected: string | null }[]>();
  for (const r of rows)
    for (const l of r.items) {
      if (!isDueLine(l, jobId)) continue;
      by.set(l.itemId!, [...(by.get(l.itemId!) ?? []), { qty: l.quantity - l.receivedQty!, expected: l.expected }]);
    }
  return by;
}

/** When a heading (or the job) reaches 100% on its open POs (dueByItem): see above. Pure. */
export function readyBy(unit: ReadinessBase, due: ReadonlyMap<number, readonly { qty: number; expected: string | null }[]>): ReadyBy {
  if (unit.requiredQty <= 0 || unit.coveredQty >= unit.requiredQty) return { kind: "ready" };
  let short = unit.shortNotOnPos ?? 0;
  let undated = 0;
  let last = "";
  for (const [id, [qty, inHand]] of Object.entries(unit.items)) {
    let missing = qty - inHand;
    if (missing <= 0) continue;
    const lines = [...(due.get(Number(id)) ?? [])].sort((a, b) => (a.expected ?? "￿").localeCompare(b.expected ?? "￿"));
    let done: { expected: string | null } | null = null;
    for (const l of lines) {
      missing -= l.qty;
      if (missing <= 1e-9) {
        done = l;
        break;
      }
    }
    if (!done) short++;
    else if (!done.expected) undated++;
    else if (done.expected > last) last = done.expected;
  }
  if (short) return { kind: "short", parts: short };
  if (undated) return { kind: "undated", parts: undated };
  return last ? { kind: "date", date: last } : { kind: "ready" };
}

/** ItemID → the keys of the assemblies it is in, for one job. */
export function assemblyIndex(units: readonly OpenPoAssembly[]): Map<number, string[]> {
  const by = new Map<number, string[]>();
  for (const u of units)
    for (const id of Object.keys(u.items)) {
      const n = Number(id);
      by.set(n, [...(by.get(n) ?? []), u.key]);
    }
  return by;
}

/**
 * The assemblies one job's lines of a PO go under, in the order the lines first reach them.
 * Charge lines (shipping, fees, tariffs) are no assembly's; a part in none of the job's
 * assemblies goes under NO_ASSEMBLY. A PO with only charges goes under NO_ASSEMBLY.
 *
 * Only by the lines still to come (2026-12-04, by request): a PO whose line for an assembly has
 * all arrived, and whose part still due is on no BOM, goes under NO_ASSEMBLY alone, not under
 * an assembly it can no longer move. A PO with nothing still to come (all here, waiting on its
 * invoice; Here) goes by all its lines, as before.
 */
export function assemblyKeysOf(row: OpenPoRow, jobId: string, index: ReadonlyMap<number, readonly string[]>): string[] {
  const keysFor = (lines: readonly OpenPoLine[]) => {
    const keys: string[] = [];
    const add = (k: string) => {
      if (!keys.includes(k)) keys.push(k);
    };
    for (const l of lines) {
      if (l.jobId !== jobId || isChargeLine(l)) continue;
      const at = l.itemId != null ? index.get(l.itemId) : undefined;
      if (at?.length) at.forEach(add);
      else add(NO_ASSEMBLY);
    }
    return keys;
  };
  const due = keysFor(row.items.filter(isStillDue));
  if (due.length) return due;
  const keys = keysFor(row.items);
  return keys.length ? keys : [NO_ASSEMBLY];
}

/**
 * Where a PO's part lines sit, over every job it charges, for the Assembly filters: "in" a
 * real assembly, "loose" (a section's loose parts, or not on the BOM), "nodata" (its job has
 * no assemblies in Build Readiness yet: `indexByJob` has no entry for it). Can be several;
 * empty for a PO of charges alone.
 *
 * By the lines still to come, as assemblyKeysOf lists the PO (2026-12-04): otherwise a PO whose
 * assembly line has arrived and whose line still due is on no BOM passed Exclude loose parts as
 * "in" yet was listed under loose parts only. Nothing still to come: all its lines, as before.
 */
export function assemblyStatusOf(row: OpenPoRow, indexByJob: ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>): Set<"in" | "loose" | "nodata"> {
  const statusOf = (lines: readonly OpenPoLine[]) => {
    const out = new Set<"in" | "loose" | "nodata">();
    for (const l of lines) {
      if (isChargeLine(l)) continue;
      const index = indexByJob.get(l.jobId);
      if (!index) {
        out.add("nodata");
        continue;
      }
      const keys = l.itemId != null ? index.get(l.itemId) : undefined;
      if (!keys?.length) out.add("loose");
      else for (const k of keys) out.add(isLooseUnitKey(k) ? "loose" : "in");
    }
    return out;
  };
  const due = statusOf(row.items.filter(isStillDue));
  return due.size ? due : statusOf(row.items);
}

/** A line with some of it still to come (and receipt data to say so): what a PO is listed and filtered by. */
const isStillDue = (l: OpenPoLine) => l.quantity > 0 && l.receivedQty != null && l.receivedQty < l.quantity;

/** Advanced's "Exclude loose parts": a PO whose part lines are all loose, with no job left unknown. */
export const onlyLooseParts = (s: ReadonlySet<string> | undefined) => !!s && s.has("loose") && !s.has("in") && !s.has("nodata");

/**
 * Still to arrive on one job's lines of these POs, per ItemID: quantity less received, on part
 * lines with receipt data (credits, charges and lines with no receipt data add nothing).
 * `counts`: only the lines it accepts (open-pos-filters.ts readinessLines: the ones due in the
 * window picked); every line when absent.
 */
export function incomingByItem(rows: readonly OpenPoRow[], jobId: string, counts?: (l: OpenPoLine) => boolean): Map<number, number> {
  const by = new Map<number, number>();
  for (const r of rows)
    for (const l of r.items) {
      if (l.jobId !== jobId || l.itemId == null || l.quantity <= 0 || isChargeLine(l) || l.receivedQty == null) continue;
      if (counts && !counts(l)) continue;
      const left = l.quantity - l.receivedQty;
      if (left > 0) by.set(l.itemId, (by.get(l.itemId) ?? 0) + left);
    }
  return by;
}

export type AssemblyReadiness = {
  /** Percent, 0–100; null when the assembly needs nothing (nothing to measure). */
  now: number | null;
  after: number | null;
  requiredQty: number;
  coveredQty: number;
  coveredAfter: number;
};

const pctOf = (covered: number, required: number) => (required > 0 ? Math.min(100, Math.max(0, Math.round((covered / required) * 100))) : null);

/** An assembly's (or the whole job's) readiness now, and once `incoming` (incomingByItem) has arrived. */
export function assemblyReadiness(unit: ReadinessBase, incoming: ReadonlyMap<number, number>): AssemblyReadiness {
  let gain = 0;
  for (const [id, [qty, inHand]] of Object.entries(unit.items)) {
    const add = incoming.get(Number(id)) ?? 0;
    if (add > 0) gain += Math.min(qty, inHand + add) - Math.min(qty, inHand);
  }
  const coveredAfter = Math.min(unit.requiredQty, unit.coveredQty + gain);
  return { now: pctOf(unit.coveredQty, unit.requiredQty), after: pctOf(coveredAfter, unit.requiredQty), requiredQty: unit.requiredQty, coveredQty: unit.coveredQty, coveredAfter };
}

// ── Readiness over time (2026-12-04, by request: the card panel's step chart) ───────────────
//
// The job's (or a heading's) readiness from today on, rising on each day a delivery is expected
// on its open POs (dueByItem: all of them, as "100% by"), each part capped at what it needs.
// Lines already past their expected date have no day to land on: they count at today, as a
// separate step marked `overdue` ("if they came today"). Lines with no expected date aren't
// placed; how many there are is returned to say so.

export type ReadinessStep = { date: string; pct: number; overdue: boolean };

export function readinessSteps(
  unit: ReadinessBase,
  due: ReadonlyMap<number, readonly { qty: number; expected: string | null }[]>,
  today: string,
): { steps: ReadinessStep[]; withUndated: number } {
  const pct = (covered: number) => pctOf(Math.min(unit.requiredQty, covered), unit.requiredQty) ?? 0;
  const steps: ReadinessStep[] = [{ date: today, pct: pct(unit.coveredQty), overdue: false }];
  const events: { id: string; qty: number; date: string; overdue: boolean }[] = [];
  const undated: { id: string; qty: number }[] = [];
  for (const id of Object.keys(unit.items))
    for (const l of due.get(Number(id)) ?? []) {
      if (!l.expected) undated.push({ id, qty: l.qty });
      else events.push({ id, qty: l.qty, date: l.expected < today ? today : l.expected, overdue: l.expected < today });
    }
  // Overdue first (at today), then by day.
  events.sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.date.localeCompare(b.date));
  const arrived = new Map<string, number>();
  let covered = unit.coveredQty;
  const land = (id: string, q: number) => {
    const [qty, inHand] = unit.items[id];
    const before = arrived.get(id) ?? 0;
    covered += Math.min(qty, inHand + before + q) - Math.min(qty, inHand + before);
    arrived.set(id, before + q);
  };
  for (let i = 0; i < events.length; ) {
    const { date, overdue } = events[i];
    for (; i < events.length && events[i].date === date && events[i].overdue === overdue; i++) land(events[i].id, events[i].qty);
    const p = pct(covered);
    if (p !== steps[steps.length - 1].pct) steps.push({ date, pct: p, overdue });
  }
  // Where it would end with the undated lines too: the chart says whether they'd finish it.
  for (const u of undated) land(u.id, u.qty);
  return { steps, withUndated: pct(covered) };
}

// ── Ordering project cards by readiness (2026-12-03, by request) ──────────────────────────
//
// In place of Biggest amount first on project cards: "least", the lowest readiness now, ties to
// the bigger gain (the light part of the card's bar). Jobs with no readiness go last.
//
// "soonest" (2026-12-04, by request, in place of Biggest readiness gain): Soonest to 100%. The
// jobs that reach 100% once their open POs arrive come first, the soonest "100% by" date first
// (readyBy, the date on the card; ties to the readier job). Then the jobs whose open POs cover
// everything but a line has no date, then those the open POs can't finish, each by how far the
// card's POs take them. Jobs already at 100% have nothing coming, so they follow; no data last.

export type CardReadiness = { now: number | null; after: number | null; by?: ReadyBy | null };

const SOONEST_TIER: Record<ReadyBy["kind"], number> = { date: 0, undated: 1, short: 2, ready: 3 };

/** Compare two project cards by readiness: negative when `a` comes first, 0 for a tie. */
export function readinessOrder(by: "soonest" | "least", a: CardReadiness, b: CardReadiness): number {
  if ((a.now == null) !== (b.now == null)) return a.now == null ? 1 : -1;
  if (a.now == null || b.now == null) return 0;
  const gain = (r: CardReadiness) => (r.after ?? r.now ?? 0) - (r.now ?? 0);
  if (by === "least") return a.now - b.now || gain(b) - gain(a);
  const ta = a.by ? SOONEST_TIER[a.by.kind] : SOONEST_TIER.short;
  const tb = b.by ? SOONEST_TIER[b.by.kind] : SOONEST_TIER.short;
  if (ta !== tb) return ta - tb;
  if (a.by?.kind === "date" && b.by?.kind === "date") return a.by.date.localeCompare(b.by.date) || b.now - a.now;
  return (b.after ?? b.now) - (a.after ?? a.now) || b.now - a.now;
}

// ── One PO's effect on its job and assemblies: Open POs' PO panel (2026-12-03, by request) ─
//
// The panel answers "what does this PO do for the build": for each job it charges, the job's
// readiness now and once this PO's lines arrive, and the same for each assembly its parts are
// for, with the lines that feed each one. The same figures as the card's bar and the assembly
// headings, from this one PO. Lines in no assembly are listed apart, and charges apart again.

export type PoAssemblyImpact = { key: string; label: string; loose: boolean; readiness: AssemblyReadiness; lineIds: string[] };
export type PoJobImpact = {
  jobId: string;
  /** The whole job; null when Build Readiness has no job figure for it. */
  job: AssemblyReadiness | null;
  /** The assemblies this PO's lines are for, the biggest gain first. */
  assemblies: PoAssemblyImpact[];
  /** Part lines whose part is on no assembly of the job's BOM at all. */
  notOnBom: string[];
  /** Shipping, fee and tariff lines: not parts, no effect on readiness. */
  charges: string[];
};

/** What one PO does for one job it charges; null when the job has no assemblies in Build Readiness. */
export function poImpact(row: OpenPoRow, jobId: string, ja: JobAssemblies | undefined): PoJobImpact | null {
  if (!ja) return null;
  const incoming = incomingByItem([row], jobId);
  const index = assemblyIndex(ja.units);
  const units = new Map(ja.units.map((u) => [u.key, u]));
  const byUnit = new Map<string, string[]>();
  const notOnBom: string[] = [];
  const charges: string[] = [];
  for (const l of row.items) {
    if (l.jobId !== jobId) continue;
    if (isChargeLine(l)) {
      charges.push(l.lineId);
      continue;
    }
    const keys = l.itemId != null ? index.get(l.itemId) : undefined;
    if (!keys?.length) notOnBom.push(l.lineId);
    else for (const k of keys) byUnit.set(k, [...(byUnit.get(k) ?? []), l.lineId]);
  }
  const gain = (r: AssemblyReadiness) => (r.after ?? 0) - (r.now ?? 0);
  const assemblies = [...byUnit]
    .map(([key, lineIds]) => {
      const u = units.get(key)!;
      return { key, label: u.label, loose: isLooseUnitKey(key), readiness: assemblyReadiness(u, incoming), lineIds };
    })
    .sort((a, b) => gain(b.readiness) - gain(a.readiness) || a.label.localeCompare(b.label));
  return { jobId, job: ja.job ? assemblyReadiness(ja.job, incoming) : null, assemblies, notOnBom, charges };
}

// ── How much the build depends on one supplier: supplier cards (2026-12-03, by request) ───
//
// Readiness is a job's, and a supplier's POs feed several jobs, so a supplier card can't show
// readiness. It shows dependence instead: over the jobs its POs (the ones on the card, so the
// filters apply) charge, of everything those jobs still miss (needed less in hand, by quantity,
// Build Readiness's parts), the share this supplier's lines would bring once they arrive. A
// supplier at 60% is the one those jobs are waiting on. Each job's own figure is its readiness
// now and once this supplier's lines arrive, as on the project cards. Jobs with no readiness
// in Build Readiness (HeadStart) are listed apart and left out of the share.

export type SupplierDependence = {
  /** Percent of the missing quantity this supplier's lines bring; null when nothing is missing or no job has data. */
  pct: number | null;
  missingQty: number;
  bringsQty: number;
  /** Each job with readiness data: now and once this supplier's lines arrive. */
  jobs: (AssemblyReadiness & { jobId: string })[];
  /** Jobs the POs charge that have no readiness in Build Readiness. */
  noData: string[];
};

export function supplierDependence(
  rows: readonly OpenPoRow[],
  byJob: ReadonlyMap<string, JobAssemblies>,
  counts?: (l: OpenPoLine) => boolean,
): SupplierDependence {
  const jobIds = [...new Set(rows.flatMap((r) => r.jobIds))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const jobs: SupplierDependence["jobs"] = [];
  const noData: string[] = [];
  let missingQty = 0;
  let bringsQty = 0;
  for (const jobId of jobIds) {
    const job = byJob.get(jobId)?.job;
    if (!job) {
      noData.push(jobId);
      continue;
    }
    const r = assemblyReadiness(job, incomingByItem(rows, jobId, counts));
    jobs.push({ jobId, ...r });
    missingQty += Math.max(0, r.requiredQty - r.coveredQty);
    bringsQty += Math.max(0, r.coveredAfter - r.coveredQty);
  }
  const pct = missingQty > 0 ? Math.min(100, Math.round((bringsQty / missingQty) * 100)) : null;
  return { pct, missingQty, bringsQty, jobs, noData };
}
