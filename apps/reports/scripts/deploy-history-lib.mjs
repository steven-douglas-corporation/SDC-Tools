// Copies the server updater's deploy records into the DataWarehouse.
//
// The updater writes each deploy to a file first (scripts/deploy-record.js at the repository
// root), so a deploy is recorded whether or not a database is up. This puts the lines that are
// not yet in integration.deploy there (tools/data-warehouse/sql/10_deploy_history.sql). It only
// ever adds rows, and a deploy already there is left as it is, so it can be run any number of
// times: a load that was missed is made up by the next one.
//
// No database driver is imported here: the caller passes `query`, which runs one statement on
// ONE connection. load-deploy-history.mjs passes a pg client; the tests pass an in-process Postgres.

const OUTCOMES = new Set(["ok", "partial", "failed"]);

const time = (value) => {
  const at = typeof value === "string" ? new Date(value) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
};
const text = (value) => (typeof value === "string" && value.trim() ? value : null);
const count = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);
const list = (value) => JSON.stringify(Array.isArray(value) ? value : []);

/** The row for one line of the file, or null when the line is not a deploy record. */
export function deployRow(deploy) {
  const startedAt = time(deploy?.startedAt);
  const finishedAt = time(deploy?.finishedAt);
  if (!startedAt || !finishedAt || !OUTCOMES.has(deploy.outcome)) return null;
  const seen = new Set();
  const pullRequests = [];
  for (const pr of Array.isArray(deploy.pullRequests) ? deploy.pullRequests : []) {
    if (!Number.isInteger(pr?.number) || pr.number < 1 || seen.has(pr.number)) continue;
    seen.add(pr.number);
    pullRequests.push({
      number: pr.number,
      title: text(pr.title) ?? `Pull request ${pr.number}`,
      author: text(pr.author) ?? "unknown",
      mergedAt: time(pr.mergedAt),
      commit: text(pr.commit),
    });
  }
  return {
    startedAt,
    values: [
      startedAt.toISOString(),
      finishedAt.toISOString(),
      Math.max(0, finishedAt.getTime() - startedAt.getTime()),
      text(deploy.before),
      text(deploy.target),
      text(deploy.after),
      deploy.outcome,
      text(deploy.error),
      count(deploy.filesChanged),
      count(deploy.filesSkipped),
      list(deploy.steps),
      list(deploy.restarted),
      list(deploy.otherCommits),
      // Worked out later from git history (backfill-deploy-history.mjs), not recorded at the time.
      deploy.approximate === true,
    ],
    pullRequests,
  };
}

/**
 * Adds every deploy that is not yet in the database. Each deploy and its pull requests go in
 * together or not at all. Returns how many were added, were already there, and were not records.
 */
export async function loadDeploys(query, deploys) {
  const { rows } = await query(`SELECT started_at FROM integration.deploy`);
  const have = new Set(rows.map((r) => new Date(r.started_at).getTime()));
  const result = { loaded: 0, already: 0, skipped: 0 };
  for (const deploy of deploys) {
    const row = deployRow(deploy);
    if (!row) {
      result.skipped++;
      continue;
    }
    if (have.has(row.startedAt.getTime())) {
      result.already++;
      continue;
    }
    await query("BEGIN");
    try {
      const added = await query(
        `INSERT INTO integration.deploy
           (started_at, finished_at, duration_ms, before_commit, target_commit, after_commit, outcome,
            error_message, files_changed, files_skipped, steps, restarted, other_commits, is_approximate)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb, $14)
         RETURNING deploy_id`,
        row.values,
      );
      const deployId = added.rows[0].deploy_id;
      for (const [index, pr] of row.pullRequests.entries()) {
        await query(
          `INSERT INTO integration.deploy_pull_request
             (deploy_id, pull_request_number, position, title, author, merged_at, merge_commit)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [deployId, pr.number, index + 1, pr.title, pr.author, pr.mergedAt?.toISOString() ?? null, pr.commit],
        );
      }
      await query("COMMIT");
    } catch (e) {
      await query("ROLLBACK").catch(() => undefined);
      throw e;
    }
    have.add(row.startedAt.getTime());
    result.loaded++;
  }
  return result;
}

/** One sentence for the updater's log. */
export function loadSummary({ loaded, already, skipped }) {
  const parts = [`${loaded} added`, `${already} already there`];
  if (skipped) parts.push(`${skipped} line${skipped === 1 ? "" : "s"} not a deploy record`);
  return `Deploy history in the database: ${parts.join(", ")}.`;
}
