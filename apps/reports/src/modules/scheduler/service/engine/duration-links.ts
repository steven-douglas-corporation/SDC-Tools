/**
 * Duration links: a task with `duration_link_task_id` copies that task's duration.
 *
 * Ported from SDC_Scheduler/lib/scheduleEngine.js (formerly routes/tasks.js
 * cascadeDurationLinks) and held equal to it by tests/scheduler-engine-parity.test.ts. The old
 * app runs it after a PUT that sets `duration_days`, before the predecessor cascade.
 *
 *  - The copied duration is the source's duration_days, NULL read as 0. Duration 0 turns the
 *    dependent into a milestone (end = start); anything else clears is_milestone and sets
 *    end = start + duration - 1 business days (end is left as it is when there is no start).
 *  - Locked dependents are skipped. A locked source still passes its duration on.
 *  - A link to itself or to a deleted task does nothing.
 *  - The dependents are listed once per pass, but each source is read fresh, so a chain
 *    A -> B -> C can settle in one pass when the rows come in the right order. At most 20
 *    passes.
 *
 * Rows are processed in the order given; pass them sorted by id, as the old app's unordered
 * SELECT returns them.
 */
import { addBusinessDaysISO } from "./business-days";
import type { SchedulerTaskRow } from "./types";

export const MAX_DURATION_LINK_PASSES = 20;

export type DurationLinkRow = Pick<
  SchedulerTaskRow,
  "id" | "duration_days" | "duration_link_task_id" | "start_date" | "end_date" | "dates_locked" | "is_milestone"
>;

export interface DurationLinkUpdate {
  id: number;
  duration_days: number;
  end_date: string | null;
  is_milestone: 0 | 1;
}

/** One dependent's step, or null for no write. `src` is null when the source row is gone. */
export function durationLinkUpdateFor(
  dep: Pick<SchedulerTaskRow, "id" | "duration_days" | "duration_link_task_id" | "start_date" | "end_date">,
  src: Pick<SchedulerTaskRow, "duration_days"> | null,
): DurationLinkUpdate | null {
  if (!src || dep.duration_link_task_id === dep.id) return null;
  const newDur = Number(src.duration_days) || 0;
  if (newDur === dep.duration_days) return null;
  const newMilestone = newDur === 0 ? 1 : 0;
  let newEnd = dep.end_date;
  if (newDur === 0) {
    newEnd = dep.start_date;
  } else if (dep.start_date) {
    newEnd = addBusinessDaysISO(dep.start_date, newDur - 1);
  }
  return { id: dep.id, duration_days: newDur, end_date: newEnd, is_milestone: newMilestone };
}

/** Every write one pass makes, in order. Earlier writes in the pass are visible to later ones. */
export function durationLinkPass(tasks: readonly DurationLinkRow[]): DurationLinkUpdate[] {
  const live = new Map<number, DurationLinkRow>(tasks.map((t) => [t.id, { ...t }]));
  const linked = tasks
    .filter((t) => t.duration_link_task_id != null && Number(t.dates_locked ?? 0) === 0)
    .map((t) => ({ ...t }));
  const updates: DurationLinkUpdate[] = [];
  for (const dep of linked) {
    const srcRow = dep.duration_link_task_id == null ? undefined : live.get(dep.duration_link_task_id);
    const u = durationLinkUpdateFor(dep, srcRow ? { duration_days: srcRow.duration_days } : null);
    if (!u) continue;
    Object.assign(live.get(u.id) as DurationLinkRow, u);
    updates.push(u);
  }
  return updates;
}

export interface DurationLinkResult<T> {
  tasks: T[];
  updates: DurationLinkUpdate[];
  passes: number;
  settled: boolean;
}

/** Runs passes until nothing changes or the cap is reached. Does not modify its input. */
export function durationLinks<T extends DurationLinkRow>(tasks: readonly T[]): DurationLinkResult<T> {
  const rows = tasks.map((t) => ({ ...t }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const updates: DurationLinkUpdate[] = [];
  let passes = 0;
  let settled = false;
  while (passes < MAX_DURATION_LINK_PASSES) {
    passes++;
    const pass = durationLinkPass(rows);
    for (const u of pass) Object.assign(byId.get(u.id) as T, u);
    updates.push(...pass);
    if (pass.length === 0) {
      settled = true;
      break;
    }
  }
  return { tasks: rows, updates, passes, settled };
}
