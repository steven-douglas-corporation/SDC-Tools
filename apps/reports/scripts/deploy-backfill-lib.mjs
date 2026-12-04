// Works out the deploys made before the server updater began recording them
// (scripts/deploy-record.js at the repository root), from git's own log of the production folder.
//
// Git keeps, in .git/logs/HEAD, a line for every time the folder's HEAD moved: the commit it
// was on, the commit it moved to, when, and why. The updater deploys with
// "git reset origin/master", and before it existed people deployed with "git pull", so each
// such line that moved the folder forward along master is a deploy, with its real time.
//
// What that log cannot say is whether the build and the restart worked, or how long they took.
// Each deploy made here is therefore marked approximate, and the page says so.
//
// No git and no database here: the caller passes what they answer. See backfill-deploy-history.mjs.

const COMMIT = /^[0-9a-f]{40}$/;
const LINE = /^([0-9a-f]{40}) ([0-9a-f]{40}) .*> (\d+) [+-]\d{4}\t(.*)$/;

/** True for the reasons git writes when a folder is brought up to master. */
export function isUpdate(reason) {
  return reason === "reset: moving to origin/master" || /^pull\b/.test(reason);
}

/** The lines of .git/logs/HEAD that moved the folder, oldest first: { from, to, at, reason }. */
export function readHeadLog(text) {
  const moves = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (!m || m[1] === m[2]) continue;
    moves.push({ from: m[1], to: m[2], at: new Date(Number(m[3]) * 1000), reason: m[4] });
  }
  return moves;
}

/**
 * The deploys in a HEAD log, as records the loader takes (deploy-history-lib.mjs).
 *
 *   before        only moves earlier than this time: where the updater's own records begin
 *   onMaster      (commit) => true when the commit is on master
 *   forkPoint     (from, to) => the commit the two share, or null. The folder is sometimes left
 *                 on a branch with work of its own; what the update brought is counted from
 *                 where that branch left master.
 *   changes       (from, to) => { pullRequests, otherCommits } that landed between the two
 *   filesChanged  (from, to) => how many files differ
 */
export function deploysFromHeadLog(text, { before, onMaster, forkPoint, changes, filesChanged = () => 0 }) {
  const deploys = [];
  const seen = new Set();
  const isBehind = (older, newer) => forkPoint(older, newer) === older;
  /** The furthest along master the folder has been brought so far. */
  let reached = null;
  for (const move of readHeadLog(text)) {
    if (!isUpdate(move.reason) || !(move.at < before) || seen.has(move.at.getTime())) continue;
    if (!onMaster(move.to)) continue;
    let from = forkPoint(move.from, move.to);
    // People switch the folder to older branches between updates. An update from one of those
    // brings nothing the server has not already had, so it is counted from where the last
    // update left off, not from where that branch began: no pull request is listed twice.
    if (reached && isBehind(reached, move.to) && !(COMMIT.test(from ?? "") && isBehind(reached, from))) from = reached;
    // Nothing shared, or master did not move forward: not a deploy.
    if (!COMMIT.test(from ?? "") || from === move.to) continue;
    reached = move.to;
    const { pullRequests, otherCommits } = changes(from, move.to);
    if (pullRequests.length === 0 && otherCommits.length === 0) continue;
    seen.add(move.at.getTime());
    const at = move.at.toISOString();
    deploys.push({
      v: 1,
      approximate: true,
      startedAt: at,
      finishedAt: at,
      durationMs: 0,
      before: from,
      target: move.to,
      after: move.to,
      // The table has no "unknown". The code did arrive; the page does not call it Deployed.
      outcome: "ok",
      error: null,
      filesChanged: filesChanged(from, move.to),
      filesSkipped: 0,
      steps: [],
      restarted: [],
      pullRequests,
      otherCommits,
    });
  }
  return deploys;
}
