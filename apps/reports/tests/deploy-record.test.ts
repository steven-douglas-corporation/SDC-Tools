import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

// The server updater's deploy record (scripts/deploy-record.js at the repository root). It is
// CommonJS because the updater is, and tested here because this is the suite CI runs.
const record = createRequire(import.meta.url)("../../../scripts/deploy-record.js");

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const logLine = (...fields: string[]) => `${fields.join("\x1f")}\x1e\n`;

test("a merged pull request, a squashed one and a bare commit are told apart", () => {
  const log =
    logLine(
      A,
      `${C} ${B}`,
      "Merger",
      "2026-12-03T11:52:24-05:00",
      "Merge pull request #340 from sdc/feat/x",
      "Copy Total ETO hourly\n\nMore.",
    ) +
    logLine(
      B,
      C,
      "Author Two",
      "2026-12-03T09:36:48-05:00",
      "Tracker: group by State (#341)",
      "Body\n\nCo-authored-by: x",
    ) +
    logLine(C, "", "Author Three", "2026-12-03T09:00:00-05:00", "Fix a typo", "");
  const { pullRequests, otherCommits } = record.readLog(log, (commit: string) =>
    commit === B ? "Branch Author" : null,
  );
  assert.deepEqual(pullRequests, [
    {
      number: 340,
      title: "Copy Total ETO hourly",
      author: "Branch Author",
      mergedAt: "2026-12-03T11:52:24-05:00",
      commit: A,
    },
    {
      number: 341,
      title: "Tracker: group by State",
      author: "Author Two",
      mergedAt: "2026-12-03T09:36:48-05:00",
      commit: B,
    },
  ]);
  assert.deepEqual(otherCommits, [
    { commit: C, subject: "Fix a typo", author: "Author Three", at: "2026-12-03T09:00:00-05:00" },
  ]);
});

test("a merge whose branch author cannot be read falls back to who merged it", () => {
  const { pullRequests } = record.readLog(logLine(A, `${C} ${B}`, "Merger", "t", "Merge pull request #5 from o/b", ""));
  assert.equal(pullRequests[0].author, "Merger");
  assert.equal(pullRequests[0].title, "Merge pull request #5 from o/b", "no body, so the subject stands in");
});

test("changes between two commits are read from a real repository", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "deploy-record-git-"));
  const git = (args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();
  const commit = (file: string, message: string, author: string) => {
    writeFileSync(path.join(dir, file), message);
    git(["add", "."]);
    git(["-c", `user.name=${author}`, "-c", "user.email=x@example.com", "commit", "-q", "-m", message]);
  };
  try {
    git(["init", "-q", "-b", "master"]);
    commit("a.txt", "Start", "Ann");
    const before = git(["rev-parse", "HEAD"]).trim();
    git(["switch", "-q", "-c", "feat/x"]);
    commit("b.txt", "Work on the branch", "Bea");
    git(["switch", "-q", "master"]);
    git([
      ...["-c", "user.name=Cy", "-c", "user.email=x@example.com", "merge", "-q", "--no-ff", "feat/x"],
      ...["-m", "Merge pull request #12 from o/feat/x", "-m", "Show the 100% case"],
    ]);
    commit("c.txt", "Squashed change (#13)", "Dee");
    commit("d.txt", "Pushed straight to master", "Eli");
    const target = git(["rev-parse", "HEAD"]).trim();

    const changes = record.changesBetween(git, before, target);
    assert.deepEqual(
      changes.pullRequests.map((p: { number: number; title: string; author: string }) => [p.number, p.title, p.author]),
      [
        [12, "Show the 100% case", "Bea"],
        [13, "Squashed change", "Dee"],
      ],
      "oldest first; the branch's commit is not listed on its own",
    );
    assert.deepEqual(
      changes.otherCommits.map((c: { subject: string }) => c.subject),
      ["Pushed straight to master"],
    );
    assert.deepEqual(record.changesBetween(git, target, target), { pullRequests: [], otherCommits: [] });
    assert.deepEqual(record.changesBetween(git, null, target), { pullRequests: [], otherCommits: [] });
    assert.deepEqual(
      record.changesBetween(git, before, "0".repeat(40)),
      { pullRequests: [], otherCommits: [] },
      "git cannot say",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a deploy is ok, partial or failed", () => {
  const start = new Date("2026-12-03T10:00:00Z");
  const end = new Date("2026-12-03T10:01:30Z");

  const ok = record.startDeploy(A, B, start);
  record.noteStep(ok, "Build Reports", true);
  record.finishDeploy(ok, { after: B, now: end });
  assert.equal(ok.outcome, "ok");
  assert.equal(ok.durationMs, 90_000);
  assert.equal(ok.after, B);
  assert.equal(ok.error, null);

  const partial = record.startDeploy(A, B, start);
  record.noteStep(partial, "Build Calendar", false, "npm ERR! missing script\nsecond line");
  record.noteStep(partial, "Restart apps", true);
  record.finishDeploy(partial, { after: B, now: end });
  assert.equal(partial.outcome, "partial");
  assert.deepEqual(partial.steps[0], { step: "Build Calendar", ok: false, detail: "npm ERR! missing script" });

  const failed = record.startDeploy(A, B, start);
  record.finishDeploy(failed, { after: A, error: new Error("\n  git reset failed\n  at somewhere"), now: end });
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.error, "git reset failed");
  assert.equal(failed.after, A, "the server did not move");

  assert.doesNotThrow(() => record.noteStep(null, "x", true), "a step with no deploy in progress is ignored");
  assert.equal(record.firstLine("x".repeat(500)).length, 300);
});

test("a failure that repeats is one event", () => {
  const fail = (error: string, target = B) => record.finishDeploy(record.startDeploy(A, target), { after: A, error });
  assert.equal(record.sameFailure(fail("fetch failed"), fail("fetch failed")), true);
  assert.equal(record.sameFailure(fail("fetch failed"), fail("disk full")), false);
  assert.equal(
    record.sameFailure(fail("fetch failed"), fail("fetch failed", C)),
    false,
    "a new commit is a new attempt",
  );
  assert.equal(record.sameFailure(null, fail("fetch failed")), false);
  const fine = record.finishDeploy(record.startDeploy(A, B), { after: B });
  assert.equal(record.sameFailure(fine, fine), false, "a success is always written");
});

test("deploys are appended one per line and read back, skipping a damaged line", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "deploy-record-"));
  try {
    assert.deepEqual(record.readDeploys(dir), [], "no file yet");
    const first = record.finishDeploy(record.startDeploy(A, B), { after: B });
    const second = record.finishDeploy(record.startDeploy(B, C), { after: C });
    assert.equal(record.appendDeploy(dir, first), true);
    appendFileSync(record.historyFile(dir), '{"v":1,"startedAt":"2026-12-0\n');
    assert.equal(record.appendDeploy(dir, second), true);
    assert.equal(readFileSync(record.historyFile(dir), "utf8").trim().split("\n").length, 3);
    assert.deepEqual(record.readDeploys(dir), [first, second]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a record that cannot be written is reported, not thrown", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "deploy-record-"));
  try {
    // A file where the history folder should be, so the folder cannot be made.
    writeFileSync(path.join(dir, record.HISTORY_DIR), "in the way");
    const said: string[] = [];
    const deploy = record.finishDeploy(record.startDeploy(A, B), { after: B });
    assert.equal(
      record.appendDeploy(dir, deploy, (m: string) => said.push(m)),
      false,
    );
    assert.match(said[0] ?? "", /Could not write the deploy record/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
