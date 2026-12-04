// Dry run: asks Claude whether a pull request does what its tracker cards ask, and prints the
// verdicts. It reads the tracker and GitHub and WRITES NOTHING: no card is moved, ticked or
// commented on.
//
//   npx tsx -r ./scripts/shim-server-only.cjs scripts/tracker/check-pr-cards.ts --pr 330 [--pr 329] [--card OPENPO-1] [--json]
//
//   --pr     a pull request number in SDC-Tools; repeat for several
//   --card   check against this card instead of the ones the pull request names with
//            "Tracker: KEY-1"; repeat for several. For pull requests from before that rule.
//   --json   print the results as JSON instead of text
//
// Needs the GitHub CLI (gh) signed in, and in .env: TRACKER_DATABASE_URL and TRACKER_AI_API_KEY.
// To use another folder's .env, set DOTENV_CONFIG_PATH to its path.
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { closeTrackerPools, trackerDb } from "../../src/modules/tracker/db";
import { TrackerError } from "../../src/modules/tracker/service/database";
import { getTaskDetail } from "../../src/modules/tracker/service/task-detail";
import {
  cardKeysIn,
  checkCardAgainstPr,
  prCheckConfigured,
  type PrCheckResult,
  type PullRequestToCheck,
} from "../../src/modules/tracker/pr-check";

const REPO = "steven-douglas-corporation/SDC-Tools";
// Reading only, so no tracker person is needed: this stands in for one who may see every project.
const READER = { personId: 0, admin: true };

function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === `--${name}` && process.argv[i + 1]) out.push(process.argv[i + 1]!);
  });
  return out;
}

function gh(...argv: string[]): string {
  return execFileSync("gh", argv, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function git(...argv: string[]): string {
  return execFileSync("git", argv, {
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const firstLine = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).split(/\r?\n/).find((l) => l.trim()) ?? "";

/**
 * What a merged pull request changed, read from this repository: the merge (or squash) commit
 * against its first parent, which is master as it was just before. Not from GitHub, whose diff
 * endpoint refuses anything over 20,000 lines. The commit is fetched first if it is not here yet.
 */
function mergedDiff(commit: string): string {
  try {
    git("cat-file", "-e", `${commit}^{commit}`);
  } catch {
    git("fetch", "--quiet", "origin");
  }
  return git("diff", `${commit}^1`, commit);
}

function pullRequest(number: number): PullRequestToCheck & { state: string } {
  const meta = JSON.parse(
    gh("pr", "view", String(number), "--repo", REPO, "--json", "number,title,body,state,mergedAt,mergeCommit"),
  );
  const merged = meta.state === "MERGED";
  const commit: unknown = meta.mergeCommit?.oid;
  let diff = "";
  let diffProblem: string | undefined;
  try {
    // An open pull request has no commit on master yet, so GitHub's diff is the only one there is.
    diff =
      merged && typeof commit === "string" && /^[0-9a-f]{40}$/.test(commit)
        ? mergedDiff(commit)
        : gh("pr", "diff", String(number), "--repo", REPO);
  } catch (e) {
    diffProblem = firstLine(e);
  }
  return { number, title: meta.title, body: meta.body ?? "", diff, diffProblem, merged, state: meta.state };
}

const MARK = { yes: "met    ", no: "NOT MET", unclear: "unclear" } as const;

function print(pr: { number: number; title: string; state: string }, status: string, result: PrCheckResult) {
  console.log(`\nPR ${pr.number} (${pr.state}) against ${result.cardKey}, now in ${status}`);
  console.log(`  verdict: ${result.verdict.toUpperCase()}`);
  console.log(`  ${result.summary}`);
  for (const r of result.requirements) console.log(`    ${MARK[r.met]}  ${r.requirement}\n             ${r.evidence}`);
}

async function main() {
  const numbers = args("pr").map(Number);
  if (!numbers.length || numbers.some((n) => !Number.isInteger(n) || n < 1)) {
    throw new Error("Give at least one pull request: --pr 330");
  }
  const forced = args("card").map((k) => k.toUpperCase());
  const asJson = process.argv.includes("--json");
  if (!prCheckConfigured()) console.error("TRACKER_AI_API_KEY is not set, so every verdict will be cant_tell.");

  const all: (PrCheckResult & { pr: number; cardStatus: string })[] = [];
  for (const number of numbers) {
    let pr;
    try {
      pr = pullRequest(number);
    } catch (e) {
      // One pull request that cannot be read does not stop the others.
      console.error(`PR ${number} could not be read from GitHub: ${firstLine(e)}`);
      continue;
    }
    const keys = forced.length ? forced : cardKeysIn(`${pr.title}\n${pr.body}`);
    if (!keys.length) {
      console.error(`PR ${number} names no tracker card. Pass one with --card.`);
      continue;
    }
    for (const key of keys) {
      const [projectKey, taskNumber] = [
        key.slice(0, key.lastIndexOf("-")),
        Number(key.slice(key.lastIndexOf("-") + 1)),
      ];
      let card;
      try {
        card = await getTaskDetail(trackerDb, READER, projectKey, taskNumber);
      } catch (e) {
        if (!(e instanceof TrackerError)) throw e;
        console.error(`PR ${number}: ${key} is not a card in the tracker.`);
        continue;
      }
      const result = await checkCardAgainstPr(
        {
          key,
          title: card.title,
          description: card.description,
          checklist: card.checklist.map((item) => ({ body: item.body, done: item.done })),
        },
        pr,
      );
      all.push({ ...result, pr: number, cardStatus: card.statusName });
      if (!asJson) print(pr, card.statusName, result);
    }
  }
  if (asJson) console.log(JSON.stringify(all, null, 2));
  else console.log(`\nDry run: ${all.length} check${all.length === 1 ? "" : "s"}, nothing was changed.`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => closeTrackerPools());
