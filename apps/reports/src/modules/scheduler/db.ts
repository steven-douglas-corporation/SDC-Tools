import "server-only";

import mysql from "mysql2/promise";

// The Scheduler module's connections to sdc_scheduler (MySQL). Only files in ./service run SQL
// with these (docs/MODULES.md); pages, actions and route handlers only hand a pool to a service
// function.
//
// Two logins (docs/scheduler/SPEC.md section 4):
//   SCHEDULER_DATABASE_URL          the existing read-only login, SELECT only. Already set in
//                                   production, where src/lib/scheduler-db.ts uses it too.
//   SCHEDULER_SERVICE_DATABASE_URL  the module's own login: SELECT, INSERT, UPDATE, DELETE on
//                                   sdc_scheduler.*, no DDL (docs/scheduler/PROD-DB-LOGIN.md).
//
// Both are lazy and fail soft: an unset variable gives null, and the caller says "not set up"
// instead of throwing.
//
// Same settings as the old app's pool (SDC_Scheduler/lib/mysqlDb.js), so a row reads the same
// in both apps: timezone 'Z' (DATETIME columns are UTC) and decimalNumbers (DECIMAL as numbers).
// No dateStrings: the old app does not set it either, and the schedule's own dates are
// VARCHAR(32) "YYYY-MM-DD", which come back as strings whatever this says.
//
// Folding in later: src/lib/scheduler-db.ts keeps its own read pool on the same URL for now.
// When its readers (team sync, FAT events, job numbers, placeholders) move into this module's
// service, they take schedulerReadPool() and that file and its pool go away.

const READ_ENV = "SCHEDULER_DATABASE_URL";
const SERVICE_ENV = "SCHEDULER_SERVICE_DATABASE_URL";

// One pool per URL per process. On globalThis rather than module scope because Next bundles
// route handlers, server actions and instrumentation separately (see lib/realtime-hub.ts), and
// because dev HMR re-evaluates modules.
const g = globalThis as unknown as { __sdcSchedulerModulePools?: Map<string, mysql.Pool> };
const pools = (g.__sdcSchedulerModulePools ??= new Map<string, mysql.Pool>());

function poolFor(envName: string): mysql.Pool | null {
  const url = process.env[envName]?.trim();
  if (!url) return null;
  let pool = pools.get(url);
  if (!pool) {
    pool = mysql.createPool({
      uri: url,
      connectionLimit: 5,
      waitForConnections: true,
      connectTimeout: 10_000,
      timezone: "Z",
      decimalNumbers: true,
    });
    pools.set(url, pool);
  }
  return pool;
}

export function schedulerReadConfigured(): boolean {
  return !!process.env[READ_ENV]?.trim();
}

export function schedulerServiceConfigured(): boolean {
  return !!process.env[SERVICE_ENV]?.trim();
}

/** The read-only login. Null when SCHEDULER_DATABASE_URL is not set. */
export function schedulerReadPool(): mysql.Pool | null {
  return poolFor(READ_ENV);
}

/** The module's write login. Null when SCHEDULER_SERVICE_DATABASE_URL is not set. */
export function schedulerServicePool(): mysql.Pool | null {
  return poolFor(SERVICE_ENV);
}

export async function closeSchedulerPools(): Promise<void> {
  await Promise.all([...pools.values()].map((p) => p.end()));
  pools.clear();
}
