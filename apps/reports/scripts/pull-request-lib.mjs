// Records every pull request merged to master, and its size, in the DataWarehouse
// (integration.pull_request; tools/data-warehouse/sql/11_pull_request.sql). The Version History
// page's summary by developer reads it.
//
// It only ever adds rows, and a pull request already there is left as it is, so it can be run
// any number of times: one that was missed is picked up by the next run.
//
// No git and no database driver here: the caller passes what they answer. See
// load-deploy-history.mjs.

// A dependency update rewrites these by the thousand. Counting them would make the person who
// pressed Merge on an automatic update look like the busiest developer in the company.
const LOCK_FILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/;

/**
 * Lines added and deleted and files touched, from `git diff --numstat`. A line of that output
 * is "added<TAB>deleted<TAB>path"; a binary file has "-" for both and counts as a file with no
 * lines. Lock files are left out altogether.
 */
export function sizeFromNumstat(text) {
  const size = { added: 0, deleted: 0, files: 0 };
  for (const line of String(text ?? "").split("\n")) {
    const [added, deleted, ...rest] = line.split("\t");
    const file = rest.join("\t").trim();
    if (!file || LOCK_FILE.test(file)) continue;
    size.files++;
    if (/^\d+$/.test(added)) size.added += Number(added);
    if (/^\d+$/.test(deleted)) size.deleted += Number(deleted);
  }
  return size;
}

/** When the newest pull request already recorded was merged, or null when there are none. */
export async function newestRecorded(query) {
  const { rows } = await query(`SELECT max(merged_at) AS at FROM integration.pull_request`);
  return rows[0]?.at ? new Date(rows[0].at) : null;
}

/**
 * Adds each pull request that is not yet recorded. `pullRequests` is what readLog gives
 * (scripts/deploy-record.js): { number, title, author, mergedAt, commit }. `sizeOf(commit)`
 * returns sizeFromNumstat's answer for it, or null when git cannot say; such a pull request is
 * left for the next run, not stored with a size of nothing.
 */
export async function loadPullRequests(query, pullRequests, sizeOf) {
  const { rows } = await query(`SELECT pull_request_number AS number FROM integration.pull_request`);
  const have = new Set(rows.map((r) => Number(r.number)));
  const result = { loaded: 0, already: 0, skipped: 0 };
  for (const pr of pullRequests) {
    const mergedAt = typeof pr?.mergedAt === "string" ? new Date(pr.mergedAt) : null;
    if (!Number.isInteger(pr?.number) || pr.number < 1 || !mergedAt || Number.isNaN(mergedAt.getTime())) {
      result.skipped++;
      continue;
    }
    if (have.has(pr.number)) {
      result.already++;
      continue;
    }
    const size = typeof pr.commit === "string" ? sizeOf(pr.commit) : null;
    if (!size) {
      result.skipped++;
      continue;
    }
    await query(
      `INSERT INTO integration.pull_request
         (pull_request_number, title, author, merged_at, merge_commit, lines_added, lines_deleted, files_changed)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (pull_request_number) DO NOTHING`,
      [
        pr.number,
        String(pr.title ?? "").trim() || `Pull request ${pr.number}`,
        String(pr.author ?? "").trim() || "unknown",
        mergedAt.toISOString(),
        pr.commit,
        size.added,
        size.deleted,
        size.files,
      ],
    );
    have.add(pr.number);
    result.loaded++;
  }
  return result;
}

/** One sentence for the updater's log. */
export function pullRequestSummary({ loaded, already, skipped }) {
  const parts = [`${loaded} added`, `${already} already there`];
  if (skipped) parts.push(`${skipped} left for next time`);
  return `Pull requests in the database: ${parts.join(", ")}.`;
}
