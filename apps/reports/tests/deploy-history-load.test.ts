// The deploy history's tables and its load, against a real Postgres engine (PGlite, in-process).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { deployRow, loadDeploys, loadSummary } from "../scripts/deploy-history-lib.mjs";

const warehouseSql = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../../tools/data-warehouse/sql/${name}`, import.meta.url)), "utf8");

let db: PGlite;
const query = (sql: string, params?: unknown[]) => db.query<Record<string, unknown>>(sql, params);

const A = "a".repeat(40);
const B = "b".repeat(40);
const deploy = (startedAt: string, extra: Record<string, unknown> = {}) => ({
  v: 1,
  startedAt,
  finishedAt: new Date(new Date(startedAt).getTime() + 90_000).toISOString(),
  durationMs: 90_000,
  before: A,
  target: B,
  after: B,
  outcome: "ok",
  error: null,
  filesChanged: 12,
  filesSkipped: 1,
  steps: [{ step: "Build Reports", ok: true }],
  restarted: ["sdc-reports"],
  pullRequests: [
    { number: 340, title: "Copy Total ETO hourly", author: "Ann", mergedAt: "2026-12-03T16:52:24.000Z", commit: B },
    { number: 341, title: "Group by State", author: "Bea", mergedAt: "2026-12-03T14:36:48.000Z", commit: A },
  ],
  otherCommits: [],
  ...extra,
});

before(async () => {
  db = new PGlite();
  // 10_deploy_history.sql runs after the scripts that make this schema and this role.
  await db.exec(`CREATE SCHEMA integration; CREATE ROLE reports_app LOGIN;`);
  await db.exec(warehouseSql("10_deploy_history.sql"));
});

test("the tables script can be run again", async () => {
  await db.exec(warehouseSql("10_deploy_history.sql"));
});

test("deploys are added once, with their pull requests in order", async () => {
  const first = deploy("2026-12-03T15:00:00.000Z");
  const failed = deploy("2026-12-03T16:00:00.000Z", {
    outcome: "failed",
    error: "git reset failed",
    after: A,
    pullRequests: [],
  });
  assert.deepEqual(await loadDeploys(query, [first, failed]), { loaded: 2, already: 0, skipped: 0 });

  const rows = (
    await query(
      `SELECT d.outcome, d.error_message, d.duration_ms, d.files_changed, d.steps, d.restarted, d.is_approximate,
              (SELECT array_agg(p.pull_request_number ORDER BY p.position)
                 FROM integration.deploy_pull_request p WHERE p.deploy_id = d.deploy_id) AS prs
         FROM integration.deploy d ORDER BY d.started_at`,
    )
  ).rows;
  assert.deepEqual(rows[0], {
    outcome: "ok",
    error_message: null,
    duration_ms: 90_000,
    files_changed: 12,
    steps: [{ step: "Build Reports", ok: true }],
    restarted: ["sdc-reports"],
    is_approximate: false,
    prs: [340, 341],
  });
  assert.equal(rows[1]!.outcome, "failed");
  assert.equal(rows[1]!.error_message, "git reset failed");
  assert.equal(rows[1]!.prs, null);

  // The whole file is offered every time; only what is new goes in.
  const third = deploy("2026-12-03T17:00:00.000Z");
  const again = await loadDeploys(query, [first, failed, third, { not: "a record" }, null]);
  assert.deepEqual(again, { loaded: 1, already: 2, skipped: 2 });
  assert.equal(
    loadSummary(again),
    "Deploy history in the database: 1 added, 2 already there, 2 lines not a deploy record.",
  );
  assert.equal(Number((await query(`SELECT count(*) AS n FROM integration.deploy`)).rows[0]!.n), 3);
});

test("a deploy worked out later from git history is stored as approximate", async () => {
  const at = "2026-10-04T12:00:00.000Z";
  const old = deploy(at, { approximate: true, finishedAt: at, steps: [], restarted: [] });
  assert.deepEqual(await loadDeploys(query, [old]), { loaded: 1, already: 0, skipped: 0 });
  const { rows } = await query(`SELECT is_approximate, duration_ms FROM integration.deploy WHERE started_at = $1`, [
    at,
  ]);
  assert.deepEqual(rows, [{ is_approximate: true, duration_ms: 0 }]);
  // Only true is approximate: anything else in the file is a deploy recorded as it happened.
  assert.equal(deployRow(deploy(at, { approximate: "yes" }))!.values.at(-1), false);
});

test("a deploy that cannot be stored leaves nothing behind, and the load says so", async () => {
  const before = Number((await query(`SELECT count(*) AS n FROM integration.deploy`)).rows[0]!.n);
  // A title the table refuses (NOT NULL is satisfied by deployRow, so break it at the database).
  await db.exec(`ALTER TABLE integration.deploy_pull_request ADD CONSTRAINT test_only CHECK (title <> 'refuse me')`);
  try {
    const bad = deploy("2026-12-03T18:00:00.000Z", {
      pullRequests: [{ number: 1, title: "refuse me", author: "Ann", mergedAt: null, commit: null }],
    });
    await assert.rejects(() => loadDeploys(query, [bad]), /test_only/);
    assert.equal(Number((await query(`SELECT count(*) AS n FROM integration.deploy`)).rows[0]!.n), before);
  } finally {
    await db.exec(`ALTER TABLE integration.deploy_pull_request DROP CONSTRAINT test_only`);
  }
});

test("a line is a deploy record only with its times and a known outcome", () => {
  assert.equal(deployRow(deploy("2026-12-03T15:00:00.000Z", { startedAt: "not a time" })), null);
  assert.equal(deployRow(deploy("2026-12-03T15:00:00.000Z", { outcome: "great" })), null);
  assert.equal(deployRow(deploy("2026-12-03T15:00:00.000Z", { finishedAt: null })), null);
  const row = deployRow(
    deploy("2026-12-03T15:00:00.000Z", {
      steps: "oops",
      filesChanged: -3,
      pullRequests: [
        { number: 7, title: "", author: null },
        { number: 7, title: "again", author: "x" },
        { number: 0, title: "no" },
        "junk",
      ],
    }),
  );
  assert.equal(row?.values[10], "[]", "steps that are not a list are stored as none");
  assert.equal(row?.values[8], 0);
  assert.deepEqual(row?.pullRequests, [
    { number: 7, title: "Pull request 7", author: "unknown", mergedAt: null, commit: null },
  ]);
});

test("the recorder's login can add and read deploys, and nothing else", async () => {
  // The grants 05_access.sql gives deploy_recorder, in a database where the tables exist.
  const access = warehouseSql("05_access.sql");
  const block = access.slice(access.indexOf("-- deploy_recorder:"));
  await db.exec(block.replace(/GRANT CONNECT ON DATABASE[^;]+;/, ""));
  await db.exec(`CREATE TABLE integration.batch (batch_id int)`);
  await db.exec(`SET ROLE deploy_recorder`);
  try {
    assert.deepEqual(await loadDeploys(query, [deploy("2026-12-03T19:00:00.000Z")]), {
      loaded: 1,
      already: 0,
      skipped: 0,
    });
    await assert.rejects(() => query(`UPDATE integration.deploy SET outcome = 'ok'`), /permission denied/);
    await assert.rejects(() => query(`DELETE FROM integration.deploy_pull_request`), /permission denied/);
    await assert.rejects(() => query(`SELECT * FROM integration.batch`), /permission denied/);
  } finally {
    await db.exec(`RESET ROLE`);
  }
});
