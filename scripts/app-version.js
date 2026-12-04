"use strict";

/**
 * scripts/app-version.js — the one version number of the SDC app.
 *
 * The number has three parts, "3.0.57":
 *
 *   3.0   written in the VERSION file at the top of the repository. People raise it, rarely,
 *         when something worth a new number ships. It is the only part anyone types.
 *   57    worked out, never typed: how many changes have reached master since VERSION was last
 *         edited. It goes up by itself with every merge and starts again when VERSION changes.
 *
 * A build adds the commit it was made from after a plus sign, "3.0.57+9e6c472", so two builds
 * can always be told apart (build metadata, in semantic-versioning terms).
 *
 * Before this, each app carried a number in its own package.json that someone was meant to
 * raise by hand before a deploy. Reports' said 1.0.0 for every build there ever was.
 *
 * Reports (the combined app) reads this in its next.config.ts. The apps that are still separate
 * programs keep their own numbers until they are folded in.
 */

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const VERSION_FILE = "VERSION";
const COMMIT = /^[0-9a-f]{40}$/;

/** "3.0" from the VERSION file's text, or null when it is not two numbers with a dot. */
function baseFrom(text) {
  const line = String(text ?? "").trim();
  return /^\d+\.\d+$/.test(line) ? line : null;
}

/** The version for a base, a count of changes since, and the commit built from. */
function versionFrom(base, count, commit) {
  const changes = Number.isInteger(count) && count >= 0 ? count : 0;
  const number = `${base ?? "0.0"}.${changes}`;
  return COMMIT.test(commit ?? "") ? `${number}+${commit.slice(0, 7)}` : number;
}

/** The part people read: "3.0.57", without the commit. */
function shortVersion(version) {
  return String(version ?? "").split("+")[0];
}

function runGit(repoDir) {
  return (args) =>
    execFileSync("git", args, { cwd: repoDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

/**
 * The version of the code in a folder. Never throws: with no git to ask (a copy of the folder
 * without its history) the count is 0 and there is no commit, and with no readable VERSION file
 * the base is 0.0, which is plainly not a real version.
 */
function readVersion(repoDir, git = runGit(repoDir)) {
  let base = null;
  try {
    base = baseFrom(fs.readFileSync(path.join(repoDir, VERSION_FILE), "utf8"));
  } catch {
    // No VERSION file.
  }
  let commit = null;
  let count = 0;
  try {
    commit = git(["rev-parse", "HEAD"]);
    // The commit that last edited VERSION, then the changes that reached master after it.
    const since = git(["log", "-1", "--format=%H", "--", VERSION_FILE]);
    if (COMMIT.test(since)) count = Number(git(["rev-list", "--count", "--first-parent", `${since}..HEAD`]));
  } catch {
    // No git, or no history: the base alone.
  }
  return versionFrom(base, Number.isInteger(count) ? count : 0, commit);
}

module.exports = { VERSION_FILE, baseFrom, readVersion, shortVersion, versionFrom };
