import "server-only";

import { warehouseSnapshot } from "@/lib/data-warehouse";
import {
  shapeDeploys,
  type Deploy,
  type DeployPullRequestRow,
  type DeployRow,
  type PullRequestSize,
} from "@/lib/deploy-history-shape";
import type { PullRequestRow } from "@/lib/developer-activity-shape";

// Reads the deploy history from the DataWarehouse: what the server updater deployed and when
// (tools/data-warehouse/sql/10_deploy_history.sql; docs/RUNBOOK.md, "Deploy history"). Read
// with the app's read-only warehouse login. Nothing in this app writes these tables: the
// updater's own login does, after each deploy.

export interface DeployHistory {
  /** The latest deploys, newest first. */
  deploys: Deploy[];
  /** How many there are in all. */
  total: number;
}

const UNDEFINED_TABLE = "42P01";
const UNDEFINED_SCHEMA = "3F000";

/** True when the error says the deploy tables are not in the warehouse yet. */
export function deployTablesMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === UNDEFINED_TABLE || code === UNDEFINED_SCHEMA;
}

/**
 * The latest deploys. With `only`, a list of pull request numbers, just the deploys that carried
 * at least one of them (an empty list is no deploys at all): what a click on the summary grid
 * asks for.
 */
export async function readDeployHistory(limit: number, only?: number[]): Promise<DeployHistory> {
  return warehouseSnapshot(async (q) => {
    // One WHERE for the rows and the count, so "3 updates" is always about the same set.
    const where = only
      ? `WHERE deploy_id IN (SELECT deploy_id FROM integration.deploy_pull_request
                              WHERE pull_request_number = ANY($1::int[]))`
      : "";
    const args: unknown[] = only ? [only] : [];
    const rows = await q<DeployRow>(
      `SELECT deploy_id AS "deployId", started_at AS "startedAt", duration_ms AS "durationMs",
              before_commit AS "beforeCommit", target_commit AS "targetCommit", after_commit AS "afterCommit",
              outcome, error_message AS "errorMessage", steps, restarted, other_commits AS "otherCommits",
              is_approximate AS "isApproximate"
         FROM integration.deploy
        ${where}
        ORDER BY started_at DESC
        LIMIT $${args.length + 1}`,
      [...args, limit],
    );
    const pullRequests = rows.length
      ? await q<DeployPullRequestRow>(
          `SELECT deploy_id AS "deployId", pull_request_number AS number, title, author
             FROM integration.deploy_pull_request
            WHERE deploy_id = ANY($1::bigint[])
            ORDER BY deploy_id, position`,
          [rows.map((r) => r.deployId)],
        )
      : [];
    const [{ total }] = await q<{ total: number }>(
      `SELECT count(*)::int AS total FROM integration.deploy ${where}`,
      args,
    );
    return { deploys: shapeDeploys(rows, pullRequests), total };
  });
}

/**
 * How large each of these pull requests was, by its number (integration.pull_request). One the
 * table does not have is simply not in the answer. Null when the table is not in the warehouse
 * yet, so the page can leave sizes out without failing.
 */
export async function readPullRequestSizes(numbers: number[]): Promise<Map<number, PullRequestSize> | null> {
  if (numbers.length === 0) return new Map();
  try {
    const rows = await warehouseSnapshot((q) =>
      q<{ number: number; added: number; deleted: number; files: number }>(
        `SELECT pull_request_number AS number, lines_added AS added, lines_deleted AS deleted,
                files_changed AS files
           FROM integration.pull_request
          WHERE pull_request_number = ANY($1::int[])`,
        [numbers],
      ),
    );
    return new Map(
      rows.map((r) => [
        Number(r.number),
        { added: Number(r.added), deleted: Number(r.deleted), files: Number(r.files) },
      ]),
    );
  } catch (err) {
    if (deployTablesMissing(err)) return null;
    throw err;
  }
}

/**
 * Every pull request merged to master in the last year: who wrote it, when, and how many lines
 * it changed (integration.pull_request, 11_pull_request.sql). Null when that table is not in
 * the warehouse yet, so the page can leave its summary out without failing.
 */
export async function readPullRequests(): Promise<PullRequestRow[] | null> {
  try {
    return await warehouseSnapshot((q) =>
      q<PullRequestRow>(
        `SELECT pull_request_number AS number, author, merged_at AS "mergedAt",
                lines_added + lines_deleted AS lines
           FROM integration.pull_request
          WHERE merged_at >= now() - interval '1 year'
          ORDER BY merged_at`,
      ),
    );
  } catch (err) {
    if (deployTablesMissing(err)) return null;
    throw err;
  }
}
