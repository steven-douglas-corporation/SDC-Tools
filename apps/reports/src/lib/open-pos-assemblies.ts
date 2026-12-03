import { quantityReadiness } from "@/lib/job-bom-rules";
import type { AssemblyParts } from "@/lib/build-readiness-assembly-parts";
import { isChargeLine, type OpenPoRow } from "@/lib/open-pos-rules";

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

/** One assembly as Open POs gets it: the totals over all its parts, and the parts on open POs. */
export type OpenPoAssembly = {
  key: string;
  label: string;
  /** Over every part of the assembly (quantityReadiness). */
  requiredQty: number;
  coveredQty: number;
  /** Only the parts on the page's open PO lines, by ItemID: [quantity needed, in hand]. */
  items: Record<string, [qty: number, inHand: number]>;
};

export type JobAssemblies = {
  /** When Build Readiness last walked this job's BOM, ISO. */
  computedAt: string;
  units: OpenPoAssembly[];
};

/** The heading for PO lines whose part is in no assembly of the job's BOM (or is a charge). */
export const NO_ASSEMBLY = "";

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
    const items: OpenPoAssembly["items"] = {};
    let any = false;
    for (const [id, qty, inHand] of u.parts) {
      if (!itemIds.has(id)) continue;
      items[String(id)] = [safe(qty), safe(inHand)];
      any = true;
    }
    if (!any) continue;
    const r = quantityReadiness(u.parts.map(([, qty, inHand]) => ({ qty, receivedQty: inHand })));
    out.push({ key: String(u.key), label: String(u.label ?? ""), requiredQty: r.requiredQty, coveredQty: r.coveredQty, items });
  }
  return out;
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
 * Where a PO's lines' parts sit, over every job it charges, for the Assembly filters
 * (2026-12-03): "in" an assembly, "none" (in no assembly, or a charge), "nodata" (a job with
 * no assemblies in Build Readiness yet: `indexByJob` has no entry for it). Can be several.
 */
export function assemblyStatusOf(row: OpenPoRow, indexByJob: ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>): Set<"in" | "none" | "nodata"> {
  const out = new Set<"in" | "none" | "nodata">();
  for (const jobId of row.jobIds) {
    const index = indexByJob.get(jobId);
    if (!index) {
      out.add("nodata");
      continue;
    }
    for (const k of assemblyKeysOf(row, jobId, index)) out.add(k === NO_ASSEMBLY ? "none" : "in");
  }
  return out;
}

/** Basic's "Hide POs not in an assembly": a PO with nothing in an assembly, and no job left unknown. */
export const onlyOutsideAssemblies = (s: ReadonlySet<string> | undefined) => !!s && s.has("none") && !s.has("in") && !s.has("nodata");

/**
 * Still to arrive on one job's lines of these POs, per ItemID: quantity less received, on part
 * lines with receipt data (credits, charges and lines with no receipt data add nothing).
 */
export function incomingByItem(rows: readonly OpenPoRow[], jobId: string): Map<number, number> {
  const by = new Map<number, number>();
  for (const r of rows)
    for (const l of r.items) {
      if (l.jobId !== jobId || l.itemId == null || l.quantity <= 0 || isChargeLine(l) || l.receivedQty == null) continue;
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

/** An assembly's readiness now, and once `incoming` (incomingByItem) has arrived. */
export function assemblyReadiness(unit: OpenPoAssembly, incoming: ReadonlyMap<number, number>): AssemblyReadiness {
  let gain = 0;
  for (const [id, [qty, inHand]] of Object.entries(unit.items)) {
    const add = incoming.get(Number(id)) ?? 0;
    if (add > 0) gain += Math.min(qty, inHand + add) - Math.min(qty, inHand);
  }
  const coveredAfter = Math.min(unit.requiredQty, unit.coveredQty + gain);
  return { now: pctOf(unit.coveredQty, unit.requiredQty), after: pctOf(coveredAfter, unit.requiredQty), requiredQty: unit.requiredQty, coveredQty: unit.coveredQty, coveredAfter };
}
