// Copies the deploy records the server updater has written to deploy-history\deploys.jsonl
// into the DataWarehouse (integration.deploy). See deploy-history-lib.mjs.
//
//   node scripts/load-deploy-history.mjs      from apps/reports
//
// The updater runs this after every deploy. It can be run by hand at any time: it adds only
// what is missing.
//
// Needs DEPLOY_HISTORY_DATABASE_URL in .env: a postgres:// connection string for the
// deploy_recorder login (tools/data-warehouse/sql/05_access.sql), which can add rows to the two
// deploy tables and nothing else. Unset = nothing is loaded, and that is not an error: the file
// keeps every deploy until the setting is there.
//
// Prints one line. Exit code is non-zero only when a load was tried and failed.

import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";
import { execFileSync } from "node:child_process";
import { loadDeploys, loadSummary } from "./deploy-history-lib.mjs";
import { loadPullRequests, newestRecorded, pullRequestSummary, sizeFromNumstat } from "./pull-request-lib.mjs";

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoDir = path.dirname(path.dirname(appDir));
dotenv.config({ path: path.join(appDir, ".env"), quiet: true });

const { LOG_FORMAT, readDeploys, readLog } = createRequire(import.meta.url)(
  path.join(repoDir, "scripts", "deploy-record.js"),
);

const UNDEFINED_TABLE = "42P01";

const git = (args) =>
  execFileSync("git", args, {
    cwd: repoDir,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

/**
 * Records the pull requests on master that are not in integration.pull_request yet, with their
 * sizes. The first run reads the whole history; after that, only what merged in the week
 * before the newest one recorded, which covers any run that was missed. Its own step, with its
 * own line: a problem here must not make the deploy load above look as if it failed.
 */
async function loadPullRequestSizes(query) {
  try {
    const newest = await newestRecorded(query);
    const range = ["log", "--first-parent", "--reverse", `--format=${LOG_FORMAT}`];
    if (newest) range.push(`--since=${new Date(newest.getTime() - 7 * 86_400_000).toISOString()}`);
    const authorOf = (commit) => {
      try {
        return git(["log", "-1", "--format=%an", commit]).trim() || null;
      } catch {
        return null;
      }
    };
    const { pullRequests } = readLog(git([...range, "origin/master"]), authorOf);
    const sizeOf = (commit) => {
      try {
        return sizeFromNumstat(git(["diff", "--numstat", `${commit}^1`, commit]));
      } catch {
        return null;
      }
    };
    console.log(pullRequestSummary(await loadPullRequests(query, pullRequests, sizeOf)));
  } catch (e) {
    const why =
      e?.code === UNDEFINED_TABLE
        ? "its table is not in the database yet (tools/data-warehouse/sql/11_pull_request.sql)"
        : `${e?.code ? `${e.code} ` : ""}${String(e?.message ?? e).split(/\r?\n/)[0]}`;
    console.log(`Pull requests not loaded into the database: ${why}.`);
  }
}

async function main() {
  const url = process.env.DEPLOY_HISTORY_DATABASE_URL?.trim();
  if (!url) {
    console.log("Deploy history not loaded into the database: DEPLOY_HISTORY_DATABASE_URL is not set.");
    return;
  }
  const deploys = readDeploys(repoDir);
  if (deploys.length === 0) {
    console.log("Deploy history: no deploys recorded yet.");
    return;
  }
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000, statement_timeout: 30_000 });
  await client.connect();
  try {
    const query = (sql, params) => client.query(sql, params);
    console.log(loadSummary(await loadDeploys(query, deploys)));
    await loadPullRequestSizes(query);
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  // The code and the first line only: enough to act on, and nothing from the connection string.
  const why =
    e?.code === UNDEFINED_TABLE
      ? "the deploy tables are not in the database yet (tools/data-warehouse/sql/10_deploy_history.sql)"
      : `${e?.code ? `${e.code} ` : ""}${String(e?.message ?? e).split(/\r?\n/)[0]}`;
  console.log(`Deploy history NOT loaded into the database: ${why}. The file still has every deploy.`);
  process.exitCode = 1;
});
