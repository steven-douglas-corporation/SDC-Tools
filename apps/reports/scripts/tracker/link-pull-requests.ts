// Keeps pull requests and tracker cards together.
//
//   An OPEN pull request that names no card ("Tracker: KEY-1") is matched to an open card, or,
//   when none asks for the work, given a new card made for it. The card's key is
//   then written on the pull request.
//
//   A MERGED pull request is checked against each of its cards (Claude reads the card and the
//   diff). A card whose every requirement is met is closed; any other is left open with a
//   comment saying what is missing. The link is what gives the pull request its topic.
//
// A DRY RUN unless --write is given: it reads the tracker and GitHub, prints what it would do,
// and changes nothing.
//
//   npx tsx -r ./scripts/shim-server-only.cjs scripts/tracker/link-pull-requests.ts [--recent 15] [--pr 364] [--write --as you@sdcautomation.com]
//
//   --recent  how many of the latest pull requests to look at (default 15)
//   --pr      one pull request number; repeat for several. Replaces --recent.
//   --write   act on what it finds: link, create cards, and comment. Needs --as. No card is moved.
//   --recheck check a merged pull request again even when it has been dealt with before.
//   --close   with --write, also close a card whose every requirement is met. Left off until the
//             verdicts have been read for a while and are trusted (cards TRACK-23, then TRACK-24).
//   --as      the email of the tracker person the changes are made as. Must already exist.
//             Left out, TRACKER_LINK_AS from .env is used.
//   --topics-only  skip the cards and only give a topic to pull requests that have none.
//             With --recent 500 this is the back-fill of older pull requests.
//   --signin-test  sign in to GitHub, read the repository, and stop. Changes nothing.
//   --checkin tell the alert service (sdc-notify) how the run went, so a run that fails or
//             never happens is noticed. For the scheduled run; see run-link-job.ps1.
//
// Moving cards is switched on with --close, or with TRACKER_LINK_CLOSE=on in .env, which is how
// the scheduled run is switched without a deploy. With it on, a card whose every requirement
// is met is closed, and a card that is partly done and not yet started goes to In Progress.
//
// Needs the GitHub CLI (gh) signed in, and in .env: TRACKER_DATABASE_URL and TRACKER_AI_API_KEY.
// To use another folder's .env, set DOTENV_CONFIG_PATH to its path.
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeTrackerPools, trackerDb } from "../../src/modules/tracker/db";
import { TrackerError, type Actor } from "../../src/modules/tracker/service/database";
import { getTaskDetail } from "../../src/modules/tracker/service/task-detail";
import { addComment, changeStatus, createTask } from "../../src/modules/tracker/service/tasks";
import {
  doneStatusOf,
  firstStatusOf,
  linkPullRequest,
  linksOfPullRequest,
  mergedPullRequestsOfCard,
  listLinkableCards,
  listProjectsForNewCards,
  personIdByEmail,
  type PullRequestRef,
} from "../../src/modules/tracker/service/pull-request-links";
import {
  APP_REPOSITORY,
  listTopics,
  pullRequestTopics,
  setPullRequestTopics,
} from "../../src/modules/tracker/service/topics";
import { cardKeysIn, checkCardAgainstPr } from "../../src/modules/tracker/pr-check";
import { appSettings, installationToken } from "../../src/modules/tracker/github-app";
import {
  chooseTopic,
  chosenByJob,
  madeFor,
  matchCard,
  mergedPlan,
  prLinkConfigured,
  trackerLine,
  unconfirmedPlan,
  worthRetrying,
} from "../../src/modules/tracker/pr-link";

const REPO = APP_REPOSITORY;
// Reading only, so no tracker person is needed: this stands in for one who may see every project.
const READER: Actor = { personId: 0, admin: true };
/** Marks a comment this job wrote on a pull request, so it never says the same thing twice. */
const MARK = "<!-- sdc-tracker-link -->";

function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === `--${name}` && process.argv[i + 1]) out.push(process.argv[i + 1]!);
  });
  return out;
}

function gh(...argv: string[]): string {
  return execFileSync("gh", argv, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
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

interface GitHubPr {
  number: number;
  title: string;
  body: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  mergedAt: string | null;
  mergeCommit: { oid: string } | null;
  author: { login: string; is_bot: boolean } | null;
  additions: number;
  deletions: number;
  url: string;
  labels: { name: string }[];
  files: { path: string }[];
  comments: { body: string }[];
}

const FIELDS = "number,title,body,state,mergedAt,mergeCommit,author,additions,deletions,url,labels,files,comments";

function readPr(number: number): GitHubPr {
  const pr = JSON.parse(gh("pr", "view", String(number), "--repo", REPO, "--json", FIELDS)) as GitHubPr;
  return { ...pr, body: pr.body ?? "" };
}

function recentNumbers(count: number): number[] {
  const rows = JSON.parse(
    gh("pr", "list", "--repo", REPO, "--state", "all", "--limit", String(count), "--json", "number"),
  ) as { number: number }[];
  return rows.map((r) => r.number);
}

/** What a merged pull request changed: its merge commit against master as it was just before. */
function mergedDiff(commit: string): string {
  try {
    git("cat-file", "-e", `${commit}^{commit}`);
  } catch {
    git("fetch", "--quiet", "origin");
  }
  return git("diff", `${commit}^1`, commit);
}

/**
 * The other pull requests merged for a card: every merged one that names it, found by asking
 * GitHub and then read the same way the check reads a name, plus any the tracker has linked.
 * Oldest first. One that cannot be read is left out and said so, never guessed at.
 */
function earlierFor(key: string, current: number, linkedNumbers: number[]): GitHubPr[] {
  const numbers = new Set(linkedNumbers);
  try {
    const found = JSON.parse(
      gh(
        "pr",
        "list",
        "--repo",
        REPO,
        "--state",
        "merged",
        "--search",
        `"${key}" in:title,body`,
        "--limit",
        "30",
        "--json",
        "number,title,body",
      ),
    ) as { number: number; title: string; body: string | null }[];
    for (const f of found) if (cardKeysIn(`${f.title}\n${f.body ?? ""}`).includes(key)) numbers.add(f.number);
  } catch (e) {
    console.error(`  other pull requests naming ${key} could not be searched for: ${firstLine(e)}`);
  }
  numbers.delete(current);
  const out: GitHubPr[] = [];
  for (const n of [...numbers].sort((a, b) => a - b)) {
    try {
      const pr = readPr(n);
      if (pr.state === "MERGED") out.push(pr);
    } catch (e) {
      console.error(`  pull request ${n} could not be read: ${firstLine(e)}`);
    }
  }
  return out;
}

/** Text passed to gh through a file, never the command line, so nothing in it can be read as a flag. */
function withTextFile<T>(text: string, work: (path: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "sdc-link-"));
  const file = join(dir, "text.md");
  try {
    writeFileSync(file, text, "utf8");
    return work(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function refOf(pr: GitHubPr): PullRequestRef {
  return {
    repo: REPO,
    number: pr.number,
    url: pr.url,
    title: pr.title,
    author: pr.author?.login ?? null,
    state: pr.state === "MERGED" ? "merged" : pr.state === "OPEN" ? "open" : "closed",
    mergedAt: pr.mergedAt,
  };
}

const splitKey = (key: string): [string, number] => [
  key.slice(0, key.lastIndexOf("-")),
  Number(key.slice(key.lastIndexOf("-") + 1)),
];

async function main() {
  // As the tracker's own GitHub App when it is set up (.env), else as whoever is running this.
  const app = appSettings();
  if (app) {
    const pass = await installationToken(REPO, app);
    // `gh` takes its sign-in from here, for this run only. The pass lasts an hour.
    process.env.GH_TOKEN = pass.token;
    console.log(`Signed in to GitHub as the tracker app (app ${app.appId}).`);
  }
  if (process.argv.includes("--signin-test")) {
    // Proves the sign-in works and changes nothing: reads the repository and its newest pull request.
    const name = gh("api", `repos/${REPO}`, "--jq", ".full_name").trim();
    const newest = gh(
      "pr",
      "list",
      "--repo",
      REPO,
      "--state",
      "all",
      "--limit",
      "1",
      "--json",
      "number",
      "--jq",
      ".[0].number",
    );
    console.log(
      `Read ${name} and its newest pull request (${newest.trim()}) ${app ? "as the app" : "with this account's own gh sign-in"}. Nothing was changed.`,
    );
    return;
  }
  const write = process.argv.includes("--write");
  const close = process.argv.includes("--close") || process.env.TRACKER_LINK_CLOSE?.trim().toLowerCase() === "on";
  const recheck = process.argv.includes("--recheck");
  const numbers = args("pr").length ? args("pr").map(Number) : recentNumbers(Number(args("recent")[0] ?? 15));
  if (numbers.some((n) => !Number.isInteger(n) || n < 1)) throw new Error("A pull request is given by its number.");

  let actor = READER;
  if (write) {
    const email = args("as")[0] ?? process.env.TRACKER_LINK_AS?.trim();
    if (!email)
      throw new Error(
        "--write needs --as <email> (or TRACKER_LINK_AS in .env): the tracker person the changes are made as.",
      );
    const personId = await personIdByEmail(trackerDb, email);
    if (personId == null) throw new Error(`${email} is not a person in the tracker. Nothing was changed.`);
    actor = { personId, admin: true };
  }
  if (!prLinkConfigured()) console.error("TRACKER_AI_API_KEY is not set, so nothing can be matched or checked.");
  const say = (line: string) => console.log(line);
  const would = write ? "" : "would ";
  let changes = 0;
  /** Checks that were tried, and how many of those could not be made. All of them failing means the job is broken. */
  let tried = 0;
  let failed = 0;
  /**
   * The cards checked in this run, with the pull request each was checked through and whether
   * the check could be made. A card is judged against everything merged for it, so a second
   * pull request for the same card would get the same answer and write the same comment again.
   */
  const checkedThisRun = new Map<string, { through: number; checked: boolean }>();
  /** The pull requests read in this run, so the topic step does not read them from GitHub again. */
  const read = new Map<number, GitHubPr>();
  const topicsOnly = process.argv.includes("--topics-only");

  for (const number of topicsOnly ? [] : numbers) {
    let pr: GitHubPr;
    try {
      pr = readPr(number);
      read.set(number, pr);
    } catch (e) {
      // One pull request that cannot be read does not stop the others.
      console.error(`PR ${number} could not be read from GitHub: ${firstLine(e)}`);
      continue;
    }
    say(`\nPR ${pr.number} (${pr.state.toLowerCase()}) ${pr.title}`);
    if (pr.state === "CLOSED") {
      say("  closed without merging: nothing to do.");
      continue;
    }
    // The same two exemptions as the "Links a tracker card" check.
    if (pr.author?.is_bot || pr.author?.login.endsWith("[bot]")) {
      say("  opened by automation: no card is needed.");
      continue;
    }
    if (pr.labels.some((l) => l.name.toLowerCase() === "no-tracker")) {
      say("  carries the no-tracker label: no card is needed.");
      continue;
    }

    const linked = await linksOfPullRequest(trackerDb, REPO, pr.number);
    const merged = pr.state === "MERGED";
    if (!recheck && merged && linked.length > 0 && linked.every((l) => l.state === "merged" && l.lastSyncedAt)) {
      say(`  already dealt with (${linked.map((l) => l.cardKey).join(", ")}).`);
      continue;
    }
    const named = cardKeysIn(`${pr.title}\n${pr.body}`);
    const keys = [...new Set([...named, ...linked.map((l) => l.cardKey)])];

    // ── No card: find one, or make one ──────────────────────────────────────
    if (keys.length === 0) {
      // Asked once. Until somebody adds a card or the label, there is nothing new to decide,
      // and asking the model again on every run would only cost money.
      if (!recheck && pr.comments.some((c) => c.body.includes(MARK))) {
        say("  names no card. It has been told, and is waiting for a person.");
        continue;
      }
      const cards = await listLinkableCards(trackerDb);
      const projects = await listProjectsForNewCards(trackerDb);
      const match = await matchCard(
        {
          number: pr.number,
          title: pr.title,
          body: pr.body,
          author: pr.author?.login ?? null,
          lines: pr.additions + pr.deletions,
          files: pr.files.map((f) => f.path),
        },
        cards,
        projects,
      );
      const alreadyTold = pr.comments.some((c) => c.body.includes(MARK));
      if (match.kind === "ask") {
        say(`  names no card, and none was chosen: ${match.why}`);
        if (alreadyTold) {
          say("  the pull request has already been told.");
        } else {
          say(`  ${would}comment on the pull request asking for a card.`);
          if (write) {
            withTextFile(
              `${MARK}\nThis pull request names no tracker card, and one could not be chosen for it automatically. ${match.why}\n\nAdd \`Tracker: KEY-1\` to the description, or the \`no-tracker\` label if it needs none.`,
              (file) => gh("pr", "comment", String(pr.number), "--repo", REPO, "--body-file", file),
            );
            changes++;
          }
        }
        continue;
      }

      let key: string;
      if (match.kind === "existing") {
        key = match.cardKey;
        say(`  names no card. It matches ${key}: ${match.why}`);
      } else {
        say(`  names no card and no open card asks for it. ${would}create a card in ${match.projectKey}:`);
        say(`    "${match.title}"`);
        say(`    ${match.why}`);
        if (!write) {
          say("  (dry run: with no card made, the rest of this pull request is not worked through.)");
          continue;
        }
        const project = projects.find((p) => p.key === match.projectKey)!;
        const made = await createTask(trackerDb, actor, {
          projectId: project.id,
          title: match.title,
          description: `${match.description}\n\nCreated from pull request ${pr.number}, which named no card: ${pr.url}`,
          kind: "task",
        });
        key = made.key;
        changes++;
        say(`  created ${key}.`);
      }
      say(`  ${would}link ${key} and write "${trackerLine(key)}" on the pull request.`);
      if (write) {
        const [projectKey, taskNumber] = splitKey(key);
        const card = await getTaskDetail(trackerDb, actor, projectKey, taskNumber);
        await linkPullRequest(trackerDb, actor, card.id, refOf(pr), { source: "auto" });
        withTextFile(`${pr.body.trimEnd()}\n\n${trackerLine(key)}\n`, (file) =>
          gh("pr", "edit", String(pr.number), "--repo", REPO, "--body-file", file),
        );
        if (!alreadyTold) {
          withTextFile(
            `${MARK}\nLinked to tracker card **${key}**${match.kind === "new" ? ", which was created for this pull request" : ""}. ${match.why}\n\nIf that is the wrong card, change the \`Tracker:\` line in the description.`,
            (file) => gh("pr", "comment", String(pr.number), "--repo", REPO, "--body-file", file),
          );
        }
        changes++;
      }
      keys.push(key);
    }

    // ── Each card: link it, and once merged, check it and close it if it is done ─────────
    let diff = "";
    let diffProblem: string | undefined;
    if (merged) {
      try {
        const commit = pr.mergeCommit?.oid;
        diff =
          commit && /^[0-9a-f]{40}$/.test(commit)
            ? mergedDiff(commit)
            : gh("pr", "diff", String(pr.number), "--repo", REPO);
      } catch (e) {
        diffProblem = firstLine(e);
      }
    }
    for (const key of keys) {
      const [projectKey, taskNumber] = splitKey(key);
      let card;
      try {
        card = await getTaskDetail(trackerDb, READER, projectKey, taskNumber);
      } catch (e) {
        if (!(e instanceof TrackerError)) throw e;
        say(`  ${key} is not a card in the tracker.`);
        continue;
      }
      const byJob = chosenByJob(
        key,
        named,
        linked.find((l) => l.cardKey === key),
      );
      const source = byJob ? "auto" : "manual";
      if (!merged) {
        if (!linked.some((l) => l.cardKey === key)) {
          say(`  ${would}record the link to ${key} (${card.statusName}).`);
          if (write) {
            await linkPullRequest(trackerDb, actor, card.id, refOf(pr), { source });
            changes++;
          }
        } else say(`  linked to ${key} (${card.statusName}). Nothing to do until it is merged.`);
        continue;
      }

      // Once per card per run. The first check covered this pull request as well.
      const before = checkedThisRun.get(key);
      if (before) {
        say(
          `  ${key} was checked in this run through pull request ${before.through}, which covered this one. ${would}record the link and write nothing more.`,
        );
        if (write) {
          await linkPullRequest(trackerDb, actor, card.id, refOf(pr), { source, synced: before.checked });
          changes++;
        }
        continue;
      }

      // What is on master for this card, not only what this pull request changed.
      const earlier: { number: number; title: string; body: string; diff: string }[] = [];
      let earlierProblem: string | undefined;
      for (const other of earlierFor(key, pr.number, await mergedPullRequestsOfCard(trackerDb, REPO, card.id))) {
        try {
          const commit = other.mergeCommit?.oid;
          if (!commit || !/^[0-9a-f]{40}$/.test(commit)) throw new Error("it has no merge commit");
          earlier.push({ number: other.number, title: other.title, body: other.body, diff: mergedDiff(commit) });
        } catch (e) {
          earlierProblem = `pull request ${other.number}, merged for the same card: ${firstLine(e)}`;
        }
      }
      if (earlier.length)
        say(`  judged together with ${earlier.map((e) => e.number).join(", ")}, merged for ${key} earlier.`);
      const result = await checkCardAgainstPr(
        {
          key,
          title: card.title,
          description: card.description,
          checklist: card.checklist.map((item) => ({ body: item.body, done: item.done })),
        },
        {
          number: pr.number,
          title: pr.title,
          body: pr.body,
          diff,
          diffProblem: diffProblem ?? earlierProblem,
          merged: true,
          earlier,
        },
      );
      const verdict = mergedPlan(
        pr.number,
        result,
        card.statusCategory,
        earlier.map((e) => e.number),
      );
      // Comment-only unless closing is switched on: the verdict is still written on the card.
      // And never closed on the job's own choice of card, unless the card was made for this
      // very pull request.
      const plan =
        verdict.close && close && byJob && !madeFor(pr.number, card.description)
          ? unconfirmedPlan(pr.number, result)
          : verdict.close && !close
            ? {
                close: false,
                comment: `Pull request ${pr.number} was merged and checked against this card. Every requirement is met. The card was not closed, because closing automatically is not switched on yet. ${result.summary}`,
              }
            : verdict;
      say(`  ${key} (${card.statusName}): ${result.verdict.toUpperCase()}. ${result.summary}`);
      for (const r of result.requirements)
        say(`      ${r.met === "yes" ? "met    " : r.met === "no" ? "NOT MET" : "unclear"}  ${r.requirement}`);
      say(
        plan.close
          ? `  ${would}close ${key} and say why on the card.`
          : plan.comment
            ? `  ${would}leave ${key} open${plan.start && close ? ", move it to In Progress," : ""} and comment on it.`
            : `  ${key} is already closed: nothing to do.`,
      );
      tried++;
      if (worthRetrying(result)) failed++;
      checkedThisRun.set(key, { through: pr.number, checked: !worthRetrying(result) });
      if (!write) continue;

      // A check that could not be made (no key, no answer) is not recorded as done, so the
      // next run tries again instead of leaving the card unchecked for good.
      const checked = !worthRetrying(result);
      let comment = plan.comment;
      if (plan.close) {
        const done = await doneStatusOf(trackerDb, card.id);
        const moved =
          done == null
            ? { moved: false, openUnder: [] }
            : await changeStatus(trackerDb, actor, card.id, done, {
                note: `Pull request ${pr.number} merged and met every requirement`,
              });
        if (!moved.moved) {
          comment = `${comment}\n\nIt was NOT closed automatically: ${
            done == null
              ? "this project has no done status."
              : `${moved.openUnder.length} card(s) under it are still open.`
          }`;
        }
      }
      if (plan.start && close && checked) {
        const going = await firstStatusOf(trackerDb, card.id, "in_progress");
        if (going != null) {
          await changeStatus(trackerDb, actor, card.id, going, {
            note: `Pull request ${pr.number} merged and did part of this card`,
          });
        }
      }
      if (comment && checked) await addComment(trackerDb, actor, card.id, comment);
      await linkPullRequest(trackerDb, actor, card.id, refOf(pr), { source, synced: checked });
      changes++;
    }
  }

  // ── A topic for every pull request that takes none from a card ──────────────────────────
  // After the cards, because a card's project is where a topic should come from when it can:
  // what is left has no card (the no-tracker label, automation) or a card in a project with
  // no topic. Asked once: a pull request given a topic has one from then on.
  const topicOf = await pullRequestTopics(trackerDb, REPO);
  const without = numbers.filter((n) => !topicOf.has(n));
  if (without.length > 0) {
    const projects = await listProjectsForNewCards(trackerDb);
    const offered = (await listTopics(trackerDb)).map((t) => ({
      id: t.id,
      name: t.name,
      projects: projects.filter((p) => p.topicName === t.name).map((p) => p.name),
    }));
    say(`\nTopics: ${without.length} pull request${without.length === 1 ? " has" : "s have"} none.`);
    for (const number of without) {
      let pr = read.get(number);
      try {
        pr ??= readPr(number);
      } catch (e) {
        console.error(`PR ${number} could not be read from GitHub: ${firstLine(e)}`);
        continue;
      }
      if (pr.state === "CLOSED") continue;
      const choice = await chooseTopic(
        {
          number: pr.number,
          title: pr.title,
          body: pr.body,
          author: pr.author?.login ?? null,
          lines: pr.additions + pr.deletions,
          files: pr.files.map((f) => f.path),
        },
        offered,
      );
      if (!choice) {
        say(`  PR ${number}: no topic could be chosen this time. It will be tried again.`);
        continue;
      }
      say(`  PR ${number} ${pr.title.slice(0, 70)}: ${would}give it "${choice.name}". ${choice.why}`);
      if (write) {
        await setPullRequestTopics(trackerDb, actor, [{ pullRequest: number, topicId: choice.topicId }]);
        changes++;
      }
    }
  }
  say(
    write
      ? `\nDone: ${changes} change${changes === 1 ? "" : "s"} made.`
      : "\nDry run: nothing was changed. Run again with --write --as <your email> to act on it.",
  );
  // One check failing may pass by itself. Every check failing is the job not working: a key
  // that has expired, a model that cannot be reached.
  if (tried > 0 && failed === tried) {
    throw new Error(`None of the ${tried} check${tried === 1 ? "" : "s"} in this run could be made.`);
  }
}

/**
 * Tells the alert service (tools/notify) how the run went. It raises a problem in Teams when a
 * run fails, and when no run has reported for longer than tools/notify/config.json allows.
 * Never throws: an alert that cannot be sent must not change how the job itself ended.
 */
async function checkin(status: "ok" | "fail", detail?: string): Promise<void> {
  if (!process.argv.includes("--checkin")) return;
  try {
    const res = await fetch(`${process.env.SDC_NOTIFY_URL || "http://127.0.0.1:4016"}/checkin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "tracker-pr-link", status, detail }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    console.error(`[notify] could not reach sdc-notify: ${firstLine(e)}`);
  }
}

main()
  .then(() => checkin("ok"))
  .catch(async (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
    await checkin("fail", firstLine(e).slice(0, 300));
  })
  .finally(() => closeTrackerPools());
