// Working out past deploys from the production folder's git log (scripts/deploy-backfill-lib.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { deploysFromHeadLog, isUpdate, readHeadLog } from "../scripts/deploy-backfill-lib.mjs";

// Master is m1 → m2 → m3 → m4. "side" is a branch someone made from m1 with work of its own.
const c = (letter: string) => letter.repeat(40);
const [M1, M2, M3, M4, SIDE] = [c("1"), c("2"), c("3"), c("4"), c("5")];
const MASTER = [M1, M2, M3, M4];
const position = (commit: string) => MASTER.indexOf(commit);

const line = (from: string, to: string, unix: number, reason: string) =>
  `${from} ${to} Ann Example <ann@example.com> ${unix} -0500\t${reason}`;

const git = {
  onMaster: (commit: string) => position(commit) >= 0,
  forkPoint: (a: string, b: string) => {
    const at = (x: string) => (x === SIDE ? 0 : position(x));
    return at(a) < 0 || at(b) < 0 ? null : MASTER[Math.min(at(a), at(b))]!;
  },
  // One pull request per step along master, numbered by the commit it landed as.
  changes: (from: string, to: string) => ({
    pullRequests: MASTER.slice(position(from) + 1, position(to) + 1).map((commit) => ({
      number: 100 + position(commit),
      title: `Change ${position(commit)}`,
      author: "Ann",
      mergedAt: "2026-11-01T12:00:00.000Z",
      commit,
    })),
    otherCommits: [],
  }),
  filesChanged: () => 3,
};
const LATER = new Date("2027-01-01T00:00:00Z");
const numbers = (deploys: { pullRequests: { number: number }[] }[]) =>
  deploys.map((d) => d.pullRequests.map((pr) => pr.number));

test("only the reasons git writes for an update count", () => {
  assert.equal(isUpdate("reset: moving to origin/master"), true);
  assert.equal(isUpdate("pull -q origin master: Fast-forward"), true);
  assert.equal(isUpdate("pull: Fast-forward"), true);
  assert.equal(isUpdate("reset: moving to HEAD~1"), false);
  assert.equal(isUpdate("checkout: moving from master to side"), false);
  assert.equal(isUpdate("commit: pulled the lever"), false);
});

test("the log is read line by line, and a line that moved nothing is left out", () => {
  const moves = readHeadLog(
    [
      line(M1, M2, 1_793_000_000, "reset: moving to origin/master"),
      line(M2, M2, 1_793_000_100, "reset: moving to HEAD"),
      "not a line of the log",
      "",
    ].join("\r\n"),
  );
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0], {
    from: M1,
    to: M2,
    at: new Date(1_793_000_000_000),
    reason: "reset: moving to origin/master",
  });
});

test("each update is a deploy with its real time, marked approximate", () => {
  const [deploy, ...rest] = deploysFromHeadLog(line(M1, M3, 1_793_000_000, "reset: moving to origin/master"), {
    before: LATER,
    ...git,
  });
  assert.equal(rest.length, 0);
  assert.equal(deploy!.approximate, true);
  assert.equal(deploy!.startedAt, new Date(1_793_000_000_000).toISOString());
  assert.equal(deploy!.finishedAt, deploy!.startedAt);
  assert.equal(deploy!.durationMs, 0);
  assert.deepEqual([deploy!.before, deploy!.target, deploy!.after], [M1, M3, M3]);
  assert.equal(deploy!.filesChanged, 3);
  assert.deepEqual(deploy!.steps, []);
  assert.deepEqual(numbers([deploy!]), [[101, 102]]);
});

test("what is not an update of master is not a deploy", () => {
  const log = [
    line(M1, SIDE, 1_793_000_000, "checkout: moving from master to side"),
    line(SIDE, c("6"), 1_793_000_100, "commit: work on the side"),
    line(M2, M1, 1_793_000_200, "reset: moving to origin/master"), // backwards
    line(M1, SIDE, 1_793_000_300, "pull: Fast-forward"), // a pull, but of a branch
  ].join("\n");
  assert.deepEqual(deploysFromHeadLog(log, { before: LATER, ...git }), []);
});

test("an update from an older branch lists only what the server had not had", () => {
  const log = [
    line(M1, M3, 1_793_000_000, "reset: moving to origin/master"),
    line(M3, SIDE, 1_793_000_100, "checkout: moving from master to side"),
    // The folder was on a branch from m1; the update brings it to m4.
    line(SIDE, M4, 1_793_000_200, "reset: moving to origin/master"),
    // And the same again with nothing new on master.
    line(M4, SIDE, 1_793_000_300, "checkout: moving from master to side"),
    line(SIDE, M4, 1_793_000_400, "reset: moving to origin/master"),
  ].join("\n");
  const deploys = deploysFromHeadLog(log, { before: LATER, ...git });
  assert.deepEqual(numbers(deploys), [[101, 102], [103]], "103 once, and 101 and 102 not again");
  assert.equal(deploys[1]!.before, M3);
});

test("moves from when the updater's own records begin are left to them", () => {
  const log = [
    line(M1, M2, 1_793_000_000, "reset: moving to origin/master"),
    line(M2, M3, 1_793_000_500, "reset: moving to origin/master"),
  ].join("\n");
  const deploys = deploysFromHeadLog(log, { before: new Date(1_793_000_500_000), ...git });
  assert.deepEqual(numbers(deploys), [[101]]);
});
