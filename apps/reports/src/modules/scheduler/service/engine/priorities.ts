/**
 * The work queue: each person's priority is a dense 1..N per (assignee, project), over open
 * (progress below 100), non-milestone lines.
 *
 * What routes/tasks.js compactPrioritiesForAssignee does in SQL, for the rows of ONE
 * (assignee, project) pair. The caller selects those rows with the same SQL filter
 * (`assignee = ? AND project <=> ?`): MySQL compares names case-insensitively, which this
 * function cannot know about.
 *
 *  - Queue order: rows with a priority first, by priority, then `preferredId`, then id. The old
 *    app passes the edited task as preferredId when its priority was set explicitly, so setting
 *    a line to 2 puts it at 2 and moves the old number 2 down (insert, not swap).
 *  - Done lines and milestones that still hold a priority have it cleared.
 *
 * Held equal to SDC_Scheduler/lib/scheduleEngine.js compactPriorities by the parity test; that
 * copy is itself a reading of the SQL, not the SQL, so a database test should confirm both
 * once the test MySQL exists (SPEC section 10).
 */
import type { SchedulerTaskRow } from "./types";

export type PriorityRow = Pick<SchedulerTaskRow, "id" | "priority" | "progress" | "is_milestone">;

export interface PriorityCompaction {
  /** Rows whose priority changes, in queue order. Rows already right are not listed. */
  assignments: { id: number; priority: number }[];
  /** Done or milestone rows whose priority is set to NULL. */
  cleared: number[];
}

const inQueue = (r: PriorityRow) => Number(r.is_milestone ?? 0) === 0 && Number(r.progress ?? 0) < 100;

export function compactPriorities(rows: readonly PriorityRow[], preferredId?: number | null): PriorityCompaction {
  const pref = preferredId ?? -1;
  const queue = rows.filter(inQueue).sort((a, b) => {
    const an = a.priority == null ? 1 : 0;
    const bn = b.priority == null ? 1 : 0;
    if (an !== bn) return an - bn;
    if (a.priority != null && b.priority != null && a.priority !== b.priority) return a.priority - b.priority;
    const ap = a.id === pref ? 1 : 0;
    const bp = b.id === pref ? 1 : 0;
    if (ap !== bp) return bp - ap;
    return a.id - b.id;
  });
  const assignments: { id: number; priority: number }[] = [];
  queue.forEach((r, i) => {
    if (r.priority !== i + 1) assignments.push({ id: r.id, priority: i + 1 });
  });
  const cleared = rows
    .filter((r) => r.priority != null && (Number(r.progress ?? 0) >= 100 || Number(r.is_milestone ?? 0) === 1))
    .map((r) => r.id);
  return { assignments, cleared };
}
