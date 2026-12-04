import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { parseReadinessParts } from "@/lib/build-readiness-assembly-parts";
import { assembliesForItems, assemblyTreeFor, readinessForItems, readinessOutdated, type JobAssemblies } from "@/lib/open-pos-assemblies";

// Open POs' Split by assembly and readiness bar: each job's assemblies and its own parts, from
// the Build Readiness snapshot (the pass writes assemblyPartsJson; see
// build-readiness-assembly-parts.ts), cut down to the assemblies with a part on the page's
// open PO lines. Raw SQL like every Build Readiness table (schema.prisma). A job with no
// snapshot, or one written before the column existed, is simply absent from `byJob`: the page
// says so on that job's card.
//
// `outdated` (2026-12-04): the jobs whose BOM the last pass did read, but whose stored copy is
// missing or in an older format (readinessOutdated), so a refresh would bring their readiness.
// Open POs shows a "needs a refresh" prompt while there are any. Only rows the latest pass wrote
// count (BuildReadinessRefreshMeta.startedAt, once that pass finished): an older row is a job the
// pass no longer covers.

export type OpenPoAssemblies = { ok: true; byJob: Record<string, JobAssemblies>; outdated: string[] } | { ok: false; error: string };

export async function getOpenPoAssemblies(itemsByJob: Readonly<Record<string, readonly number[]>>): Promise<OpenPoAssemblies> {
  const jobs = Object.keys(itemsByJob);
  if (!jobs.length) return { ok: true, byJob: {}, outdated: [] };
  try {
    const rows = await prisma.$queryRaw<{ jobId: string; status: string; assemblyPartsJson: string | null; computedAt: Date }[]>`
      SELECT jobId, status, assemblyPartsJson, computedAt
      FROM BuildReadinessJobSnapshot
      WHERE jobId IN (${Prisma.join(jobs)})`;
    const meta = await prisma.$queryRaw<{ startedAt: Date | null; completedAt: Date | null }[]>`SELECT startedAt, completedAt FROM BuildReadinessRefreshMeta WHERE id = 1`;
    // Only a pass that finished: one cut off part-way (a restart) never reached some jobs, and
    // those still need a refresh.
    const m = meta[0];
    const lastPassStart = m?.startedAt && m.completedAt && m.completedAt.getTime() >= m.startedAt.getTime() ? m.startedAt : null;
    const byJob: Record<string, JobAssemblies> = {};
    const outdated: string[] = [];
    for (const r of rows) {
      if (readinessOutdated(r.status, r.assemblyPartsJson, r.computedAt, lastPassStart)) outdated.push(r.jobId);
      if (r.assemblyPartsJson == null) continue;
      const parts = parseReadinessParts(r.assemblyPartsJson);
      if (!parts) {
        console.error(`[open-pos] assemblyPartsJson for job ${r.jobId} is not readable; skipped`);
        continue;
      }
      const items = new Set(itemsByJob[r.jobId] ?? []);
      const job = readinessForItems(parts.job, items);
      byJob[r.jobId] = { computedAt: r.computedAt.toISOString(), units: assembliesForItems(parts.units, items), tree: assemblyTreeFor(parts, items), job: job.requiredQty > 0 ? job : null };
    }
    return { ok: true, byJob, outdated: outdated.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) };
  } catch (error) {
    console.error("[open-pos] assembly readiness read failed:", error);
    return { ok: false, error: "Couldn't read assemblies from Build Readiness." };
  }
}
