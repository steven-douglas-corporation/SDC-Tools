import Link from "next/link";
import { redirect } from "next/navigation";
import { PageTitle, SectionTitle } from "@/components/ui/Typography";
import { PAGE_SHELL, card } from "@/components/ui/classnames";
import { auth } from "@/lib/auth";
import { warehouseConfigured } from "@/lib/data-warehouse";
import { DeveloperActivity } from "@/components/DeveloperActivity";
import {
  deployTablesMissing,
  readDeployHistory,
  readEarlierPullRequests,
  readPullRequestSizes,
  readPullRequests,
  type DeployHistory,
} from "@/lib/deploy-history";
import {
  MEASURES,
  PERIODS,
  ROWS,
  activityGrid,
  filterLabel,
  filteredPullRequests,
  pick,
  readFilter,
  type ActivityGrid,
  type TopicOf,
} from "@/lib/developer-activity-shape";
import {
  formatDeployTime,
  formatDuration,
  groupByDay,
  groupEarlierByDay,
  outcomeLabel,
  sizeLabel,
  type Deploy,
  type DeployOutcome,
  type EarlierDay,
  type PullRequestSize,
} from "@/lib/deploy-history-shape";
import { hasPermission } from "@/lib/permissions";
import { trackerConfigured, trackerDb } from "@/modules/tracker/db";
import { pullRequestTopics } from "@/modules/tracker/service/topics";

// ── Version History (2026-12-03) ─────────────────────────────────────────────
//
// What was deployed to the server and when: one entry per deploy the server updater made,
// newest first, with the pull requests it carried. "Is my change live yet?" is answered here
// instead of by asking whoever merged it.
//
// Nothing here is typed into the app. The updater records each deploy as it makes it
// (scripts/deploy-record.js at the repository root) and copies it into the DataWarehouse
// (integration.deploy); this page only reads that. See docs/RUNBOOK.md, "Deploy history".
//
// Open to everyone who is signed in, so it has no row in ROUTE_PERMISSIONS: it shows pull
// request titles and who wrote them, which every developer already sees on GitHub, and no
// company data. The one thing held back is the raw text of a failure (a command line and the
// first line of its error), shown only to those who may read the Audit Log.
//
// Each pull request in the log carries its topic (Internal Projects keeps these; one topic to a
// pull request), shown to everyone. Its size (lines added and removed, files) is a number
// beside a person's name, so like the summary by developer it is shown only to those who may
// read the Audit Log.

/**
 * Enough to cover several months at SDC's pace (it has run at about a hundred updates a month);
 * the page says so when there are more.
 */
const LOAD_LIMIT = 500;

export default async function VersionHistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ by?: string; count?: string; rows?: string; dev?: string; at?: string }>;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const showFailureText = hasPermission(session.user.role, "audit-log:view");
  // The summary by developer names people against a count of their work, so it is shown only
  // to those who may read the Audit Log, not to everyone who may open this page.
  const showActivity = showFailureText;
  const params = await searchParams;
  const period = pick(params.by, PERIODS);
  const measure = pick(params.count, MEASURES);
  // A click on the grid: one developer, one period, or a cell (both). Only for those who can
  // see the grid, so the address cannot be used to pick a person's work out of the log.
  const filter = showActivity ? readFilter(params.dev, params.at) : null;
  /** The pull requests the filter picks out. Null when there is no filter, or no grid to click. */
  let only: number[] | null = null;

  let history: DeployHistory | null = null;
  let problem: string | null = null;
  let activity: ActivityGrid | null = null;
  /** Each pull request's topic. Null when Internal Projects cannot say, and the grid is by developer only. */
  let topics: TopicOf | null = null;
  /** Each listed pull request's size. Null when it is not shown to this reader, or cannot be read. */
  let sizes: Map<number, PullRequestSize> | null = null;
  /** Pull requests merged before the server's updates were recorded, under the day they reached master. */
  let earlier: EarlierDay[] = [];
  let rows = pick(params.rows, ROWS);
  if (!warehouseConfigured()) {
    problem = "This copy of the app is not connected to the DataWarehouse (DATAWAREHOUSE_URL is not set).";
  } else {
    try {
      // The topics are kept by Internal Projects, in its own database login. Without them (not
      // set up here, or its topics table not created yet) the log shows none and the grid is by
      // developer. Its own try: a problem with topics must not take the history down with it.
      if (trackerConfigured()) {
        try {
          topics = await pullRequestTopics(trackerDb);
        } catch (err) {
          console.error("[version-history] topics could not be read:", err instanceof Error ? err.message : err);
        }
      }
      if (!topics) rows = "developer";
      if (showActivity) {
        // Its own try: a problem with the summary must not take the history down with it.
        try {
          const merged = await readPullRequests();
          if (merged) {
            const topicOf = rows === "topic" ? topics : null;
            activity = activityGrid(merged, period, new Date(), topicOf);
            if (filter) only = filteredPullRequests(merged, period, filter, new Date(), topicOf);
          }
        } catch (err) {
          console.error("[version-history] developer summary failed:", err);
        }
      }
      history = await readDeployHistory(LOAD_LIMIT, only ?? undefined);
      // Only under the oldest update: when the list above is cut short, these do not follow it.
      if (history.total <= history.deploys.length) {
        try {
          earlier = groupEarlierByDay(await readEarlierPullRequests(only ?? undefined));
        } catch (err) {
          console.error("[version-history] earlier pull requests could not be read:", err);
        }
      }
      if (showActivity) {
        try {
          sizes = await readPullRequestSizes([
            ...new Set([
              ...history.deploys.flatMap((d) => d.pullRequests.map((pr) => pr.number)),
              ...earlier.flatMap((d) => d.pullRequests.map((pr) => pr.number)),
            ]),
          ]);
        } catch (err) {
          console.error("[version-history] sizes could not be read:", err instanceof Error ? err.message : err);
        }
      }
    } catch (err) {
      problem = deployTablesMissing(err)
        ? "Deploy history is not set up in the DataWarehouse yet. An administrator sets it up once: see docs/RUNBOOK.md, “Deploy history”."
        : "Deploy history could not be read from the DataWarehouse just now. Try again in a minute.";
      if (!deployTablesMissing(err)) console.error("[version-history] read failed:", err);
    }
  }

  const days = history ? groupByDay(history.deploys) : [];
  const filtered = filter !== null && only !== null;
  const onlySet = filtered ? new Set(only) : null;
  const view = `/admin/version-history?by=${period}&count=${measure}${rows === "developer" ? "&rows=developer" : ""}`;
  // A topic in the log filters the log to that topic, exactly as clicking its row in the grid
  // does. Only where there is a grid to click: the filter is not offered to anyone else.
  const topicHref = activity
    ? (topic: string) =>
        `/admin/version-history?by=${period}&count=${measure}&rows=topic&dev=${encodeURIComponent(topic)}`
    : null;

  return (
    <div className={PAGE_SHELL}>
      <PageTitle className="mb-1">Version History</PageTitle>
      <p className="mb-6 max-w-3xl text-sm text-sdc-gray-600">
        Every update to SDC Tools on the server, newest first, with the changes it included. A change is live once it
        appears here as Deployed.
        {history && history.total > history.deploys.length
          ? ` Showing the latest ${history.deploys.length.toLocaleString()} of ${history.total.toLocaleString()}.`
          : ""}
      </p>

      {problem && (
        <p className="max-w-3xl rounded-md border border-sdc-border bg-sdc-yellow-bg px-4 py-3 text-sm text-sdc-yellow-text">
          {problem}
        </p>
      )}

      {activity && (
        <DeveloperActivity
          grid={activity}
          measure={measure}
          basePath="/admin/version-history"
          filter={filtered ? filter : null}
          rows={rows}
          canShowTopics={topics !== null}
        />
      )}

      {filtered && filter && (
        <p className="mb-5 flex max-w-[900px] flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-sdc-blue bg-sdc-blue-light px-4 py-2.5 text-sm text-sdc-navy">
          <span>
            Showing only <span className="font-semibold">{filterLabel(filter, period)}</span>:{" "}
            {only!.length.toLocaleString()} pull request{only!.length === 1 ? "" : "s"} in{" "}
            {(history?.total ?? 0).toLocaleString()} update{history?.total === 1 ? "" : "s"}.
          </span>
          <Link href={view} scroll={false} className="font-semibold text-sdc-blue-dark underline underline-offset-2">
            Show everything
          </Link>
        </p>
      )}

      {filtered && history && history.deploys.length === 0 && earlier.length === 0 && (
        <p className="max-w-3xl text-sm text-sdc-gray-600">No pull requests match.</p>
      )}

      {!filtered && history && history.deploys.length === 0 && earlier.length === 0 && (
        <p className="max-w-3xl text-sm text-sdc-gray-600">
          No updates have been recorded yet. The first one will appear here after the next change is deployed.
        </p>
      )}

      <div className="flex max-w-[900px] flex-col gap-8">
        {days.map(({ day, deploys }) => (
          <section key={day} className="flex min-w-0 flex-col gap-3">
            <SectionTitle>{day}</SectionTitle>
            {deploys.map((deploy) => (
              <DeployCard
                key={deploy.id}
                deploy={deploy}
                showFailureText={showFailureText}
                only={onlySet}
                topics={topics}
                topicHref={topicHref}
                sizes={sizes}
              />
            ))}
          </section>
        ))}
        {earlier.length > 0 && (
          <p className="-mb-3 max-w-3xl border-t border-sdc-border pt-5 text-sm text-sdc-gray-600">
            <span className="font-semibold text-sdc-navy">Before updates were recorded.</span> The server began
            recording its updates on 4 October 2026. These changes were merged before that, so they are listed by the
            day they reached master, from GitHub’s history.
          </p>
        )}
        {earlier.map(({ day, pullRequests }) => (
          <section key={`earlier ${day}`} className="flex min-w-0 flex-col gap-3">
            <SectionTitle>{day}</SectionTitle>
            <EarlierCard prs={pullRequests} topics={topics} topicHref={topicHref} sizes={sizes} />
          </section>
        ))}
      </div>
    </div>
  );
}

const OUTCOME_STYLE: Record<DeployOutcome, string> = {
  ok: "border-sdc-border bg-sdc-green-bg text-sdc-green-text",
  partial: "border-sdc-border bg-sdc-yellow-bg text-sdc-yellow-text",
  failed: "border-sdc-border bg-sdc-red-bg text-sdc-red-text",
};

/** A deploy worked out later from git history: neither green nor red, because the outcome is not known. */
const APPROXIMATE_STYLE = "border-sdc-border bg-sdc-gray-100 text-sdc-gray-600";

const LINK = "text-sdc-blue-dark underline-offset-2 hover:underline";
const TAG = "rounded-full border border-sdc-border bg-sdc-gray-100 px-2 py-px text-xs text-sdc-gray-600";

/** The pull requests of one card: number, title, topic, who wrote it and, where shown, its size. */
function PullRequestList({
  prs,
  topics,
  topicHref,
  sizes,
}: {
  prs: { number: number; title: string; author: string; url: string }[];
  /** Each pull request's topic. One with none shows no tag: "No topic" on every such line is noise. */
  topics: TopicOf | null;
  /** Where a click on a topic goes. Null when the topic is shown but cannot be clicked. */
  topicHref: ((topic: string) => string) | null;
  /** Each pull request's size. Null when sizes are not shown. */
  sizes: Map<number, PullRequestSize> | null;
}) {
  return (
    <ul className="flex flex-col gap-1.5">
      {prs.map((pr) => {
        const topic = topics?.get(pr.number) ?? null;
        const size = sizes?.get(pr.number) ?? null;
        return (
          <li key={pr.number} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm text-sdc-navy">
            <a
              href={pr.url}
              target="_blank"
              rel="noreferrer"
              className={`shrink-0 tabular-nums ${LINK}`}
              aria-label={`Pull request ${pr.number} on GitHub`}
            >
              #{pr.number}
            </a>
            <span className="min-w-0 break-words">{pr.title}</span>
            {topic &&
              (topicHref ? (
                <Link
                  href={topicHref(topic)}
                  scroll={false}
                  className={`${TAG} hover:border-sdc-blue hover:text-sdc-navy`}
                  title={`Show only ${topic}`}
                >
                  {topic}
                </Link>
              ) : (
                <span className={TAG}>{topic}</span>
              ))}
            <span className="text-xs text-sdc-muted">{pr.author}</span>
            {size && (
              <span
                className="whitespace-nowrap text-xs tabular-nums text-sdc-muted"
                title={`${size.added.toLocaleString()} lines added, ${size.deleted.toLocaleString()} removed, in ${size.files.toLocaleString()} file${size.files === 1 ? "" : "s"}`}
              >
                {sizeLabel(size)}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The pull requests merged on one day before the server's updates were recorded. There is no
 * update to put them under, so the day they reached master is all that is said.
 */
function EarlierCard({
  prs,
  topics,
  topicHref,
  sizes,
}: {
  prs: { number: number; title: string; author: string; url: string }[];
  topics: TopicOf | null;
  topicHref: ((topic: string) => string) | null;
  sizes: Map<number, PullRequestSize> | null;
}) {
  return (
    <article className={`${card("p-4")} flex flex-col gap-3`}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${APPROXIMATE_STYLE}`}>Merged</span>
        <span className="text-xs text-sdc-muted">
          reached master on this day; when it reached the server was not recorded
        </span>
      </header>
      <PullRequestList prs={prs} topics={topics} topicHref={topicHref} sizes={sizes} />
    </article>
  );
}

function DeployCard({
  deploy,
  showFailureText,
  only,
  topics,
  topicHref,
  sizes,
}: {
  deploy: Deploy;
  showFailureText: boolean;
  /** With a filter on: the pull requests to list. The update's others are counted, not listed. */
  only: Set<number> | null;
  /** Each pull request's topic. One with none shows no tag: "No topic" on every such line is noise. */
  topics: TopicOf | null;
  /** Where a click on a topic goes. Null when the topic is shown but cannot be clicked. */
  topicHref: ((topic: string) => string) | null;
  /** Each pull request's size. Null when sizes are not shown. */
  sizes: Map<number, PullRequestSize> | null;
}) {
  const failedSteps = deploy.steps.filter((s) => !s.ok);
  const listed = only ? deploy.pullRequests.filter((pr) => only.has(pr.number)) : deploy.pullRequests;
  const hidden = deploy.pullRequests.length - listed.length;
  const link = LINK;
  return (
    <article className={`${card("p-4")} flex flex-col gap-3`}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="text-sm font-semibold tabular-nums text-sdc-navy">{formatDeployTime(deploy.startedAt)}</span>
        <span
          className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
            deploy.approximate ? APPROXIMATE_STYLE : OUTCOME_STYLE[deploy.outcome]
          }`}
        >
          {outcomeLabel(deploy)}
        </span>
        {!deploy.approximate && (
          <span className="text-xs text-sdc-muted">took {formatDuration(deploy.durationMs)}</span>
        )}
        {deploy.approximate && (
          <span className="text-xs text-sdc-muted">
            from the server’s own log, before updates were recorded here; whether the build and restart worked is not
            known
          </span>
        )}
        {deploy.commit && (
          <a
            href={deploy.compareUrl ?? deploy.commit.url}
            target="_blank"
            rel="noreferrer"
            className={`ml-auto font-mono text-xs ${link}`}
            title={deploy.compareUrl ? "Everything that changed, on GitHub" : "This version, on GitHub"}
          >
            {deploy.commit.short}
          </a>
        )}
      </header>

      {deploy.outcome === "failed" && (
        <p className="text-sm text-sdc-red-text">
          This update did not finish
          {deploy.compareUrl ? "" : ", so the server stayed on the version it had"}.
          {showFailureText && deploy.error ? ` ${deploy.error}` : ""}
        </p>
      )}
      {failedSteps.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm text-sdc-yellow-text">
          {failedSteps.map((s, i) => (
            <li key={i}>
              <span className="font-semibold">{s.step}</span> did not work.
              {showFailureText && s.detail ? ` ${s.detail}` : ""}
            </li>
          ))}
        </ul>
      )}

      {listed.length > 0 ? (
        <PullRequestList prs={listed} topics={topics} topicHref={topicHref} sizes={sizes} />
      ) : (
        <p className="text-sm text-sdc-muted">
          {deploy.otherCommits > 0 ? "No pull requests." : "No pull requests were listed for this update."}
        </p>
      )}
      {hidden > 0 && (
        <p className="text-xs text-sdc-muted">
          and {hidden.toLocaleString()} other change{hidden === 1 ? "" : "s"} in this update, not shown.
        </p>
      )}

      {(deploy.otherCommits > 0 || deploy.restarted.length > 0) && (
        <p className="text-xs text-sdc-muted">
          {deploy.otherCommits > 0
            ? `${deploy.otherCommits} change${deploy.otherCommits === 1 ? "" : "s"} made without a pull request. `
            : ""}
          {deploy.restarted.length > 0 ? `Restarted: ${deploy.restarted.join(", ")}.` : ""}
        </p>
      )}
    </article>
  );
}
