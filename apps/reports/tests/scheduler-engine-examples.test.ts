// Scheduler engine, worked examples. Each test is one rule from SPEC section 7, written to be
// read. Dates are December 2026: Mon 7, Fri 11, Mon 14, Wed 16, Mon 21.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addBusinessDaysISO, businessDaysSpanInclusive } from "../src/modules/scheduler/service/engine/business-days";
import {
  parsePredecessorRef,
  predecessorsAfterDelete,
  parsePredecessors,
  serialisePredecessors,
  stripPredecessorRef,
} from "../src/modules/scheduler/service/engine/predecessors";
import { cascade, type CascadeRow } from "../src/modules/scheduler/service/engine/cascade";
import { durationLinks, type DurationLinkRow } from "../src/modules/scheduler/service/engine/duration-links";
import { compactPriorities, type PriorityRow } from "../src/modules/scheduler/service/engine/priorities";
import { autoPinFor, completedOnFor } from "../src/modules/scheduler/service/engine/task-update";

const task = (id: number, extra: Partial<CascadeRow> = {}): CascadeRow => ({
  id,
  start_date: null,
  end_date: null,
  duration_days: null,
  predecessors: null,
  is_milestone: 0,
  dates_locked: 0,
  ...extra,
});

// Task 1 runs Monday 7 to Friday 11 December.
const week = task(1, { start_date: "2026-12-07", end_date: "2026-12-11", duration_days: 5 });

/** Dates of one task after the cascade. */
function datesOf(rows: CascadeRow[], id: number) {
  const t = cascade(rows).tasks.find((r) => r.id === id)!;
  return [t.start_date, t.end_date];
}

// ---------- business days ----------

test("Friday + 1 business day is Monday; a weekend start counts from where it is", () => {
  assert.equal(addBusinessDaysISO("2026-12-04", 1), "2026-12-07");
  assert.equal(addBusinessDaysISO("2026-12-05", 1), "2026-12-07"); // Saturday + 1
  assert.equal(addBusinessDaysISO("2026-12-07", -1), "2026-12-04");
  assert.equal(addBusinessDaysISO("2026-12-05", 0), "2026-12-05"); // 0 leaves a weekend date alone
});

test("a span counts both ends and skips the weekend", () => {
  assert.equal(businessDaysSpanInclusive("2026-12-07", "2026-12-11"), 5);
  assert.equal(businessDaysSpanInclusive("2026-12-11", "2026-12-14"), 2);
  assert.equal(businessDaysSpanInclusive("2026-12-14", "2026-12-11"), 0);
});

// ---------- predecessor text ----------

test("predecessor refs: FS by default, +1w is 5 business days, half weeks round", () => {
  assert.deepEqual(parsePredecessorRef("12"), { id: 12, type: "FS", lagDays: 0 });
  assert.deepEqual(parsePredecessorRef("12ss +1w"), { id: 12, type: "SS", lagDays: 5 });
  assert.deepEqual(parsePredecessorRef("12FF -2d"), { id: 12, type: "FF", lagDays: -2 });
  assert.deepEqual(parsePredecessorRef("12 + 3"), { id: 12, type: "FS", lagDays: 3 });
  assert.equal(parsePredecessorRef("12FS +0.5w")!.lagDays, 3);
  assert.equal(parsePredecessorRef("12FS -0.5w")!.lagDays, -2); // halves round up, also when negative
  assert.equal(parsePredecessorRef("PO"), null);
  assert.deepEqual(
    parsePredecessors("3, junk, 4SF").map((p) => p.id),
    [3, 4],
  );
});

test("serialised refs read back the same", () => {
  const refs = parsePredecessors("12, 14SS +1w, 15FF -2d, 16SF, 17 +3");
  assert.equal(serialisePredecessors(refs), "12, 14SS +1w, 15FF -2d, 16SF, 17FS +3d");
  assert.deepEqual(parsePredecessors(serialisePredecessors(refs)), refs);
});

test("deleting a task strips its refs from the others", () => {
  assert.equal(stripPredecessorRef("3, 12SS +1w, 1FF", 1), "3, 12SS +1w");
  assert.equal(stripPredecessorRef("3, 12SS +1w, 1FF", 12), "3, 1FF");
  assert.equal(stripPredecessorRef("#7FF +2w, PO", 7, true), "PO"); // financial-milestone form
  assert.equal(predecessorsAfterDelete("3", 3), null); // nothing left: NULL
  assert.equal(predecessorsAfterDelete("4,5", 1), undefined); // no "1" in the text: untouched
  assert.equal(predecessorsAfterDelete("12,3", 1), "12, 3"); // "1" appears, so it is re-spaced
  assert.equal(predecessorsAfterDelete(null, 1), undefined);
});

// ---------- the cascade ----------

test("FS: starts the business day after the predecessor ends, keeping its duration", () => {
  assert.deepEqual(datesOf([week, task(2, { predecessors: "1", duration_days: 3 })], 2), ["2026-12-14", "2026-12-16"]);
});

test("FS +1w: a week (5 business days) later", () => {
  assert.deepEqual(datesOf([week, task(2, { predecessors: "1FS +1w", duration_days: 1 })], 2), ["2026-12-21", "2026-12-21"]);
});

test("SS: starts with the predecessor, plus lag", () => {
  assert.deepEqual(datesOf([week, task(2, { predecessors: "1SS +2", duration_days: 2 })], 2), ["2026-12-09", "2026-12-10"]);
});

test("FF: finishes with the predecessor; the start is worked back", () => {
  assert.deepEqual(datesOf([week, task(2, { predecessors: "1FF", duration_days: 3 })], 2), ["2026-12-09", "2026-12-11"]);
});

test("SF: finishes when the predecessor starts", () => {
  assert.deepEqual(datesOf([week, task(2, { predecessors: "1SF", duration_days: 2 })], 2), ["2026-12-04", "2026-12-07"]);
});

test("several predecessors: the latest wins", () => {
  const later = task(3, { start_date: "2026-12-14", end_date: "2026-12-15", duration_days: 2 });
  assert.deepEqual(datesOf([week, task(2, { predecessors: "1, 3", duration_days: 1 }), later], 2), ["2026-12-16", "2026-12-16"]);
});

test("a milestone is one day, whatever its duration says", () => {
  assert.deepEqual(datesOf([week, task(2, { predecessors: "1", duration_days: 10, is_milestone: 1 })], 2), ["2026-12-14", "2026-12-14"]);
});

test("a locked task keeps its dates but still drives its successors", () => {
  const locked = task(2, { predecessors: "1", start_date: "2026-12-21", end_date: "2026-12-22", duration_days: 2, dates_locked: 1 });
  const after = task(3, { predecessors: "2", duration_days: 1 });
  const out = cascade([week, locked, after]).tasks;
  assert.deepEqual([out[1].start_date, out[1].end_date], ["2026-12-21", "2026-12-22"]);
  assert.deepEqual([out[2].start_date, out[2].end_date], ["2026-12-23", "2026-12-23"]);
});

test("no predecessors: the end follows start + duration, the start never moves", () => {
  assert.deepEqual(datesOf([task(1, { start_date: "2026-12-11", end_date: "2026-12-11", duration_days: 2 })], 1), ["2026-12-11", "2026-12-14"]);
});

test("a pass sees the dates from its start, so a chain moves one link per pass", () => {
  const out = cascade([
    task(1, { start_date: "2026-12-07", end_date: "2026-12-07", duration_days: 1 }),
    task(2, { predecessors: "1", duration_days: 1 }),
    task(3, { predecessors: "2", duration_days: 1 }),
  ]);
  // Pass 1 dates task 2 only (task 3 still sees an undated task 2), pass 2 dates task 3,
  // pass 3 finds nothing to do.
  assert.deepEqual(
    out.updates.map((u) => u.id),
    [2, 3],
  );
  assert.equal(out.passes, 3);
  assert.equal(out.settled, true);
  assert.equal(out.tasks[2].start_date, "2026-12-09");
});

test("a cycle never settles and stops at 50 passes", () => {
  const out = cascade([
    task(1, { predecessors: "2", start_date: "2026-12-07", end_date: "2026-12-07", duration_days: 1 }),
    task(2, { predecessors: "1", start_date: "2026-12-07", end_date: "2026-12-07", duration_days: 1 }),
  ]);
  assert.equal(out.settled, false);
  assert.equal(out.passes, 50);
});

// ---------- duration links ----------

const linkRow = (id: number, extra: Partial<DurationLinkRow> = {}): DurationLinkRow => ({
  id,
  duration_days: null,
  duration_link_task_id: null,
  start_date: "2026-12-07",
  end_date: "2026-12-07",
  dates_locked: 0,
  is_milestone: 0,
  ...extra,
});

test("a duration link copies the source's duration and moves the end", () => {
  const out = durationLinks([linkRow(1, { duration_days: 5 }), linkRow(2, { duration_days: 2, duration_link_task_id: 1 })]);
  assert.deepEqual(out.tasks[1], linkRow(2, { duration_days: 5, duration_link_task_id: 1, end_date: "2026-12-11" }));
});

test("a duration link to 0 makes a milestone; a blank source counts as 0", () => {
  for (const source of [0, null]) {
    const out = durationLinks([linkRow(1, { duration_days: source }), linkRow(2, { duration_days: 3, duration_link_task_id: 1, end_date: "2026-12-09" })]);
    assert.equal(out.tasks[1].duration_days, 0);
    assert.equal(out.tasks[1].is_milestone, 1);
    assert.equal(out.tasks[1].end_date, "2026-12-07");
  }
});

test("a chain of links follows through; locked dependents and self links are left alone", () => {
  const out = durationLinks([
    linkRow(1, { duration_days: 4 }),
    linkRow(2, { duration_days: 1, duration_link_task_id: 1 }),
    linkRow(3, { duration_days: 1, duration_link_task_id: 2 }),
    linkRow(4, { duration_days: 1, duration_link_task_id: 1, dates_locked: 1 }),
    linkRow(5, { duration_days: 1, duration_link_task_id: 5 }),
  ]);
  assert.deepEqual(out.tasks.map((t) => t.duration_days), [4, 4, 4, 1, 1]);
});

// ---------- priorities ----------

const p = (id: number, priority: number | null, extra: Partial<PriorityRow> = {}): PriorityRow => ({
  id,
  priority,
  progress: 0,
  is_milestone: 0,
  ...extra,
});

test("setting a priority inserts at that place; the rest move down", () => {
  // Task 13 was 3rd and is set to 1: it wins the tie with task 10.
  const out = compactPriorities([p(10, 1), p(11, 2), p(13, 1)], 13);
  assert.deepEqual(out.assignments, [
    { id: 10, priority: 2 },
    { id: 11, priority: 3 },
  ]);
  assert.deepEqual(out.cleared, []);
});

test("done lines and milestones leave the queue and the gap closes", () => {
  const out = compactPriorities([p(10, 1), p(11, 2, { progress: 100 }), p(12, 3), p(13, 4, { is_milestone: 1 }), p(14, null)]);
  assert.deepEqual(out.assignments, [
    { id: 12, priority: 2 },
    { id: 14, priority: 3 }, // a line with no priority joins the end
  ]);
  assert.deepEqual(out.cleared, [11, 13]);
});

// ---------- task update rules ----------

test("completed_on: stamped at 100, cleared below, in UTC", () => {
  const eveningEastern = new Date("2026-12-01T20:30:00-05:00"); // already 2 December in UTC
  assert.equal(completedOnFor(50, 100, eveningEastern), "2026-12-02");
  assert.equal(completedOnFor(100, 50, eveningEastern), null);
  assert.equal(completedOnFor(100, 100, eveningEastern), undefined);
  assert.equal(completedOnFor(null, "100", eveningEastern), "2026-12-02");
});

test("auto-pin: a date edit pins, a predecessor edit unpins, an explicit value wins", () => {
  assert.equal(autoPinFor(["start_date"]), 1);
  assert.equal(autoPinFor(["end_date", "duration_days"]), undefined); // duration edit stays graph-driven
  assert.equal(autoPinFor(["predecessors", "start_date"]), 0);
  assert.equal(autoPinFor(["dates_locked", "start_date"]), undefined);
  assert.equal(autoPinFor(["name"]), undefined);
});
