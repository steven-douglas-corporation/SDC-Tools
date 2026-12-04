// What the Version History page shows, worked out from the rows of integration.deploy and
// integration.deploy_pull_request (tools/data-warehouse/sql/10_deploy_history.sql). No database
// and no server-only code here, so it can be tested on its own.

export const GITHUB_REPO_URL = "https://github.com/steven-douglas-corporation/SDC-Tools";

export type DeployOutcome = "ok" | "partial" | "failed";

/** integration.deploy, as the reader selects it. */
export interface DeployRow {
  deployId: string | number;
  startedAt: Date | string;
  durationMs: number;
  beforeCommit: string | null;
  targetCommit: string | null;
  afterCommit: string | null;
  outcome: string;
  errorMessage: string | null;
  steps: unknown;
  restarted: unknown;
  otherCommits: unknown;
  isApproximate: boolean;
}

/** integration.deploy_pull_request, as the reader selects it. */
export interface DeployPullRequestRow {
  deployId: string | number;
  number: number;
  title: string;
  author: string;
}

export interface DeployStep {
  step: string;
  ok: boolean;
  detail: string | null;
}

export interface DeployPullRequest {
  number: number;
  title: string;
  author: string;
  url: string;
}

export interface Deploy {
  id: string;
  startedAt: Date;
  durationMs: number;
  outcome: DeployOutcome;
  /** What stopped it, when it failed. */
  error: string | null;
  steps: DeployStep[];
  restarted: string[];
  pullRequests: DeployPullRequest[];
  /** Commits that reached master with no pull request. */
  otherCommits: number;
  /** The commit the server ended on, shortened, and where to see it. */
  commit: { short: string; url: string } | null;
  /** Everything that changed, on GitHub. Null when the server did not move. */
  compareUrl: string | null;
  /** Worked out later from git history, not recorded when it happened. */
  approximate: boolean;
}

const COMMIT = /^[0-9a-f]{40}$/;
const isCommit = (value: string | null): value is string => typeof value === "string" && COMMIT.test(value);

function readSteps(value: unknown): DeployStep[] {
  if (!Array.isArray(value)) return [];
  const steps: DeployStep[] = [];
  for (const item of value as Record<string, unknown>[]) {
    if (typeof item?.step !== "string") continue;
    steps.push({ step: item.step, ok: item.ok === true, detail: typeof item.detail === "string" ? item.detail : null });
  }
  return steps;
}

/** Deploys in the order the rows came, each with its pull requests in the order theirs came. */
export function shapeDeploys(rows: DeployRow[], pullRequestRows: DeployPullRequestRow[]): Deploy[] {
  const pullRequests = new Map<string, DeployPullRequest[]>();
  for (const pr of pullRequestRows) {
    const key = String(pr.deployId);
    const list = pullRequests.get(key) ?? [];
    list.push({ number: pr.number, title: pr.title, author: pr.author, url: `${GITHUB_REPO_URL}/pull/${pr.number}` });
    pullRequests.set(key, list);
  }
  return rows.map((row) => {
    const id = String(row.deployId);
    const moved = isCommit(row.beforeCommit) && isCommit(row.afterCommit) && row.beforeCommit !== row.afterCommit;
    return {
      id,
      startedAt: new Date(row.startedAt),
      durationMs: row.durationMs,
      // A value this code does not know is shown as the worst case, not hidden as the best.
      outcome: row.outcome === "ok" || row.outcome === "partial" ? row.outcome : "failed",
      error: row.errorMessage,
      steps: readSteps(row.steps),
      restarted: Array.isArray(row.restarted) ? row.restarted.filter((a): a is string => typeof a === "string") : [],
      pullRequests: pullRequests.get(id) ?? [],
      otherCommits: Array.isArray(row.otherCommits) ? row.otherCommits.length : 0,
      commit: isCommit(row.afterCommit)
        ? { short: row.afterCommit.slice(0, 7), url: `${GITHUB_REPO_URL}/commit/${row.afterCommit}` }
        : null,
      compareUrl: moved ? `${GITHUB_REPO_URL}/compare/${row.beforeCommit}...${row.afterCommit}` : null,
      approximate: row.isApproximate,
    };
  });
}

export const OUTCOME_LABEL: Record<DeployOutcome, string> = {
  ok: "Deployed",
  partial: "Deployed, with a problem",
  failed: "Failed",
};

/**
 * What the page calls a deploy. One worked out later from the server's git log is "Updated":
 * the code arrived then, but whether the build and restart worked was not recorded, so it is
 * not called Deployed.
 */
export const outcomeLabel = (deploy: Pick<Deploy, "outcome" | "approximate">): string =>
  deploy.approximate ? "Updated" : OUTCOME_LABEL[deploy.outcome];

/** "45 s", "1 min 30 s", "12 min". */
/** How large a pull request was, as integration.pull_request records it from git. */
export interface PullRequestSize {
  added: number;
  deleted: number;
  files: number;
}

/**
 * A pull request's size in a few characters: "+412 −38 · 12 files". The minus is a real minus
 * sign, the width of the plus, so a column of these lines up.
 */
export function sizeLabel(size: PullRequestSize): string {
  const count = (n: number) => Math.max(0, Math.round(n) || 0);
  const files = count(size.files);
  // Nothing but binary files (an icon, a spreadsheet): GitHub counts no lines, and "+0 −0" reads as "nothing changed".
  if (files > 0 && count(size.added) === 0 && count(size.deleted) === 0)
    return `${files.toLocaleString("en-US")} file${files === 1 ? "" : "s"}`;
  return `+${count(size.added).toLocaleString("en-US")} −${count(size.deleted).toLocaleString("en-US")} · ${files.toLocaleString("en-US")} file${files === 1 ? "" : "s"}`;
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 || minutes >= 10 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

// SDC's local time, named rather than taken from the server (see lib/audit-time.ts).
const DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});
const TIME = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });

export const formatDeployDay = (at: Date): string => DAY.format(at);
export const formatDeployTime = (at: Date): string => TIME.format(at);

/** A pull request merged before the server's updates were recorded, as integration.pull_request has it. */
export interface EarlierPullRequestRow {
  number: number;
  title: string;
  author: string;
  mergedAt: Date | string;
}

/** One day of them, as the page lists it. */
export interface EarlierDay {
  day: string;
  pullRequests: DeployPullRequest[];
}

/** Earlier pull requests under the day they reached master (SDC's date), keeping their order. */
export function groupEarlierByDay(rows: EarlierPullRequestRow[]): EarlierDay[] {
  const days: EarlierDay[] = [];
  for (const row of rows) {
    const at = new Date(row.mergedAt);
    if (Number.isNaN(at.getTime())) continue;
    const day = formatDeployDay(at);
    const pr = {
      number: Number(row.number),
      title: row.title,
      author: row.author,
      url: `${GITHUB_REPO_URL}/pull/${row.number}`,
    };
    const last = days[days.length - 1];
    if (last && last.day === day) last.pullRequests.push(pr);
    else days.push({ day, pullRequests: [pr] });
  }
  return days;
}

/** Deploys under the day they happened on, keeping their order. */
export function groupByDay(deploys: Deploy[]): { day: string; deploys: Deploy[] }[] {
  const days: { day: string; deploys: Deploy[] }[] = [];
  for (const deploy of deploys) {
    const day = formatDeployDay(deploy.startedAt);
    const last = days[days.length - 1];
    if (last && last.day === day) last.deploys.push(deploy);
    else days.push({ day, deploys: [deploy] });
  }
  return days;
}
