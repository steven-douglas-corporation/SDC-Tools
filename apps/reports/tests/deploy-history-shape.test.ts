import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GITHUB_REPO_URL,
  formatDeployDay,
  formatDeployTime,
  formatDuration,
  groupByDay,
  groupEarlierByDay,
  outcomeLabel,
  shapeDeploys,
  sizeLabel,
  type DeployRow,
} from "../src/lib/deploy-history-shape";
import { OPEN_TO_ALL_PATHS, ROUTE_PERMISSIONS, permissionForPath } from "../src/lib/route-permissions";
import { adminFor, toolForPath, toolsFor } from "../src/lib/tools";

const A = "a".repeat(40);
const B = "b".repeat(40);
const row = (extra: Partial<DeployRow> = {}): DeployRow => ({
  deployId: "7",
  startedAt: "2026-12-03T16:52:00.000Z",
  durationMs: 90_000,
  beforeCommit: A,
  targetCommit: B,
  afterCommit: B,
  outcome: "ok",
  errorMessage: null,
  steps: [{ step: "Build Reports", ok: true }, { step: "Build Calendar", ok: false, detail: "Command failed" }, "junk"],
  restarted: ["sdc-reports", 5],
  otherCommits: [{ commit: A }],
  isApproximate: false,
  ...extra,
});

test("a deploy carries its pull requests, links and steps", () => {
  const [deploy] = shapeDeploys(
    [row()],
    [
      { deployId: 7, number: 340, title: "Copy Total ETO hourly", author: "Ann" },
      { deployId: "7", number: 341, title: "Group by State", author: "Bea" },
      { deployId: 8, number: 1, title: "Another deploy's", author: "Cy" },
    ],
  );
  assert.deepEqual(
    deploy!.pullRequests.map((p) => [p.number, p.url]),
    [
      [340, `${GITHUB_REPO_URL}/pull/340`],
      [341, `${GITHUB_REPO_URL}/pull/341`],
    ],
    "the id matches whether the driver gives it as text or a number",
  );
  assert.deepEqual(deploy!.commit, { short: "bbbbbbb", url: `${GITHUB_REPO_URL}/commit/${B}` });
  assert.equal(deploy!.compareUrl, `${GITHUB_REPO_URL}/compare/${A}...${B}`);
  assert.deepEqual(deploy!.steps, [
    { step: "Build Reports", ok: true, detail: null },
    { step: "Build Calendar", ok: false, detail: "Command failed" },
  ]);
  assert.deepEqual(deploy!.restarted, ["sdc-reports"]);
  assert.equal(deploy!.otherCommits, 1);
});

test("a deploy that did not move the server has nothing to compare", () => {
  const [failed] = shapeDeploys([row({ outcome: "failed", afterCommit: A, errorMessage: "git reset failed" })], []);
  assert.equal(failed!.compareUrl, null);
  assert.equal(failed!.error, "git reset failed");
  assert.deepEqual(failed!.pullRequests, []);
  const [odd] = shapeDeploys(
    [row({ afterCommit: "not a commit", steps: null, restarted: null, otherCommits: null })],
    [],
  );
  assert.equal(odd!.commit, null);
  assert.deepEqual([odd!.steps, odd!.restarted, odd!.otherCommits], [[], [], 0]);
});

test("an outcome this code does not know is shown as failed, never as deployed", () => {
  assert.equal(shapeDeploys([row({ outcome: "superb" })], [])[0]!.outcome, "failed");
  assert.equal(shapeDeploys([row({ outcome: "partial" })], [])[0]!.outcome, "partial");
});

test("durations and times read the way a person says them", () => {
  assert.equal(formatDuration(45_400), "45 s");
  assert.equal(formatDuration(90_000), "1 min 30 s");
  assert.equal(formatDuration(120_000), "2 min");
  assert.equal(formatDuration(12 * 60_000 + 20_000), "12 min");
  // 16:52 UTC on 3 December is 11:52 in the morning at SDC.
  const at = new Date("2026-12-03T16:52:00.000Z");
  assert.equal(formatDeployTime(at), "11:52 AM");
  assert.equal(formatDeployDay(at), "Thursday, December 3, 2026");
  // 02:30 UTC is still the evening before at SDC.
  assert.equal(formatDeployDay(new Date("2026-12-04T02:30:00.000Z")), "Thursday, December 3, 2026");
});

test("deploys are grouped under SDC's day, keeping their order", () => {
  const deploys = shapeDeploys(
    [
      row({ deployId: 3, startedAt: "2026-12-04T15:00:00.000Z" }),
      row({ deployId: 2, startedAt: "2026-12-04T02:30:00.000Z" }),
      row({ deployId: 1, startedAt: "2026-12-03T16:52:00.000Z" }),
    ],
    [],
  );
  assert.deepEqual(
    groupByDay(deploys).map((d) => [d.day, d.deploys.map((x) => x.id)]),
    [
      ["Friday, December 4, 2026", ["3"]],
      ["Thursday, December 3, 2026", ["2", "1"]],
    ],
  );
});

test("Version History is open to everyone and belongs to Admin without making anyone an admin", () => {
  for (const path of OPEN_TO_ALL_PATHS) {
    assert.equal(permissionForPath(path), null, `${path} needs no permission`);
    assert.ok(!ROUTE_PERMISSIONS.some((r) => r.path === path), `${path} is not also in ROUTE_PERMISSIONS`);
    assert.equal(toolForPath(path), "admin");
  }
  assert.deepEqual(toolsFor([...OPEN_TO_ALL_PATHS]), [], "it does not earn a Reports tile");
  assert.equal(adminFor([...OPEN_TO_ALL_PATHS]), null, "nor an Admin tile");
});

test("a deploy worked out from git history is not called Deployed", () => {
  const [recorded, old] = shapeDeploys([row(), row({ deployId: 8, isApproximate: true })], []);
  assert.equal(outcomeLabel(recorded!), "Deployed");
  assert.equal(outcomeLabel(old!), "Updated", "the code arrived; whether the build worked is not known");
});

test("a pull request's size reads as lines added, lines removed and files", () => {
  assert.equal(sizeLabel({ added: 412, deleted: 38, files: 12 }), "+412 −38 · 12 files");
  assert.equal(sizeLabel({ added: 1, deleted: 0, files: 1 }), "+1 −0 · 1 file", "one file is not 'files'");
  assert.equal(sizeLabel({ added: 0, deleted: 0, files: 2 }), "2 files", "binary files only: no '+0 −0'");
  assert.equal(sizeLabel({ added: 12345, deleted: 1000, files: 80 }), "+12,345 −1,000 · 80 files");
  assert.equal(sizeLabel({ added: -5, deleted: Number.NaN, files: 0 }), "+0 −0 · 0 files", "never a negative or NaN");
});

test("pull requests from before updates were recorded are listed under the day they reached master", () => {
  const days = groupEarlierByDay([
    { number: 30, title: "Third", author: "Ann Example", mergedAt: "2026-09-10T18:00:00Z" },
    { number: 29, title: "Second", author: "Bea Other", mergedAt: "2026-09-10T14:00:00Z" },
    // 9 PM on the 8th at SDC is already the 9th in UTC: it belongs to the 8th.
    { number: 28, title: "First", author: "Ann Example", mergedAt: "2026-09-09T01:00:00Z" },
    { number: 27, title: "Unreadable", author: "Ann Example", mergedAt: "not a date" },
  ]);
  assert.deepEqual(
    days.map((d) => [d.day, d.pullRequests.map((p) => p.number)]),
    [
      [formatDeployDay(new Date("2026-09-10T18:00:00Z")), [30, 29]],
      [formatDeployDay(new Date("2026-09-08T16:00:00Z")), [28]],
    ],
  );
  assert.equal(days[0]!.pullRequests[0]!.url, `${GITHUB_REPO_URL}/pull/30`);
});
