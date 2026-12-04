import "server-only";
import { prisma } from "@/lib/prisma";
import { getSchedulerBaseUrl } from "@/lib/scheduler-link";
import { withTimeoutOrNull } from "@/lib/with-timeout";

// Pushes a job's 4 contract figures (Projects grid: Sales Price, Change Quote, Total,
// Net Terms) to the Scheduler's own project row, keyed by job_number === Job.jobId —
// the same join key scheduler-db.ts already reads by. This app is the source of
// truth; the Scheduler side (SDC_Scheduler routes/integration.js) only ever receives
// these 4 columns, never computes or edits them.
//
// Same shape as pushTeamMemberToScheduler (scheduler-push.ts): best-effort and
// non-throwing, over HTTP with a bearer token — NOT a direct DB write, because this
// app's only connection into the Scheduler's database (scheduler-db.ts) is
// deliberately read-only. A push that doesn't land doesn't block the save that
// already committed here; call it again (the next edit, or a future reconcile job)
// and it corrects itself, since every push sends the 4 fields' current values, not a
// delta.
//
// Re-reads the 4 fields fresh from the DB rather than taking them as arguments: every
// call site already just committed its own write inside a transaction, and a couple of
// them (change-quote-actions.ts) only touch 2 of the 4 fields — re-reading means every
// caller sends the same complete, consistent row instead of each guessing at the other
// fields' current values.
//
// Callers do NOT await this (`void syncJobPricingToScheduler(...)`): a slow or down
// Scheduler must not hold a save for the 5 s timeout. That is only safe because
// nothing in here can reject — the whole body, the DB read included, is caught and
// logged — so an un-awaited call never becomes an unhandled rejection.
export async function syncJobPricingToScheduler(jobPks: number[]): Promise<void> {
  try {
    await pushJobPricing(jobPks);
  } catch (e) {
    console.error("[scheduler-pricing-sync] sync failed:", e);
  }
}

async function pushJobPricing(jobPks: number[]): Promise<void> {
  const token = process.env.SCHEDULER_SHARED_TOKEN;
  const ids = [...new Set(jobPks)];
  if (!token || ids.length === 0) return;

  const jobs = await prisma.job.findMany({
    where: { id: { in: ids } },
    select: { jobId: true, salesPrice: true, changeQuote: true, totalPrice: true, netTerms: true },
  });

  await Promise.all(
    jobs.map((job) =>
      withTimeoutOrNull(
        `Scheduler pricing push (job ${job.jobId})`,
        5000,
        async () => {
          const res = await fetch(`${getSchedulerBaseUrl()}/api/integration/project-pricing`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              jobNumber: job.jobId,
              salesPrice: job.salesPrice == null ? null : Number(job.salesPrice),
              changeQuotes: job.changeQuote == null ? null : Number(job.changeQuote),
              totalPrice: job.totalPrice == null ? null : Number(job.totalPrice),
              netTerms: job.netTerms,
            }),
          });
          if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            throw new Error(body?.error ?? `Scheduler returned ${res.status}`);
          }
          return true;
        },
        (e) => console.error(`[scheduler-pricing-sync] push failed for job ${job.jobId}:`, e),
      ),
    ),
  );
}
