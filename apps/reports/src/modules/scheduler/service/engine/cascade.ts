/**
 * The predecessor cascade: each task's dates follow from its predecessors' dates.
 *
 * Ported from SDC_Scheduler/lib/scheduleEngine.js (formerly server.js computeDatesFromPreds and
 * cascadeSchedule) and held equal to it by tests/scheduler-engine-parity.test.ts. The old app
 * runs it over the WHOLE tasks table after every edit, and so must this module while both apps
 * write the same rows (SPEC section 5.3).
 *
 *  - FS: start = pred end + 1 + lag. SS: start = pred start + lag. FF: end = pred end + lag.
 *    SF: end = pred start + lag. The latest of several wins (plain string comparison).
 *  - The other end is placed to keep the duration (a milestone is one day: start = end).
 *    When refs drive both ends, both are taken as computed and the duration is not kept.
 *  - A pass reads every task as it was at the start of the pass: a task moved earlier in the
 *    pass is seen by its successors only in the next pass. Passes repeat until one changes
 *    nothing, at most 50 times; a cycle never settles and simply stops at 50.
 *  - A locked task (dates_locked) keeps its dates but still drives its successors.
 *  - A task with no predecessors text, a start and a duration above 0 gets end = start +
 *    duration - 1 business days. Its start is never moved.
 *
 * Rows are processed in the order given. The old app's `SELECT * FROM tasks` has no ORDER BY
 * and returns primary-key order, so callers pass rows sorted by id.
 */
import { addBusinessDaysISO, businessDaysSpanInclusive } from "./business-days";
import { parsePredecessors } from "./predecessors";
import type { SchedulerTaskRow } from "./types";

export const MAX_CASCADE_PASSES = 50;

export type CascadeRow = Pick<
  SchedulerTaskRow,
  "id" | "start_date" | "end_date" | "duration_days" | "predecessors" | "is_milestone" | "dates_locked"
>;

/** A write: both dates (task with predecessors) or the end only (task without). */
export type CascadeUpdate =
  | { id: number; start_date: string; end_date: string }
  | { id: number; end_date: string | null };

type DatedRow = Pick<SchedulerTaskRow, "start_date" | "end_date">;

export function computeDatesFromPreds(
  task: CascadeRow,
  tasksById: ReadonlyMap<number, DatedRow>,
): { start_date: string; end_date: string } | null {
  if (!task.predecessors) return null;
  const preds = parsePredecessors(task.predecessors);
  if (preds.length === 0) return null;

  let start: string | null = null;
  let end: string | null = null;
  for (const p of preds) {
    const pred = tasksById.get(p.id);
    if (!pred || !pred.start_date || !pred.end_date) continue;
    let cStart: string | null = null;
    let cEnd: string | null = null;
    switch (p.type) {
      case "FS": cStart = addBusinessDaysISO(pred.end_date, 1 + p.lagDays); break;
      case "SS": cStart = addBusinessDaysISO(pred.start_date, p.lagDays); break;
      case "FF": cEnd = addBusinessDaysISO(pred.end_date, p.lagDays); break;
      case "SF": cEnd = addBusinessDaysISO(pred.start_date, p.lagDays); break;
    }
    if (cStart && (!start || cStart > start)) start = cStart;
    if (cEnd && (!end || cEnd > end)) end = cEnd;
  }

  // Duration falls back to the current span when the column is empty; a 0 or negative
  // duration counts as 1.
  const dur = task.is_milestone
    ? 1
    : Math.max(
        1,
        task.duration_days != null
          ? Number(task.duration_days)
          : businessDaysSpanInclusive(task.start_date, task.end_date) || 1,
      );
  if (start && !end) end = task.is_milestone ? start : addBusinessDaysISO(start, dur - 1);
  if (end && !start) start = task.is_milestone ? end : addBusinessDaysISO(end, -(dur - 1));
  if (start && end) return { start_date: start, end_date: end };
  return null;
}

/**
 * One task's step of a pass, or null for no write. `tasksById` holds the pass-start rows.
 * A task whose predecessors text is set but unusable (garbage, or every ref missing or
 * undated) is left alone, end date included.
 */
export function cascadeUpdateFor(t: CascadeRow, tasksById: ReadonlyMap<number, DatedRow>): CascadeUpdate | null {
  if (t.dates_locked) return null;
  if (t.predecessors) {
    const next = computeDatesFromPreds(t, tasksById);
    if (next && (next.start_date !== t.start_date || next.end_date !== t.end_date)) {
      return { id: t.id, start_date: next.start_date, end_date: next.end_date };
    }
  } else if (t.start_date && !t.is_milestone && t.duration_days != null && Number(t.duration_days) > 0) {
    const dur = Number(t.duration_days);
    const wantedEnd = addBusinessDaysISO(t.start_date, dur - 1);
    if (wantedEnd !== t.end_date) return { id: t.id, end_date: wantedEnd };
  }
  return null;
}

/** Every write one pass makes, in order. */
export function cascadePass(tasks: readonly CascadeRow[]): CascadeUpdate[] {
  const byId = new Map<number, CascadeRow>(tasks.map((t) => [t.id, t]));
  const updates: CascadeUpdate[] = [];
  for (const t of tasks) {
    const u = cascadeUpdateFor(t, byId);
    if (u) updates.push(u);
  }
  return updates;
}

export interface CascadeResult<T> {
  /** The rows after the cascade, in the order given. */
  tasks: T[];
  /** Every write, in the order the old app would make them, across all passes. */
  updates: CascadeUpdate[];
  /** Passes run, counting the last one that found nothing to do. */
  passes: number;
  /** False when the 50-pass cap stopped it (a cycle). */
  settled: boolean;
}

/** Runs passes until nothing changes or the cap is reached. Does not modify its input. */
export function cascade<T extends CascadeRow>(tasks: readonly T[]): CascadeResult<T> {
  const rows = tasks.map((t) => ({ ...t }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const updates: CascadeUpdate[] = [];
  let passes = 0;
  let settled = false;
  while (passes < MAX_CASCADE_PASSES) {
    passes++;
    // Writes land after the whole pass, so the pass never sees its own writes.
    const pass = cascadePass(rows);
    for (const u of pass) Object.assign(byId.get(u.id) as T, u);
    updates.push(...pass);
    if (pass.length === 0) {
      settled = true;
      break;
    }
  }
  return { tasks: rows, updates, passes, settled };
}
