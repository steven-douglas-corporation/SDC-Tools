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
import { loadDeploys, loadSummary } from "./deploy-history-lib.mjs";

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoDir = path.dirname(path.dirname(appDir));
dotenv.config({ path: path.join(appDir, ".env"), quiet: true });

const { readDeploys } = createRequire(import.meta.url)(path.join(repoDir, "scripts", "deploy-record.js"));

const UNDEFINED_TABLE = "42P01";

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
    console.log(loadSummary(await loadDeploys((sql, params) => client.query(sql, params), deploys)));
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
