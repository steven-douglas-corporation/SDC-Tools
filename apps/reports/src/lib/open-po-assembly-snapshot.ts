import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { AssemblyParts } from "@/lib/build-readiness-assembly-parts";
import { assembliesForItems, type JobAssemblies } from "@/lib/open-pos-assemblies";

// Open POs' Split by assembly: each job's assemblies, from the Build Readiness snapshot (the
// pass writes assemblyPartsJson; see build-readiness-assembly-parts.ts), cut down to the
// assemblies with a part on the page's open PO lines. Raw SQL like every Build Readiness table
// (schema.prisma). A job with no snapshot, or one written before the column existed, is
// simply absent from `byJob`: the page says so on that job's card.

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
      let units: AssemblyParts[];
      try {
        units = JSON.parse(r.assemblyPartsJson ?? "[]");
      } catch {
        console.error(`[open-pos] assemblyPartsJson for job ${r.jobId} is not JSON; skipped`);
        continue;
      }
      if (!Array.isArray(units)) continue;
      byJob[r.jobId] = { computedAt: r.computedAt.toISOString(), units: assembliesForItems(units, new Set(itemsByJob[r.jobId] ?? [])) };
    }
    return { ok: true, byJob };
  } catch (error) {
    console.error("[open-pos] assembly readiness read failed:", error);
    return { ok: false, error: "Couldn't read assemblies from Build Readiness." };
  }
}
