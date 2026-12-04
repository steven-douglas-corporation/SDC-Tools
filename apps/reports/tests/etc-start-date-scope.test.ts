import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { etcActiveJobFilter, etcActiveJobFilterForMonth, etcEligibleJobFilter } from "../src/lib/job-filters";

// ── A job is not on a month's ETC grid before its Start Date's month (2026-12-04) ──
//
// A job entered ahead of time (Start Date in December, Active) was seeded into and
// rendered on November, while Standard Fees (keyed on Start Date) correctly left it
// out. etcActiveJobFilterForMonth is the live-month filter that closes the gap.
//
// The filter is a Prisma `where`, so its rule is asserted two ways: a small evaluator
// runs the exact OR/startDate shape against sample jobs (the behaviour), and source
// pins check every consumer really reads it (the wiring).

type Job = { name: string; startDate: Date | null };
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

// Evaluates just the start-date clause of the filter against a job — the only part
// that is new. Anything shaped differently than expected fails loudly, so this cannot
// pass by silently ignoring a clause it does not understand.
function startsByEndOf(month: string, job: Job): boolean {
  const clauses = etcActiveJobFilterForMonth(month).AND;
  assert.equal(clauses.length, 1);
  const or = clauses[0].OR;
  return or.some((c) => {
    if ("startDate" in c && c.startDate === null) return job.startDate === null;
    if ("startDate" in c && c.startDate && "lt" in c.startDate) return job.startDate !== null && job.startDate < c.startDate.lt;
    throw new Error("unexpected clause " + JSON.stringify(c));
  });
}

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
  // history is untouched: the entries-based branch still uses eligibility alone
  assert.match(src, /\{ etcEntries: \{ some: \{ month \} \}, \.\.\.etcEligibleJobFilter \}/);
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
