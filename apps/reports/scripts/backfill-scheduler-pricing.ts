// One-time backfill: pushes Sales Price / Change Quote / Total / Net Terms for every
// existing job to the Scheduler's pricing_* columns (2026-12-04). After this, the saves
// wired into quoted-actions.ts and change-quote-actions.ts keep them current.
//
//   npx tsx -r ./scripts/shim-server-only.cjs --tsconfig tsconfig.scripts.json scripts/backfill-scheduler-pricing.ts
//   npx tsx -r ./scripts/shim-server-only.cjs --tsconfig tsconfig.scripts.json scripts/backfill-scheduler-pricing.ts --run
//
// Without --run it writes nothing: it reports how many jobs it would push and shows a
// sample. With --run it pushes in batches through syncJobPricingToScheduler, so it uses
// the exact same route and token as the live saves. Idempotent — every push sends the
// current values, so re-running is harmless.
//
// Jobs the Scheduler has no project for come back 404 and are logged by the sync
// function ("push failed for job X"); that is expected for jobs never scheduled.
// Writes only the Scheduler's pricing_* columns — never contract_value.
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { syncJobPricingToScheduler } from "@/lib/scheduler-pricing-sync";

const RUN = process.argv.includes("--run");
const BATCH = 20;

async function main() {
  if (!process.env.SCHEDULER_SHARED_TOKEN) {
    console.error("SCHEDULER_SHARED_TOKEN is not set in this environment — nothing can be pushed.");
    process.exit(1);
  }

  const jobs = await prisma.job.findMany({
    select: { id: true, jobId: true, salesPrice: true, changeQuote: true, totalPrice: true, netTerms: true },
    orderBy: { id: "asc" },
  });
  const priced = jobs.filter((j) => j.salesPrice != null || j.changeQuote != null || j.totalPrice != null);
  console.log(`${jobs.length} jobs in Reports; ${priced.length} have at least one price figure.`);
  console.log("Sample:", priced.slice(0, 5).map((j) => `${j.jobId}: sales ${j.salesPrice} / CQ ${j.changeQuote} / total ${j.totalPrice} / terms ${j.netTerms}`));

  if (!RUN) {
    console.log("Dry run — nothing pushed. Re-run with --run to push all jobs.");
    return;
  }

  // Push every job (not just priced ones) so a cleared price also clears in the Scheduler.
  const failures: unknown[][] = [];
  const realError = console.error;
  console.error = (...a) => { failures.push(a); realError(...a); };
  for (let i = 0; i < jobs.length; i += BATCH) {
    await syncJobPricingToScheduler(jobs.slice(i, i + BATCH).map((j) => j.id));
    console.log(`pushed ${Math.min(i + BATCH, jobs.length)} / ${jobs.length}`);
  }
  console.error = realError;
  console.log(`Done. ${jobs.length - failures.length} of ${jobs.length} jobs pushed; ${failures.length} did not land (a 404 means the job is not in the Scheduler) — see the 'push failed' lines above.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
