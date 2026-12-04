// One-off: adds the deploys made before the server updater began recording them to the
// DataWarehouse (integration.deploy), marked approximate. See deploy-backfill-lib.mjs for where
// they come from and what is not known about them.
//
//   node scripts/backfill-deploy-history.mjs            from apps/reports: lists what it would add
//   node scripts/backfill-deploy-history.mjs --write    adds them
//
// Run it in the production folder on the server: it reads that folder's own git log, which no
// other copy of the repository has (--repo <folder> reads another folder's, for a look from a
// second copy). Git drops entries from that log after about 90 days, so this is worth running
// soon after it is merged. It adds only what is missing, so running it twice does no harm.
//
// --write needs DEPLOY_HISTORY_DATABASE_URL in .env, as load-deploy-history.mjs does.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import pg from "pg";
import { deploysFromHeadLog } from "./deploy-backfill-lib.mjs";
import { loadDeploys, loadSummary } from "./deploy-history-lib.mjs";

const appDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ownRepoDir = path.dirname(path.dirname(appDir));
const repoArg = process.argv.indexOf("--repo");
const repoDir = repoArg > 0 && process.argv[repoArg + 1] ? path.resolve(process.argv[repoArg + 1]) : ownRepoDir;
dotenv.config({ path: path.join(repoDir, "apps", "reports", ".env"), quiet: true });

const { changesBetween, readDeploys } = createRequire(import.meta.url)(
  path.join(ownRepoDir, "scripts", "deploy-record.js"),
);

const git = (args) =>
  execFileSync("git", args, {
    cwd: repoDir,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
const works = (args) => {
  try {
    git(args);
    return true;
  } catch {
    return false;
  }
};

const WHEN = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  dateStyle: "medium",
  timeStyle: "short",
});
const when = (iso) => WHEN.format(new Date(iso));

async function main() {
  const write = process.argv.includes("--write");
  // The updater's own records take over from the first one it wrote.
  const recorded = readDeploys(repoDir)
    .map((d) => new Date(d.startedAt).getTime())
    .filter((at) => !Number.isNaN(at));
  if (recorded.length === 0) {
    console.log(
      "Nothing done: the updater has not recorded a deploy in this folder yet, so there is no telling where its records begin.",
    );
    return;
  }
  const before = new Date(Math.min(...recorded));
  const headLog = readFileSync(path.resolve(repoDir, git(["rev-parse", "--git-path", "logs/HEAD"]).trim()), "utf8");

  const deploys = deploysFromHeadLog(headLog, {
    before,
    onMaster: (commit) => works(["merge-base", "--is-ancestor", commit, "origin/master"]),
    forkPoint: (from, to) => {
      try {
        return git(["merge-base", from, to]).trim() || null;
      } catch {
        return null;
      }
    },
    changes: (from, to) => changesBetween(git, from, to),
    filesChanged: (from, to) => {
      try {
        return git(["diff", "--name-only", from, to]).split("\n").filter(Boolean).length;
      } catch {
        return 0;
      }
    },
  });

  if (deploys.length === 0) {
    console.log(`No deploys found in this folder's git log from before ${when(before)}.`);
    return;
  }
  const pullRequests = new Set(deploys.flatMap((d) => d.pullRequests.map((pr) => pr.number)));
  console.log(
    `${deploys.length} deploys found, ${when(deploys[0].startedAt)} to ${when(deploys.at(-1).startedAt)}, carrying ${pullRequests.size} pull requests.`,
  );
  if (!write) {
    for (const d of deploys) {
      const carried =
        d.pullRequests.map((pr) => `#${pr.number}`).join(" ") || `${d.otherCommits.length} without a pull request`;
      console.log(`  ${when(d.startedAt)}  ${d.after.slice(0, 7)}  ${carried}`);
    }
    console.log("Nothing was written. Run again with --write to add them.");
    return;
  }
  const url = process.env.DEPLOY_HISTORY_DATABASE_URL?.trim();
  if (!url) throw new Error("DEPLOY_HISTORY_DATABASE_URL is not set");
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000, statement_timeout: 30_000 });
  await client.connect();
  try {
    console.log(loadSummary(await loadDeploys((sql, params) => client.query(sql, params), deploys)));
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  // The code and the first line only: nothing from the connection string.
  console.log(`Back-load failed: ${e?.code ? `${e.code} ` : ""}${String(e?.message ?? e).split(/\r?\n/)[0]}`);
  process.exitCode = 1;
});
