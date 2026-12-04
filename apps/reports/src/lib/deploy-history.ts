import "server-only";

import { warehouseSnapshot } from "@/lib/data-warehouse";
import { shapeDeploys, type Deploy, type DeployPullRequestRow, type DeployRow } from "@/lib/deploy-history-shape";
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

export async function readDeployHistory(limit: number): Promise<DeployHistory> {
  return warehouseSnapshot(async (q) => {
    const rows = await q<DeployRow>(
      `SELECT deploy_id AS "deployId", started_at AS "startedAt", duration_ms AS "durationMs",
              before_commit AS "beforeCommit", target_commit AS "targetCommit", after_commit AS "afterCommit",
              outcome, error_message AS "errorMessage", steps, restarted, other_commits AS "otherCommits",
              is_approximate AS "isApproximate"
         FROM integration.deploy
        ORDER BY started_at DESC
        LIMIT $1`,
      [limit],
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
    const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM integration.deploy`);
    return { deploys: shapeDeploys(rows, pullRequests), total };
  });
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
        `SELECT author, merged_at AS "mergedAt", lines_added + lines_deleted AS lines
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
