/**
 * The `tasks` columns the scheduling engine reads, typed the way mysql2 returns them from the
 * old app's schema (SDC_Scheduler/db.js): INT and TINYINT(1) as numbers (not booleans), the
 * VARCHAR(32) date columns as `YYYY-MM-DD` strings, and NULL wherever the column allows it.
 *
 * The engine keeps the old code's loose checks (truthiness of `dates_locked`, `Number()` of
 * `duration_days`) rather than tightening these types, so a row read straight from the
 * database behaves exactly as it does in the old app.
 */
export interface SchedulerTaskRow {
  id: number;
  project: string | null;
  assignee: string | null;
  start_date: string | null;
  end_date: string | null;
  duration_days: number | null;
  /** Comma-separated refs such as `"12, 14SS +1w"`; see predecessors.ts. */
  predecessors: string | null;
  is_milestone: number | null;
  progress: number | null;
  priority: number | null;
  duration_link_task_id: number | null;
  dates_locked: number | null;
}
