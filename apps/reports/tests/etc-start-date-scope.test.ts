import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { etcActiveJobFilter, etcActiveJobFilterForMonth, etcEligibleJobFilter, startedByMonthFilter } from "../src/lib/job-filters";

// ── A job is not on a month's ETC grid before its Start Date's month (2026-12-04) ──
//
// A job entered ahead of time (Start Date in December, Active) was seeded into and
// rendered on November, while Standard Fees (keyed on Start Date) correctly left it
// out. etcActiveJobFilterForMonth is the live-month filter that closes the gap.
//
// The filter is a Prisma `where`, so its rule is asserted two ways: a small evaluator
// runs the exact OR/startDate shape against sample jobs (the behaviour), and source
// pins check every consumer really reads it (the wiring).

type Job = {
  name: string;
  startDate: Date | null;
  /** ETC months the job has rows in, with whether each row is confirmed. */
  entries?: { month: string; confirmed: boolean }[];
};
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

// Evaluates just the start-date filter against a job — the only part that is new.
// Anything shaped differently than expected fails loudly, so this cannot pass by
// silently ignoring a clause it does not understand.
function evalFilter(filter: ReturnType<typeof startedByMonthFilter>, job: Job): boolean {
  assert.equal(filter.AND.length, 1);
  const entries = job.entries ?? [];
  return filter.AND[0].OR.some((c) => {
    if ("startDate" in c) {
      if (c.startDate === null) return job.startDate === null;
      return job.startDate !== null && job.startDate < c.startDate.lt;
    }
    if ("etcEntries" in c) {
      const some = c.etcEntries.some;
      const m = some.month;
      if (typeof m === "object") return entries.some((e) => e.month < m.lt && e.confirmed);
      return entries.some((e) => e.month === m && e.confirmed);
    }
    throw new Error("unexpected clause " + JSON.stringify(c));
  });
}
const startsByEndOf = (month: string, job: Job) => evalFilter(etcActiveJobFilterForMonth(month), job);

test("a job starting in December is NOT in November", () => {
  assert.equal(startsByEndOf("2026-11", { name: "dec", startDate: utc(2026, 12, 1) }), false);
  assert.equal(startsByEndOf("2026-11", { name: "dec-late", startDate: utc(2026, 12, 15) }), false);
});

test("the month boundary is exact: Nov 30 is in November, Dec 1 is not", () => {
  assert.equal(startsByEndOf("2026-11", { name: "nov30", startDate: utc(2026, 11, 30) }), true);
  assert.equal(startsByEndOf("2026-11", { name: "dec1", startDate: utc(2026, 12, 1) }), false);
  // a date late on Nov 30 (still UTC Nov 30) stays in
  assert.equal(startsByEndOf("2026-11", { name: "nov30-late", startDate: new Date("2026-11-30T23:59:59.999Z") }), true);
});

test("a job that started in the month or earlier stays in", () => {
  assert.equal(startsByEndOf("2026-11", { name: "this month", startDate: utc(2026, 11, 3) }), true);
  assert.equal(startsByEndOf("2026-11", { name: "earlier", startDate: utc(2026, 5, 10) }), true);
  assert.equal(startsByEndOf("2026-11", { name: "last year", startDate: utc(2025, 1, 1) }), true);
});

test("a job with NO Start Date stays in — a missing date is not a future date", () => {
  assert.equal(startsByEndOf("2026-11", { name: "undated", startDate: null }), true);
});

test("December rolls over to January for the boundary, and years compare as years", () => {
  assert.equal(startsByEndOf("2026-12", { name: "dec", startDate: utc(2026, 12, 31) }), true);
  assert.equal(startsByEndOf("2026-12", { name: "jan", startDate: utc(2027, 1, 1) }), false);
  // January 2027 start must not match a 2026-01 grid just because the month number agrees
  assert.equal(startsByEndOf("2026-01", { name: "jan27", startDate: utc(2027, 1, 15) }), false);
});

// ── Review on #363, comment 2: real history outranks a later Start Date ─────────

test("a job with ETC rows in an EARLIER month stays in, even with a later Start Date", () => {
  // 1159/1160's shape: rows before the Start Date. Dropping it would prune its open-month
  // rows and reopen it at its quote in its start month instead of its carried balance.
  const job: Job = { name: "history", startDate: utc(2026, 12, 1), entries: [{ month: "2026-10", confirmed: true }] };
  assert.equal(startsByEndOf("2026-11", job), true);
});

test("rows only in the month itself (or later) are not 'earlier history' — the entered-ahead job is still held back", () => {
  const job: Job = { name: "1179", startDate: utc(2026, 12, 1), entries: [{ month: "2026-11", confirmed: false }] };
  assert.equal(startsByEndOf("2026-11", job), false);
  const later: Job = { name: "later", startDate: utc(2027, 1, 5), entries: [{ month: "2026-12", confirmed: false }] };
  assert.equal(startsByEndOf("2026-11", later), false);
});

// ── Review on #363, comment 1: an open month that is no longer the newest ─────────

test("open-but-not-newest month: an unsubmitted stray row of a future-start job is NOT kept", () => {
  // November still has pending rows, December has been started. 1179's November row was
  // never submitted, so it must not come back onto November and block the submit.
  const f = startedByMonthFilter("2026-11", { keepConfirmedInMonth: true });
  const stray: Job = { name: "1179", startDate: utc(2026, 12, 1), entries: [{ month: "2026-11", confirmed: false }] };
  assert.equal(evalFilter(f, stray), false);
});

test("open-but-not-newest month: a CONFIRMED row stays, so a reopened month never loses submitted history", () => {
  const f = startedByMonthFilter("2026-11", { keepConfirmedInMonth: true });
  const submitted: Job = { name: "moved start", startDate: utc(2026, 12, 1), entries: [{ month: "2026-11", confirmed: true }] };
  assert.equal(evalFilter(f, submitted), true);
  // and without the option (the live month) a confirmed row alone does not count
  assert.equal(evalFilter(startedByMonthFilter("2026-11"), submitted), false);
});

test("the confirmed clause matches isConfirmedEntry: submittedAt stamped OR not needsReview", () => {
  const clause = startedByMonthFilter("2026-11", { keepConfirmedInMonth: true }).AND[0].OR.at(-1);
  assert.deepEqual(clause, {
    etcEntries: { some: { month: "2026-11", OR: [{ submittedAt: { not: null } }, { needsReview: false }] } },
  });
});

test("the lifecycle and eligibility rules are untouched — the month filter only ADDS the start rule", () => {
  const f = etcActiveJobFilterForMonth("2026-11");
  assert.equal(f.billable, etcActiveJobFilter.billable);
  assert.equal(f.status, "Active");
  assert.equal(f.completeDate, null);
  assert.deepEqual(f.type, etcActiveJobFilter.type);
  assert.deepEqual(f.type, etcEligibleJobFilter.type);
  // and the shared constant itself was not changed, so non-month consumers behave as before
  assert.equal("AND" in etcActiveJobFilter, false);
});

test("an invalid month is refused rather than producing a nonsense boundary", () => {
  for (const bad of ["", "2026", "2026-13", "2026-00", "11-2026", "2026-1", "abcd-ef"]) {
    assert.throws(() => etcActiveJobFilterForMonth(bad), /not a valid month/, bad);
  }
});

// ── Wiring ───────────────────────────────────────────────────────────────────

const SRC = join(import.meta.dirname, "..", "src");
function code(...parts: string[]): string {
  return readFileSync(join(SRC, ...parts), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/[^\n]*$/gm, "")
    .replace(/\/\/[^\n"'`]*$/gm, "");
}

test("the grid's live month uses the month-aware filter; locked/historical stays entries-based", () => {
  const src = code("lib", "etc-month-jobs.ts");
  assert.match(src, /: etcActiveJobFilterForMonth\(month\)/);
  assert.doesNotMatch(src, /\betcActiveJobFilter\b(?!ForMonth)/);
  // a LOCKED month is untouched: entries-based, eligibility alone
  assert.match(src, /monthIsLocked\s*\?\s*\{ etcEntries: \{ some: \{ month \} \}, \.\.\.etcEligibleJobFilter \}/);
  // an open-but-not-newest month applies the start rule but keeps confirmed rows (review on #363)
  assert.match(src, /startedByMonthFilter\(month, \{ keepConfirmedInMonth: true \}\)/);
});

test("the hours sync only creates a row for a job that has started by the month (review on #363)", () => {
  const src = code("lib", "sync-actuals.ts");
  const at = src.indexOf("const qualifies =");
  assert.ok(at >= 0);
  const block = src.slice(src.lastIndexOf("const startedByMonth", at), src.indexOf("if (!monthStartedAtStart", at));
  assert.match(block, /job\.startDate == null/);
  assert.match(block, /job\.startDate < monthWindowUtc\(month\)\.endExclusive/);
  assert.match(block, /priorEntries\.some\(\(p\) => p\.jobId === job\.id && isConfirmedEntry\(p\)\)/);
  assert.match(block, /&&\s*startedByMonth/);
});

test("seeding and the Parts Cost sync seed by the same month-aware universe", () => {
  assert.match(code("lib", "etc-seeding.ts"), /where: etcActiveJobFilterForMonth\(month\)/);
  assert.doesNotMatch(code("lib", "etc-seeding.ts"), /\betcActiveJobFilter\b(?!ForMonth)/);
  assert.match(code("lib", "sync-actuals.ts"), /where: etcActiveJobFilterForMonth\(month\)/);
  assert.doesNotMatch(code("lib", "sync-actuals.ts"), /\betcActiveJobFilter\b(?!ForMonth)/);
});

test("prune, validation and the freeze still read the grid's universe, so they drop a future job with it", () => {
  const actions = code("lib", "etc-actions.ts");
  const start = actions.indexOf("async function pruneStaleEntries");
  assert.ok(start >= 0);
  assert.match(actions.slice(start, actions.indexOf("\n}\n", start)), /getEtcMonthJobIds\(month\)/);
  assert.match(code("lib", "monthly-report.ts"), /getEtcMonthJobIds\(month, tx\)/);
});

test("an unsubmitted stray row in an earlier month is not history (review on #363)", () => {
  const stray = { name: "stray", startDate: utc(2027, 1, 15), entries: [{ month: "2026-11", confirmed: false }] };
  assert.equal(startsByEndOf("2026-12", stray), false);
  const real = { name: "real", startDate: utc(2027, 1, 15), entries: [{ month: "2026-11", confirmed: true }] };
  assert.equal(startsByEndOf("2026-12", real), true);
});
