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
  /**
   * Version 2 on (2026-12-04): the key of the assembly this one sits in, null for a section's
   * top level; and the key of its section (BomSection). Absent on older copies.
   */
  parent?: string | null;
  section?: string;
};

/** A BOM section (one per SpecID), the top of Open POs' assembly tree (version 2 on). */
export type BomSection = { key: string; label: string };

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

/**
 * What assemblyPartsJson holds: each unit's own parts, and the job's parts once each. `v`: the
 * format it was written in (READINESS_PARTS_VERSION); absent on what was written before the
 * number existed, which is version 1.
 */
export type ReadinessParts = { v?: number; units: AssemblyParts[]; job: AssemblyPart[]; sections?: BomSection[] };

// ── The stored format's version, for Open POs' "needs a refresh" prompt (2026-12-04) ───────
//
// The pass writes this column, and only the pass: a deploy that adds it, or changes what it
// holds, leaves every job's copy empty or out of date until Build Readiness next refreshes, and
// Open POs then shows no readiness at all (found live 2026-12-04, the day #352 deployed). So the
// pass stamps the version it wrote, and Open POs asks for a refresh while any job's copy is
// older than this. Raise it whenever the page starts needing something older copies lack.
//   1  { units, job } (2026-12-03)
//   2  units carry parent and section, part-less assemblies with parts below them are kept, and
//      the sections are listed: Open POs' assembly tree (2026-12-04)
export const READINESS_PARTS_VERSION = 2;

/**
 * The format version of a stored assemblyPartsJson: 0 for a bare array of units (the first
 * shape, with no job parts), 1 for `{ units, job }` with no `v`, else its `v`. Null when it is
 * empty or not readable. Pure.
 */
export function readinessPartsVersion(json: string | null): number | null {
  if (!json) return null;
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (Array.isArray(v)) return 0;
  if (!v || typeof v !== "object" || !Array.isArray((v as ReadinessParts).units)) return null;
  const n = (v as ReadinessParts).v;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : 1;
}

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
    const r = v as { v?: unknown; units: unknown[]; job?: unknown; sections?: unknown };
    const out: ReadinessParts = { units: cleanUnits(r.units), job: Array.isArray(r.job) ? cleanParts(r.job) : [] };
    if (typeof r.v === "number") out.v = r.v;
    if (Array.isArray(r.sections)) out.sections = cleanSections(r.sections);
    return out;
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
    const { key, label, parts, parent, section } = u as Record<string, unknown>;
    if (typeof key !== "string" || !Array.isArray(parts)) return [];
    const unit: AssemblyParts = { key, label: typeof label === "string" ? label : key, parts: cleanParts(parts) };
    if (parent === null || typeof parent === "string") unit.parent = parent;
    if (typeof section === "string") unit.section = section;
    return [unit];
  });
const cleanSections = (sections: unknown[]): BomSection[] =>
  sections.flatMap((x) => {
    const { key, label } = (x ?? {}) as Record<string, unknown>;
    return typeof key === "string" ? [{ key, label: typeof label === "string" && label ? label : key }] : [];
  });

/**
 * Every unit of a job's BOM that has a part, its own or below it, in the walk's order, each with
 * the assembly it sits in and its section. Pure.
 *
 * Version 2 (2026-12-04): an assembly with no parts of its own but sub-assemblies that have some
 * (a top-level assembly that is only its sub-assemblies, often) is kept, with no parts, so Open
 * POs' tree has every level between a section and the parts. Its parent is the walk's: a child's
 * key is its parent's key, "/", its own (walkJobBomUnits), so the parent is the longest earlier
 * key that prefixes it so.
 */
export function assemblyPartsOf(bom: JobBom): AssemblyParts[] {
  const out: AssemblyParts[] = [];
  for (const section of bom.roots) {
    const units = walkJobBomUnits({ ...bom, roots: [section] });
    const keys = new Set(units.map((u) => u.key));
    const parentOf = (key: string): string | null => {
      for (let i = key.lastIndexOf("/"); i > 0; i = key.lastIndexOf("/", i - 1)) if (keys.has(key.slice(0, i))) return key.slice(0, i);
      return null;
    };
    const mine: AssemblyParts[] = units.map((unit) => {
      const seen = new Set<number>();
      const parts: AssemblyPart[] = [];
      for (const p of unit.ownParts) {
        if (!Number.isSafeInteger(p.id) || seen.has(p.id)) continue;
        seen.add(p.id);
        parts.push([p.id, num(p.qty), num(p.receivedQty)]);
      }
      const loose = unit.node.label === "Loose parts" && !unit.node.isAssembly;
      return {
        key: unit.key,
        label: loose && section.label ? `Loose parts · ${section.label}` : unit.node.label || unit.node.pn,
        parts,
        parent: parentOf(unit.key),
        section: section.key,
      };
    });
    // Kept: a unit with parts, and every assembly above one.
    const keep = new Set<string>();
    const byKey = new Map(mine.map((u) => [u.key, u]));
    for (const u of mine)
      for (let at: AssemblyParts | undefined = u.parts.length ? u : undefined; at && !keep.has(at.key); at = at.parent ? byKey.get(at.parent) : undefined) keep.add(at.key);
    out.push(...mine.filter((u) => keep.has(u.key)));
  }
  return out;
}

/**
 * The BOM's sections, the tree's top level (version 2 on): "Spec 10 · Mechanical", the spec and
 * its title as job-bom.ts names the section node. Pure.
 */
export function bomSectionsOf(bom: JobBom): BomSection[] {
  return bom.roots.map((s) => {
    const name = s.label || s.pn || s.key;
    return { key: s.key, label: s.desc && s.desc !== name ? `${name} · ${s.desc}` : name };
  });
}
