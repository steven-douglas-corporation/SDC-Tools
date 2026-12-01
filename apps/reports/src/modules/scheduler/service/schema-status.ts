import type { Pool, RowDataPacket } from "mysql2/promise";

// Is sdc_scheduler as new as this code? (docs/scheduler/SPEC.md section 4, "Required-schema
// check".)
//
// While both apps run, the old app's db.js owns the schema: it creates tables and adds columns
// on every boot. This module never changes the schema, so it can only check. If a table or
// column it reads or writes is missing (the old app has not booted since that column was
// added), the module says "database behind" instead of failing on whichever query hits it.
//
// A column the old app adds is harmless. A column the module starts to NEED is added to
// REQUIRED_SCHEMA in the same pull request.

/** Every table and column stages 0 to 2 read or write. */
export const REQUIRED_SCHEMA: Readonly<Record<string, readonly string[]>> = {
  // `id`, the writable FIELDS list in SDC_Scheduler/routes/tasks.js, then `version` (the stale
  // check) and `client_ref` (idempotent create).
  tasks: [
    "id",
    "name",
    "project",
    "phase",
    "phase_group",
    "department",
    "sub_department",
    "assignee",
    "start_date",
    "end_date",
    "duration_days",
    "predecessors",
    "is_milestone",
    "progress",
    "allocation",
    "priority",
    "notes",
    "sort_order",
    "anchor_key",
    "baseline_start_date",
    "baseline_end_date",
    "duration_link_task_id",
    "is_action",
    "dates_locked",
    "completed_on",
    "machine",
    "join_prev",
    "version",
    "client_ref",
  ],
  projects: ["id", "name", "status", "is_template", "job_number", "workspace"],
  team_members: ["id", "name", "discipline", "active", "sort_order", "is_lead", "specialty", "employee_id"],
  settings: ["key", "value", "updated_at"],
  task_history: ["id", "task_id", "project", "action", "changed_by", "changed_at", "before_json", "after_json", "changed_fields"],
  task_comments: ["id", "task_id", "project", "author_id", "author_name", "body", "mentions", "created_at", "updated_at"],
};

export type SchedulerSchemaStatus =
  | { state: "ok" }
  /** `missing` lists "table" for a missing table and "table.column" for a missing column. */
  | { state: "missing"; missing: string[] }
  | { state: "unreachable"; reason: string }
  | { state: "unconfigured" };

/**
 * What is missing, given the (table, column) pairs the database has. Names are compared without
 * case: MySQL on Windows stores table names in lower case.
 */
export function missingSchema(
  present: readonly { table: string; column: string }[],
  required: Readonly<Record<string, readonly string[]>> = REQUIRED_SCHEMA,
): string[] {
  const have = new Map<string, Set<string>>();
  for (const { table, column } of present) {
    const t = table.toLowerCase();
    let cols = have.get(t);
    if (!cols) have.set(t, (cols = new Set()));
    cols.add(column.toLowerCase());
  }
  const missing: string[] = [];
  for (const [table, columns] of Object.entries(required)) {
    const cols = have.get(table.toLowerCase());
    if (!cols) {
      missing.push(table);
      continue;
    }
    for (const c of columns) if (!cols.has(c.toLowerCase())) missing.push(`${table}.${c}`);
  }
  return missing;
}

export function schemaStatusFrom(present: readonly { table: string; column: string }[]): SchedulerSchemaStatus {
  const missing = missingSchema(present);
  return missing.length === 0 ? { state: "ok" } : { state: "missing", missing };
}

/** One sentence for the screen: what is wrong and who fixes it. */
export function schemaStatusDetail(status: SchedulerSchemaStatus): string {
  switch (status.state) {
    case "ok":
      return "The Scheduler database has every table and column this module needs.";
    case "missing":
      return `The Scheduler database is behind this code. Missing: ${status.missing.join(", ")}. Starting the old Scheduler app once adds them.`;
    case "unreachable":
      return `The Scheduler database could not be reached: ${status.reason}`;
    case "unconfigured":
      return "SCHEDULER_DATABASE_URL is not set on this server.";
  }
}

// Asked on every Scheduler page, so remembered briefly. Short either way: a fixed database
// shows within the TTL, and a database does not go backwards while the app runs.
const TTL_MS = 30_000;
const g = globalThis as unknown as { __sdcSchedulerSchemaStatus?: { at: number; status: SchedulerSchemaStatus } };

export async function getSchedulerSchemaStatus(pool: Pick<Pool, "query"> | null): Promise<SchedulerSchemaStatus> {
  if (!pool) return { state: "unconfigured" };
  const cached = g.__sdcSchedulerSchemaStatus;
  if (cached && Date.now() - cached.at < TTL_MS) return cached.status;
  let status: SchedulerSchemaStatus;
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT TABLE_NAME AS table_name, COLUMN_NAME AS column_name
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?)`,
      [Object.keys(REQUIRED_SCHEMA)],
    );
    status = schemaStatusFrom(rows.map((r) => ({ table: String(r.table_name), column: String(r.column_name) })));
  } catch (err) {
    status = { state: "unreachable", reason: err instanceof Error ? err.message : String(err) };
  }
  g.__sdcSchedulerSchemaStatus = { at: Date.now(), status };
  return status;
}
