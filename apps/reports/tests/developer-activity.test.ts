// The Version History page's summary by developer: the grid (src/lib/developer-activity-shape.ts)
// and the load that feeds it (scripts/pull-request-lib.mjs), against a real Postgres engine
// (PGlite, in-process).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import {
  MAX_PERIODS,
  SHADES,
  activityGrid,
  canonicalNames,
  periodStart,
  pick,
  ROWS,
  shadeOf,
  type PullRequestRow,
} from "../src/lib/developer-activity-shape";
import { loadPullRequests, newestRecorded, pullRequestSummary, sizeFromNumstat } from "../scripts/pull-request-lib.mjs";

const pr = (author: string, mergedAt: string, lines = 10): PullRequestRow => ({ author, mergedAt, lines });
// Thursday 3 December 2026, mid-afternoon at SDC.
const NOW = new Date("2026-12-03T20:00:00Z");
const day = (d: Date) => d.toISOString().slice(0, 10);

test("a week starts on Monday and a month on the 1st, by SDC's calendar", () => {
  assert.equal(day(periodStart(NOW, "week")), "2026-11-30");
  assert.equal(day(periodStart(NOW, "month")), "2026-12-01");
  // 9 PM Sunday at SDC is already Monday in UTC. It belongs to the week that is ending.
  const sundayNight = new Date("2026-11-30T02:00:00Z");
  assert.equal(day(periodStart(sundayNight, "week")), "2026-11-23");
  assert.equal(day(periodStart(sundayNight, "month")), "2026-11-01");
  // A Monday is the start of its own week.
  assert.equal(day(periodStart(new Date("2026-11-30T15:00:00Z"), "week")), "2026-11-30");
});

test("the grid counts pull requests and lines per developer per week", () => {
  const grid = activityGrid(
    [
      pr("Bea", "2026-11-17T15:00:00Z", 40),
      pr("Ann", "2026-11-18T15:00:00Z", 5),
      pr("Ann", "2026-12-01T15:00:00Z", 100),
      pr("Cy", "2026-12-02T15:00:00Z", 1),
      pr("Ann", "2026-12-02T16:00:00Z", 20),
    ],
    "week",
    NOW,
  );
  assert.deepEqual(
    grid.periods.map((p) => [p.key, p.label]),
    [
      ["2026-11-16", "Nov 16"],
      ["2026-11-23", "Nov 23"],
      ["2026-11-30", "Nov 30"],
    ],
    "from the first week with anything to this one, the empty week between included",
  );
  assert.equal(grid.periods[0]!.title, "Week of November 16, 2026");
  assert.deepEqual(
    grid.developers.map((d) => d.name),
    ["Ann", "Bea", "Cy"],
    "by name, so a row stays put whichever count is shown",
  );
  const ann = grid.developers[0]!;
  assert.deepEqual(ann.cells, [
    { prs: 1, lines: 5 },
    { prs: 0, lines: 0 },
    { prs: 2, lines: 120 },
  ]);
  assert.deepEqual(ann.total, { prs: 3, lines: 125 });
  assert.deepEqual(grid.totals[2], { prs: 3, lines: 121 });
  assert.deepEqual(grid.max, { prs: 2, lines: 120 });
});

test("one person under several git names is one row", () => {
  const names = canonicalNames(["Ann Example", "aexample", "Ann", "ann example", "Bea", "bea", "dependabot[bot]"]);
  assert.equal(names.get("aexample"), "Ann Example", "first initial and last name");
  assert.equal(names.get("Ann"), "Ann Example", "the first name alone");
  assert.equal(names.get("ann example"), "Ann Example", "capitals do not make a second person");
  assert.equal(names.get("Bea"), "Bea", "no full name to fold into");
  assert.equal(names.get("bea"), "bea", "and two short names are not guessed to be one");
  assert.equal(names.get("dependabot[bot]"), "dependabot[bot]");

  // Two people a short name could be: it stays apart, and nobody is given another's work.
  const two = canonicalNames(["Ann Example", "Ann Other", "Ann", "aexample"]);
  assert.equal(two.get("Ann"), "Ann");
  assert.equal(two.get("aexample"), "Ann Example");

  const grid = activityGrid(
    [
      pr("Ann Example", "2026-12-01T15:00:00Z", 5),
      pr("aexample", "2026-12-02T15:00:00Z", 7),
      pr("Ann", "2026-11-10T15:00:00Z"),
    ],
    "week",
    NOW,
  );
  assert.deepEqual(
    grid.developers.map((d) => [d.name, d.total]),
    [["Ann Example", { prs: 3, lines: 22 }]],
  );
});

test("by month, and only the latest columns when there are many", () => {
  const grid = activityGrid(
    [pr("Ann", "2026-09-13T17:00:00Z"), pr("Ann", "2026-12-01T15:00:00Z"), pr("Bea", "2026-10-31T23:00:00Z")],
    "month",
    NOW,
  );
  assert.deepEqual(
    grid.periods.map((p) => p.label),
    ["Sep", "Oct", "Nov", "Dec"],
  );
  assert.equal(grid.periods[0]!.title, "September 2026");
  assert.deepEqual(
    grid.developers.find((d) => d.name === "Bea")!.cells.map((c) => c.prs),
    [0, 1, 0, 0],
  );

  const years = activityGrid([pr("Ann", "2024-01-15T15:00:00Z"), pr("Bea", "2026-12-01T15:00:00Z")], "week", NOW);
  assert.equal(years.periods.length, MAX_PERIODS.week);
  assert.equal(years.periods.at(-1)!.key, "2026-11-30");
  assert.deepEqual(
    years.developers.map((d) => d.name),
    ["Bea"],
    "someone with nothing in the columns shown is not listed",
  );
});

test("nothing recorded, a time that cannot be read and a merge in the future are all handled", () => {
  const none = activityGrid([], "week", NOW);
  assert.equal(none.periods.length, 1, "this week, empty");
  assert.deepEqual(none.developers, []);
  const odd = activityGrid([pr("Ann", "not a time"), pr("Ann", "2027-01-01T00:00:00Z")], "week", NOW);
  assert.deepEqual(odd.developers, []);
});

test("shades run from nothing to the darkest, and a small value still shows", () => {
  assert.equal(shadeOf(0, 100), 0);
  assert.equal(shadeOf(5, 0), 0);
  assert.equal(shadeOf(100, 100), SHADES);
  assert.equal(shadeOf(1, 10_000), 1, "one line beside ten thousand is still not blank");
  // Logarithmic, so one huge week does not leave the ordinary ones all the palest shade.
  assert.equal(shadeOf(1_000, 190_000), 3, "a thousand lines beside 190,000 is mid-scale");
  assert.equal(shadeOf(100, 190_000), 2);
  assert.equal(shadeOf(86_000, 190_000), 5);
  assert.equal(shadeOf(1, 8), 2, "with small counts every step still shows");
  for (let v = 1; v < 100; v++) assert.ok(shadeOf(v, 100) <= shadeOf(v + 1, 100), "never darker for less");
});

test("a switch takes only its own values from the address", () => {
  assert.equal(pick("month", ["week", "month"] as const), "month");
  assert.equal(pick(undefined, ["week", "month"] as const), "week");
  assert.equal(pick("year", ["week", "month"] as const), "week");
  assert.equal(pick(undefined, ROWS), "topic", "the grid is by topic unless the address says otherwise");
  assert.equal(pick("developer", ROWS), "developer");
});

test("a pull request's size leaves out lock files and counts a binary file as a file", () => {
  const numstat = [
    "12\t3\tapps/reports/src/lib/a.ts",
    "0\t40\tdocs/OLD.md",
    "-\t-\tapps/reports/public/logo.png",
    "9000\t8000\tapps/reports/package-lock.json",
    "500\t0\tpackage-lock.json",
    "7\t7\tSDC_Scheduler/yarn.lock",
    "1\t1\tapps/reports/src/{old => new}/b.ts",
    "",
  ].join("\n");
  assert.deepEqual(sizeFromNumstat(numstat), { added: 13, deleted: 44, files: 4 });
  assert.deepEqual(sizeFromNumstat(""), { added: 0, deleted: 0, files: 0 });
});

// ── The load ─────────────────────────────────────────────────────────────────────────────────

const warehouseSql = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../../tools/data-warehouse/sql/${name}`, import.meta.url)), "utf8");

let db: PGlite;
const query = (sql: string, params?: unknown[]) => db.query<Record<string, unknown>>(sql, params);
const C = (letter: string) => letter.repeat(40);
const merged = (number: number, author: string, mergedAt: string, commit: string) => ({
  number,
  title: `Change ${number}`,
  author,
  mergedAt,
  commit,
});

before(async () => {
  db = new PGlite();
  await db.exec(`CREATE SCHEMA integration; CREATE ROLE deploy_recorder; CREATE ROLE reports_app;`);
  await db.exec(warehouseSql("11_pull_request.sql"));
  await db.exec(warehouseSql("11_pull_request.sql")); // safe to run twice
});

test("pull requests are added once, with their sizes", async () => {
  assert.equal(await newestRecorded(query), null);
  const sizes: Record<string, { added: number; deleted: number; files: number } | null> = {
    [C("a")]: { added: 10, deleted: 2, files: 3 },
    [C("b")]: { added: 0, deleted: 0, files: 1 },
    [C("c")]: null, // git could not say
  };
  const prs = [
    merged(340, "Ann", "2026-12-01T15:00:00.000Z", C("a")),
    merged(341, "Bea", "2026-12-02T15:00:00.000Z", C("b")),
    merged(342, "Cy", "2026-12-03T15:00:00.000Z", C("c")),
    { number: 0, title: "not one", author: "x", mergedAt: "2026-12-03T15:00:00.000Z", commit: C("d") },
  ];
  const first = await loadPullRequests(query, prs, (commit: string) => sizes[commit] ?? null);
  assert.deepEqual(first, { loaded: 2, already: 0, skipped: 2 });
  assert.equal(
    pullRequestSummary(first),
    "Pull requests in the database: 2 added, 0 already there, 2 left for next time.",
  );

  const { rows } = await query(
    `SELECT pull_request_number AS n, author, lines_added, lines_deleted, files_changed
       FROM integration.pull_request ORDER BY 1`,
  );
  assert.deepEqual(rows, [
    { n: 340, author: "Ann", lines_added: 10, lines_deleted: 2, files_changed: 3 },
    { n: 341, author: "Bea", lines_added: 0, lines_deleted: 0, files_changed: 1 },
  ]);
  assert.equal((await newestRecorded(query))!.toISOString(), "2026-12-02T15:00:00.000Z");

  // Offered again, with git now able to size 342: only that one goes in.
  sizes[C("c")] = { added: 1, deleted: 1, files: 1 };
  const again = await loadPullRequests(query, prs, (commit: string) => sizes[commit] ?? null);
  assert.deepEqual(again, { loaded: 1, already: 2, skipped: 1 });
});

test("the recorder's login can add and read pull requests, and nothing else", async () => {
  await db.exec(`
    GRANT USAGE ON SCHEMA integration TO deploy_recorder;
    GRANT SELECT, INSERT ON integration.pull_request TO deploy_recorder;
    SET ROLE deploy_recorder;
  `);
  try {
    await query(`SELECT count(*) FROM integration.pull_request`);
    await assert.rejects(query(`UPDATE integration.pull_request SET lines_added = 0`), /permission denied/);
    await assert.rejects(query(`DELETE FROM integration.pull_request`), /permission denied/);
  } finally {
    await db.exec(`RESET ROLE`);
  }
});

test("the access script gives the recorder its rights on the table", () => {
  const access = warehouseSql("05_access.sql");
  assert.match(access, /GRANT SELECT, INSERT ON integration\.pull_request TO deploy_recorder/);
});
