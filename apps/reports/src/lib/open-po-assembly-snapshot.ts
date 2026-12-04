import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { parseReadinessParts } from "@/lib/build-readiness-assembly-parts";
import { assembliesForItems, readinessForItems, type JobAssemblies } from "@/lib/open-pos-assemblies";

// Open POs' Split by assembly and readiness bar: each job's assemblies and its own parts, from
// the Build Readiness snapshot (the pass writes assemblyPartsJson; see
// build-readiness-assembly-parts.ts), cut down to the assemblies with a part on the page's
// open PO lines. Raw SQL like every Build Readiness table (schema.prisma). A job with no
// snapshot, or one written before the column existed, is simply absent from `byJob`: the page
// says so on that job's card.

export type OpenPoAssemblies = { ok: true; byJob: Record<string, JobAssemblies> } | { ok: false; error: string };

export async function getOpenPoAssemblies(itemsByJob: Readonly<Record<string, readonly number[]>>): Promise<OpenPoAssemblies> {
  const jobs = Object.keys(itemsByJob);
  if (!jobs.length) return { ok: true, byJob: {} };
  try {
    const rows = await prisma.$queryRaw<{ jobId: string; assemblyPartsJson: string | null; computedAt: Date }[]>`
      SELECT jobId, assemblyPartsJson, computedAt
      FROM BuildReadinessJobSnapshot
      WHERE jobId IN (${Prisma.join(jobs)}) AND assemblyPartsJson IS NOT NULL`;
    const byJob: Record<string, JobAssemblies> = {};
    for (const r of rows) {
      const parts = parseReadinessParts(r.assemblyPartsJson);
      if (!parts) {
        console.error(`[open-pos] assemblyPartsJson for job ${r.jobId} is not readable; skipped`);
        continue;
      }
      const items = new Set(itemsByJob[r.jobId] ?? []);
      const job = readinessForItems(parts.job, items);
      byJob[r.jobId] = { computedAt: r.computedAt.toISOString(), units: assembliesForItems(parts.units, items), job: job.requiredQty > 0 ? job : null };
    }
    return { ok: true, byJob };
  } catch (error) {
    console.error("[open-pos] assembly readiness read failed:", error);
    return { ok: false, error: "Couldn't read assemblies from Build Readiness." };
  }
}
