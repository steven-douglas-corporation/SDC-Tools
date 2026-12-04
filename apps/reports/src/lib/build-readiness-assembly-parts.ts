// ── Each assembly's own parts, for Open POs' "Split by assembly" (2026-12-03) ─────────────
//
// Open POs lists a job's POs under the assembly each line's part belongs to, and heads each
// assembly with its readiness now and once the POs shown arrive. Readiness needs every part of
// the assembly (not only those on open POs), so the BOM walk Build Readiness already does for
// every job, a pass of 15+ minutes, keeps this alongside its snapshot (its own column,
// assemblyPartsJson, so the Build Readiness page's payload does not grow).
//
// The units are walkJobBomUnits' (build-readiness-tree.ts): every nested assembly, plus each
// section's "Loose parts". A unit's parts are its OWN: its buy line when it has one and its
// direct parts; a sub-assembly's parts are that sub-assembly's, under its own heading. So the
// POs listed under a heading are exactly the ones that can move its readiness.
//
// One entry per part (Total ETO's ItemID, the same id as a PO line's itemId), the first edge
// when a part sits under the unit twice, as statsForRoots dedupes. `inHand` is the BOM's own
// receivedQty: PO receipts plus stock pulled, for the part across the whole job (job-bom.ts
// BOM_SQL sums receipts per item, not per edge), the figure every readiness % in the app uses.

import type { JobBom } from "@/lib/job-bom";
import { walkJobBomUnits } from "@/lib/build-readiness-tree";

/** One part: [Total ETO ItemID, quantity the BOM needs under this unit, quantity in hand]. */
export type AssemblyPart = [itemId: number, qty: number, inHand: number];

export type AssemblyParts = {
  /** walkJobBomUnits' key: the same key Build Readiness's AssemblyDetail carries. */
  key: string;
  /** "PN — description", or "Loose parts · <section>". */
  label: string;
  parts: AssemblyPart[];
};

const num = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};

// ── And the job's own parts, for the project cards' readiness bar (2026-12-03) ────────────
//
// The card's bar is job readiness now, and once the POs on the card arrive. "Now" must be
// Build Readiness's own job figure, overallReadinessPct = quantityReadiness(flattenBomParts(bom)):
// every BOM part once (deduped by part id, first edge), not the units added up. So the pass
// stores that same list beside the units, and the page runs the same formula over it.

/** What assemblyPartsJson holds: each unit's own parts, and the job's parts once each. */
export type ReadinessParts = { units: AssemblyParts[]; job: AssemblyPart[] };

/** The job's parts as flattenBomParts lists them (the list behind overallReadinessPct). Pure. */
export function jobPartsOf(flat: readonly { id: number; qty: number; receivedQty: number }[]): AssemblyPart[] {
  return flat.filter((p) => Number.isSafeInteger(p.id) && p.id > 0).map((p) => [p.id, num(p.qty), num(p.receivedQty)]);
}

/**
 * assemblyPartsJson parsed: the current shape, or a bare array of units (written before the
 * job's parts were added: no job readiness until the next pass). Null when it isn't either.
 */
export function parseReadinessParts(json: string | null): ReadinessParts | null {
  if (!json) return null;
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (Array.isArray(v)) return { units: cleanUnits(v), job: [] };
  if (v && typeof v === "object" && Array.isArray((v as ReadinessParts).units)) {
    const r = v as { units: unknown[]; job?: unknown };
    return { units: cleanUnits(r.units), job: Array.isArray(r.job) ? cleanParts(r.job) : [] };
  }
  return null;
}

// Entry by entry, so one malformed row costs only itself, never the job's (or the page's) readiness.
const isPart = (p: unknown): p is AssemblyPart =>
  Array.isArray(p) && p.length >= 3 && Number.isSafeInteger(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]);
const cleanParts = (parts: unknown[]): AssemblyPart[] => parts.filter(isPart).map((p) => [p[0], p[1], p[2]]);
const cleanUnits = (units: unknown[]): AssemblyParts[] =>
  units.flatMap((u) => {
    if (!u || typeof u !== "object") return [];
    const { key, label, parts } = u as Record<string, unknown>;
    if (typeof key !== "string" || !Array.isArray(parts)) return [];
    return [{ key, label: typeof label === "string" ? label : key, parts: cleanParts(parts) }];
  });

/** Every unit of a job's BOM with at least one part, in the walk's order. Pure. */
export function assemblyPartsOf(bom: JobBom): AssemblyParts[] {
  const out: AssemblyParts[] = [];
  for (const section of bom.roots) {
    for (const unit of walkJobBomUnits({ ...bom, roots: [section] })) {
      const seen = new Set<number>();
      const parts: AssemblyPart[] = [];
      for (const p of unit.ownParts) {
        if (!Number.isSafeInteger(p.id) || seen.has(p.id)) continue;
        seen.add(p.id);
        parts.push([p.id, num(p.qty), num(p.receivedQty)]);
      }
      if (parts.length === 0) continue;
      const loose = unit.node.label === "Loose parts" && !unit.node.isAssembly;
      out.push({ key: unit.key, label: loose && section.label ? `Loose parts · ${section.label}` : unit.node.label || unit.node.pn, parts });
    }
  }
  return out;
}
