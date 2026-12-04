import "server-only";
import sql from "mssql";
import { TOTALETO_DATABASE, TOTALETO_SERVER } from "@/lib/totaleto-connection";
import type { LoginLevel } from "./access";
import type { BuiltQuery } from "./tools";

// Runs a statement against Total ETO for an AI tool call.
//
// Separate from lib/totaleto-connection.ts on purpose. That module is this app's own
// connection, under one account, for the refresh jobs. These pools use dedicated
// read-only logins, one per access level, so that what a person can read through Claude
// is decided by SQL Server and not only by this code:
//
//   TOTALETO_AI_USER / TOTALETO_AI_PASSWORD
//       The full read-only login (today's TETO_ReadOnly). Required.
//   TOTALETO_AI_RESTRICTED_USER / TOTALETO_AI_RESTRICTED_PASSWORD
//       A read-only login that SQL Server denies sales price, margin and customer
//       invoicing (tools/totaleto/sql/restricted-login.sql). Optional; see access.ts
//       for what changes when it is set.
//   TOTALETO_AI_DOMAIN
//       Set only if the logins are domain accounts. Unset = SQL Server logins.
//
// The server and database names come from lib/totaleto-connection.ts so there is one
// place to change when Total ETO moves host.

export class TotalEtoAiNotConfiguredError extends Error {
  constructor() {
    super("The Total ETO login for AI tools is not configured on this server (TOTALETO_AI_USER / TOTALETO_AI_PASSWORD).");
    this.name = "TotalEtoAiNotConfiguredError";
  }
}

export const ROW_CAP = 1000;
const REQUEST_TIMEOUT_MS = 60_000;

export function restrictedLoginConfigured(): boolean {
  return Boolean(process.env.TOTALETO_AI_RESTRICTED_USER && process.env.TOTALETO_AI_RESTRICTED_PASSWORD);
}

function credentials(level: LoginLevel): { user: string; password: string } {
  const user = level === "restricted" ? process.env.TOTALETO_AI_RESTRICTED_USER : process.env.TOTALETO_AI_USER;
  const password = level === "restricted" ? process.env.TOTALETO_AI_RESTRICTED_PASSWORD : process.env.TOTALETO_AI_PASSWORD;
  if (!user || !password) throw new TotalEtoAiNotConfiguredError();
  return { user, password };
}

type Pools = Partial<Record<LoginLevel, Promise<sql.ConnectionPool>>>;
const g = globalThis as unknown as { __totalEtoAiPools?: Pools };
const pools: Pools = (g.__totalEtoAiPools ??= {});

async function poolFor(level: LoginLevel): Promise<sql.ConnectionPool> {
  const existing = pools[level];
  if (existing) {
    try {
      const pool = await existing;
      if (pool.connected) return pool;
    } catch {
      // fall through and rebuild
    }
    delete pools[level];
  }
  const { user, password } = credentials(level);
  const opening = new sql.ConnectionPool({
    server: TOTALETO_SERVER,
    database: TOTALETO_DATABASE,
    user,
    password,
    domain: process.env.TOTALETO_AI_DOMAIN || undefined,
    port: 1433,
    // Encrypted on the wire with SQL Server's own certificate, as the extension this
    // replaces did. It does not prove the server's identity; inside the SDC network
    // that is the accepted trade.
    options: { encrypt: true, trustServerCertificate: true },
    connectionTimeout: 15_000,
    requestTimeout: REQUEST_TIMEOUT_MS,
    pool: { max: 4, min: 0, idleTimeoutMillis: 30_000 },
  }).connect();
  pools[level] = opening;
  opening.catch(() => {
    if (pools[level] === opening) delete pools[level];
  });
  return opening;
}

export type QueryResult = { rows: Record<string, unknown>[]; rowCount: number; truncated: boolean };

/**
 * Runs one statement under the given login, inside a transaction that is ALWAYS rolled
 * back. SQL Server has no read-only transaction mode, so the rollback is what guarantees
 * nothing persists even if a write somehow got this far; the login being SELECT-only is
 * the first line, this is the second.
 */
export async function runTotalEtoAiQuery(level: LoginLevel, query: BuiltQuery): Promise<QueryResult> {
  const pool = await poolFor(level);
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const request = new sql.Request(transaction);
    for (const input of query.inputs) {
      if (input.type === "int") request.input(input.name, sql.Int, input.value);
      else request.input(input.name, sql.NVarChar, input.value);
    }
    const result = await request.query(query.sql);
    const all = (result.recordset ?? []) as Record<string, unknown>[];
    return { rows: all.slice(0, ROW_CAP), rowCount: all.length, truncated: all.length > ROW_CAP };
  } finally {
    await transaction.rollback().catch(() => {});
  }
}

/** A database error, reduced to what is safe and useful to show the person asking. */
export function describeQueryFailure(error: unknown): string {
  const e = error as { code?: unknown; number?: unknown; message?: unknown } | null;
  // 229/230: SQL Server refused the object or column. For the restricted login that is
  // the restriction working, so say so plainly instead of quoting a permissions error.
  if (e?.number === 229 || e?.number === 230) {
    return "Total ETO refused part of this query: it reads data your role is not permitted to see (sales price, margin or customer invoicing).";
  }
  if (e?.code === "ELOGIN") return "Total ETO rejected the login this service uses. An administrator needs to check its credentials.";
  if (e?.code === "ETIMEOUT") return "Total ETO did not answer in time. Try a narrower question.";
  if (e?.code === "EREQUEST" && typeof e.message === "string") return `Total ETO could not run the query: ${e.message}`;
  return "Total ETO could not be reached. Try again shortly.";
}
