import { quantityReadiness } from "@/lib/job-bom-rules";
import type { AssemblyPart, AssemblyParts } from "@/lib/build-readiness-assembly-parts";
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
// Readiness is Build Readiness's quantity formula (quantityReadiness): over the assembly's own
// parts, each part's quantity in hand capped at what the BOM needs, over what it needs.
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
};

/** One assembly as Open POs gets it. */
export type OpenPoAssembly = ReadinessBase & { key: string; label: string };

export type JobAssemblies = {
  /** When Build Readiness last walked this job's BOM, ISO. */
  computedAt: string;
  units: OpenPoAssembly[];
  /**
   * The whole job (2026-12-03), for the project card's readiness bar: the same parts and
   * formula as Build Readiness's job figure. Null when the pass stored no job parts, or the
   * BOM needs nothing yet (nothing released).
   */
  job: ReadinessBase | null;
};

/** The heading for PO lines whose part is not on the job's BOM at all (or is a charge). */
export const NO_ASSEMBLY = "";

// ── Loose parts (2026-12-03, by request) ─────────────────────────────────────────────────
// A part line that is in no real assembly: a section's own "Loose parts" (on the BOM, under no
// assembly), or a part not on the BOM at all (NO_ASSEMBLY), which the Parts List also reads as
// "Loose parts". Opening such a PO shows nothing an assembly is waiting on, so Basic can
// exclude them and Advanced can list only them, to check with the buyer for data errors.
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
  for (const [id, qty, inHand] of parts) if (itemIds.has(id)) items[String(id)] = [safe(qty), safe(inHand)];
  const r = quantityReadiness(parts.map(([, qty, inHand]) => ({ qty, receivedQty: inHand })));
  return { requiredQty: r.requiredQty, coveredQty: r.coveredQty, items };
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
 */
export function assemblyKeysOf(row: OpenPoRow, jobId: string, index: ReadonlyMap<number, readonly string[]>): string[] {
  const keys: string[] = [];
  const add = (k: string) => {
    if (!keys.includes(k)) keys.push(k);
  };
  for (const l of row.items) {
    if (l.jobId !== jobId || isChargeLine(l)) continue;
    const at = l.itemId != null ? index.get(l.itemId) : undefined;
    if (at?.length) at.forEach(add);
    else add(NO_ASSEMBLY);
  }
  return keys.length ? keys : [NO_ASSEMBLY];
}

/**
 * Where a PO's part lines sit, over every job it charges, for the Assembly filters: "in" a
 * real assembly, "loose" (a section's loose parts, or not on the BOM), "nodata" (its job has
 * no assemblies in Build Readiness yet: `indexByJob` has no entry for it). Can be several;
 * empty for a PO of charges alone.
 */
export function assemblyStatusOf(row: OpenPoRow, indexByJob: ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>): Set<"in" | "loose" | "nodata"> {
  const out = new Set<"in" | "loose" | "nodata">();
  for (const l of row.items) {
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
}

/** Basic's "Exclude loose parts": a PO whose part lines are all loose, with no job left unknown. */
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

// ── Ordering project cards by readiness (2026-12-03, by request) ──────────────────────────
//
// In place of Biggest amount first on project cards: "gain", the biggest readiness gain (the
// light part of the card's bar: after − now, in points of the job, so a small job going
// 40% → 90% ranks above a big one going 60% → 65%), ties to the less ready job; and "least",
// the lowest readiness now, ties to the bigger gain. Jobs with no readiness go last either way.

export type CardReadiness = { now: number | null; after: number | null };

/** Compare two project cards by readiness: negative when `a` comes first, 0 for a tie. */
export function readinessOrder(by: "gain" | "least", a: CardReadiness, b: CardReadiness): number {
  if ((a.now == null) !== (b.now == null)) return a.now == null ? 1 : -1;
  if (a.now == null || b.now == null) return 0;
  const gain = (r: CardReadiness) => (r.after ?? r.now ?? 0) - (r.now ?? 0);
  return by === "gain" ? gain(b) - gain(a) || a.now - b.now : a.now - b.now || gain(b) - gain(a);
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
