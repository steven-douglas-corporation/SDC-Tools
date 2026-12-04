"use strict";

/**
 * scripts/deploy-record.js — the record of what the server updater deployed, and when.
 *
 * sdc-main-updater.js knows, at the moment it deploys, which commit the server was on, which
 * one it moved to, what it rebuilt and restarted and whether each step worked. Until this file
 * existed it wrote that only to the PM2 log, which rotates. Here each deploy becomes one line of
 * JSON appended to deploy-history/deploys.jsonl at the top of the repository (not in git).
 *
 * A file, not a database: the updater must be able to record a deploy when a database is down,
 * and must never fail a deploy because the record could not be written. Every function here
 * that the updater calls during a deploy catches its own errors.
 *
 * One line, one deploy:
 *   v              1, the shape of this record
 *   startedAt      ISO time the deploy began
 *   finishedAt     ISO time it ended
 *   durationMs     the difference
 *   before         full commit the server was on
 *   target         full commit of origin/master it was moving to
 *   after          full commit the server was on at the end (equals target unless it failed early)
 *   outcome        "ok": every step worked. "partial": the code moved but a step failed.
 *                  "failed": the deploy stopped before finishing.
 *   error          first line of what stopped it, when outcome is "failed"
 *   filesChanged   files that differed between before and target
 *   filesSkipped   of those, files left alone because another updater owns them
 *   steps          [{ step, ok, detail? }] in the order they ran
 *   restarted      PM2 apps restarted
 *   pullRequests   [{ number, title, author, mergedAt, commit }] merged between before and target
 *   otherCommits   [{ commit, subject, author, at }] on master in that range with no pull request
 */

const fs = require("fs");
const path = require("path");

const HISTORY_DIR = "deploy-history";
const HISTORY_FILE = "deploys.jsonl";
/** Separators git is told to print, so a commit message cannot be mistaken for one. */
const FIELD = "\x1f";
const RECORD = "\x1e";
/** What git log is asked for: commit, parents, author, author date, subject, body. */
const LOG_FORMAT = ["%H", "%P", "%an", "%aI", "%s", "%b"].join("%x1f") + "%x1e";

function historyFile(repoDir) {
  return path.join(repoDir, HISTORY_DIR, HISTORY_FILE);
}

/** One line, no longer than a person wants to read on a page. */
function firstLine(text, max = 300) {
  const line =
    String(text ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * The first-parent commits of a `git log --format=LOG_FORMAT` listing, as pull requests and the
 * commits that came without one.
 *
 * A pull request reaches master in one of two shapes:
 *   merged     subject "Merge pull request #340 from owner/branch"; the title is the first line
 *              of the body. The commit's author is whoever pressed Merge, so the pull request's
 *              author is read from the branch it merged (authorOfCommit, given the second parent).
 *   squashed   subject "The title (#341)"; the commit's author is the pull request's author.
 */
function readLog(logOutput, authorOfCommit = () => null) {
  const pullRequests = [];
  const otherCommits = [];
  for (const chunk of String(logOutput ?? "").split(RECORD)) {
    const text = chunk.replace(/^\s+/, "");
    if (!text) continue;
    const [commit, parents = "", author = "", at = "", subject = "", body = ""] = text.split(FIELD);
    if (!/^[0-9a-f]{40}$/.test(commit)) continue;
    const merged = /^Merge pull request #(\d+) from /.exec(subject);
    const squashed = /^(.*\S)\s*\(#(\d+)\)$/.exec(subject);
    if (merged) {
      const branchTip = parents.split(" ")[1];
      pullRequests.push({
        number: Number(merged[1]),
        title: firstLine(body) || subject,
        author: (branchTip && authorOfCommit(branchTip)) || author,
        mergedAt: at,
        commit,
      });
    } else if (squashed) {
      pullRequests.push({ number: Number(squashed[2]), title: squashed[1], author, mergedAt: at, commit });
    } else {
      otherCommits.push({ commit, subject: firstLine(subject), author, at });
    }
  }
  return { pullRequests, otherCommits };
}

/**
 * What landed on master between two commits, oldest first. `git` runs git in the repository
 * with a list of arguments and returns its output; a list, not a command line, because the
 * format is full of % signs that the Windows shell would try to read as variables. Returns
 * empty lists when git cannot say.
 */
function changesBetween(git, before, target) {
  const empty = { pullRequests: [], otherCommits: [] };
  if (!/^[0-9a-f]{40}$/.test(before ?? "") || !/^[0-9a-f]{40}$/.test(target ?? "") || before === target) return empty;
  try {
    const out = git(["log", "--first-parent", "--reverse", `--format=${LOG_FORMAT}`, `${before}..${target}`]);
    return readLog(out, (commit) => {
      try {
        return git(["log", "-1", "--format=%an", commit]).trim() || null;
      } catch {
        return null;
      }
    });
  } catch {
    return empty;
  }
}

/** A deploy in progress. The updater adds to it as it goes and finishes it once. */
function startDeploy(before, target, now = new Date()) {
  return {
    v: 1,
    startedAt: now.toISOString(),
    finishedAt: null,
    durationMs: null,
    before: before ?? null,
    target: target ?? null,
    after: null,
    outcome: null,
    error: null,
    filesChanged: 0,
    filesSkipped: 0,
    steps: [],
    restarted: [],
    pullRequests: [],
    otherCommits: [],
  };
}

/** Notes that a step ran and whether it worked. Never throws. */
function noteStep(deploy, step, ok, detail) {
  if (!deploy) return;
  const entry = { step, ok: Boolean(ok) };
  if (detail) entry.detail = firstLine(detail);
  deploy.steps.push(entry);
}

/**
 * Closes the record. `error` is what stopped the deploy, if anything did. A deploy that ran to
 * the end with a failed step is "partial": the code moved, but something needs a look.
 */
function finishDeploy(deploy, { after, error, changes, now = new Date() } = {}) {
  deploy.finishedAt = now.toISOString();
  deploy.durationMs = Math.max(0, now.getTime() - new Date(deploy.startedAt).getTime());
  deploy.after = after ?? null;
  if (changes) {
    deploy.pullRequests = changes.pullRequests;
    deploy.otherCommits = changes.otherCommits;
  }
  if (error) {
    deploy.outcome = "failed";
    deploy.error = firstLine(error instanceof Error ? error.message : error);
  } else {
    deploy.outcome = deploy.steps.some((s) => !s.ok) ? "partial" : "ok";
  }
  return deploy;
}

/**
 * A deploy that fails before the code moves is tried again five minutes later, and fails the
 * same way until someone fixes it. That is one event, not 288 a day, so a failure that repeats
 * the one before it is not written again.
 */
function sameFailure(a, b) {
  return Boolean(
    a &&
    b &&
    a.outcome === "failed" &&
    b.outcome === "failed" &&
    a.before === b.before &&
    a.target === b.target &&
    a.error === b.error,
  );
}

/** Appends one deploy to the history file. Returns true when written. Never throws. */
function appendDeploy(repoDir, deploy, log = () => {}) {
  try {
    const file = historyFile(repoDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(deploy)}\n`, "utf8");
    return true;
  } catch (e) {
    log(`Could not write the deploy record (the deploy itself is unaffected): ${firstLine(e && e.message)}`);
    return false;
  }
}

/** Every deploy recorded, oldest first. A line that is not a record is skipped. Never throws. */
function readDeploys(repoDir) {
  let text;
  try {
    text = fs.readFileSync(historyFile(repoDir), "utf8");
  } catch {
    return [];
  }
  const deploys = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const deploy = JSON.parse(line);
      if (deploy && typeof deploy === "object" && typeof deploy.startedAt === "string") deploys.push(deploy);
    } catch {
      // A line cut short by a crash mid-write. The deploys around it are still good.
    }
  }
  return deploys;
}

module.exports = {
  HISTORY_DIR,
  HISTORY_FILE,
  LOG_FORMAT,
  appendDeploy,
  changesBetween,
  finishDeploy,
  firstLine,
  historyFile,
  noteStep,
  readDeploys,
  readLog,
  sameFailure,
  startDeploy,
};
