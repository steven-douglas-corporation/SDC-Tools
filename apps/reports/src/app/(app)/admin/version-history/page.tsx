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
        appears here; an update that did not work is marked.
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
        <p className="mb-5 flex max-w-[1100px] flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-sdc-blue bg-sdc-blue-light px-4 py-2.5 text-sm text-sdc-navy">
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

      <div className="flex max-w-[1100px] flex-col gap-6">
        {days.map(({ day, deploys }) => (
          <section key={day} className="flex min-w-0 flex-col gap-2">
            <SectionTitle>{day}</SectionTitle>
            <div className={`${card("p-0")} divide-y divide-sdc-border-soft`}>
              {deploys.map((deploy) => (
                <DeployBand
                  key={deploy.id}
                  deploy={deploy}
                  showFailureText={showFailureText}
                  only={onlySet}
                  topics={topics}
                  topicHref={topicHref}
                  sizes={sizes}
                />
              ))}
            </div>
          </section>
        ))}
        {earlier.length > 0 && (
          <p className="-mb-2 max-w-3xl border-t border-sdc-border pt-5 text-sm text-sdc-gray-600">
            <span className="font-semibold text-sdc-navy">Before updates were recorded.</span> The server began
            recording its updates on 4 October 2026. These changes were merged before that, so they are listed by the
            day they reached master, from GitHub’s history.
          </p>
        )}
        {earlier.map(({ day, pullRequests }) => (
          <section key={`earlier ${day}`} className="flex min-w-0 flex-col gap-2">
            <SectionTitle>{day}</SectionTitle>
            <div className={card("p-0")}>
              <EarlierBand prs={pullRequests} topics={topics} topicHref={topicHref} sizes={sizes} />
            </div>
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

const LINK = "text-sdc-blue-dark underline-offset-2 hover:underline";
const TAG =
  "inline-block max-w-full truncate rounded-full border border-sdc-border bg-sdc-gray-100 px-2 py-px align-bottom text-xs text-sdc-gray-600";

// ── The log, one row to a change ─────────────────────────────────────────────
//
// A day is one card. In it each update to the server is a band: the time on the left, its
// changes beside it, a link to everything that changed on the right. Each change is one row
// whose parts stand in columns (title, topic, who, size), so the eye runs down a column
// instead of hunting along each line.
//
// What is the same for nearly every update is not repeated on every one: an update that worked
// carries no "Deployed" mark (only one that did not is marked), and how long it took and what
// it restarted are on the time and the link for whoever hovers, and read out to a screen reader.

/** The columns of a change, from the medium width up. Below that the parts wrap under the title. */
const ROW_WITH_SIZE = "md:grid md:grid-cols-[minmax(0,1fr)_12rem_8rem_9.5rem] md:gap-x-3";
const ROW_NO_SIZE = "md:grid md:grid-cols-[minmax(0,1fr)_12rem_8rem] md:gap-x-3";

type ListedPullRequest = { number: number; title: string; author: string; url: string };

interface Shown {
  /** Each pull request's topic. One with none shows no tag. */
  topics: TopicOf | null;
  /** Where a click on a topic goes. Null when the topic is shown but cannot be clicked. */
  topicHref: ((topic: string) => string) | null;
  /** Each pull request's size. Null when sizes are not shown to this reader. */
  sizes: Map<number, PullRequestSize> | null;
}

/** The changes of one band: title (the link to GitHub), topic, who wrote it and, where shown, its size. */
function PullRequestRows({ prs, topics, topicHref, sizes }: { prs: ListedPullRequest[] } & Shown) {
  return (
    <ul className="flex min-w-0 flex-col gap-1">
      {prs.map((pr) => {
        const topic = topics?.get(pr.number) ?? null;
        const size = sizes?.get(pr.number) ?? null;
        return (
          <li
            key={pr.number}
            className={`flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm ${sizes ? ROW_WITH_SIZE : ROW_NO_SIZE}`}
          >
            <a
              href={pr.url}
              target="_blank"
              rel="noreferrer"
              className="min-w-0 break-words text-sdc-navy underline-offset-2 hover:text-sdc-blue-dark hover:underline"
              title={`Pull request ${pr.number}, on GitHub`}
            >
              {pr.title} <span className="text-xs text-sdc-muted tabular-nums">#{pr.number}</span>
            </a>
            <span className="min-w-0">
              {topic &&
                (topicHref ? (
                  <Link
                    href={topicHref(topic)}
                    scroll={false}
                    className={`${TAG} hover:border-sdc-blue hover:text-sdc-navy`}
                    title={`${topic}. Click to show only this topic.`}
                  >
                    {topic}
                  </Link>
                ) : (
                  <span className={TAG} title={topic}>
                    {topic}
                  </span>
                ))}
            </span>
            <span className="min-w-0 truncate text-xs text-sdc-muted" title={pr.author}>
              {pr.author}
            </span>
            {sizes && (
              <span
                className="text-xs whitespace-nowrap text-sdc-muted tabular-nums md:text-right"
                title={
                  size
                    ? `${size.added.toLocaleString()} lines added, ${size.deleted.toLocaleString()} removed, in ${size.files.toLocaleString()} file${size.files === 1 ? "" : "s"}`
                    : undefined
                }
              >
                {size ? sizeLabel(size) : ""}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** One band of a day's card: what stands on the left, the changes, and what stands on the right. */
function Band({
  left,
  right,
  children,
}: {
  left: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-2.5 sm:flex-nowrap">
      <div className="w-[4.75rem] shrink-0">{left}</div>
      <div className="flex min-w-0 flex-1 basis-full flex-col gap-1 sm:basis-0">{children}</div>
      {right && <div className="shrink-0 text-right">{right}</div>}
    </div>
  );
}

/**
 * The pull requests merged on one day before the server's updates were recorded. There is no
 * update to put them under, so the day they reached master is all that is said.
 */
function EarlierBand({ prs, ...shown }: { prs: ListedPullRequest[] } & Shown) {
  return (
    <Band
      left={
        <span
          className="text-xs font-semibold text-sdc-gray-600"
          title="Reached master on this day. When it reached the server was not recorded."
        >
          Merged
        </span>
      }
    >
      <PullRequestRows prs={prs} {...shown} />
    </Band>
  );
}

function DeployBand({
  deploy,
  showFailureText,
  only,
  ...shown
}: {
  deploy: Deploy;
  showFailureText: boolean;
  /** With a filter on: the pull requests to list. The update's others are counted, not listed. */
  only: Set<number> | null;
} & Shown) {
  const failedSteps = deploy.steps.filter((s) => !s.ok);
  const listed = only ? deploy.pullRequests.filter((pr) => only.has(pr.number)) : deploy.pullRequests;
  const hidden = deploy.pullRequests.length - listed.length;
  // What used to be printed on every update, now said once to whoever asks.
  const about = deploy.approximate
    ? "From the server's own log, before updates were recorded here. Whether the build and restart worked is not known."
    : [
        `${outcomeLabel(deploy)}. Took ${formatDuration(deploy.durationMs)}.`,
        deploy.restarted.length > 0 ? `Restarted: ${deploy.restarted.join(", ")}.` : "",
      ]
        .filter(Boolean)
        .join(" ");
  const marked = !deploy.approximate && deploy.outcome !== "ok";
  return (
    <Band
      left={
        <>
          <span className="text-sm font-semibold whitespace-nowrap text-sdc-navy tabular-nums" title={about}>
            {formatDeployTime(deploy.startedAt)}
          </span>
          <span className="sr-only"> {about}</span>
          {marked && (
            <span
              className={`mt-1 block w-fit rounded-full border px-2 py-px text-xs font-semibold ${OUTCOME_STYLE[deploy.outcome]}`}
            >
              {outcomeLabel(deploy)}
            </span>
          )}
          {deploy.approximate && <span className="block text-xs text-sdc-muted">from the log</span>}
        </>
      }
      right={
        deploy.commit && (
          <a
            href={deploy.compareUrl ?? deploy.commit.url}
            target="_blank"
            rel="noreferrer"
            className={`text-xs whitespace-nowrap ${LINK}`}
            title={`${deploy.compareUrl ? "Everything that changed in this update" : "This version"}, on GitHub (${deploy.commit.short}). ${about}`}
          >
            View changes
          </a>
        )
      }
    >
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
        <PullRequestRows prs={listed} {...shown} />
      ) : (
        <p className="text-sm text-sdc-muted">
          {deploy.otherCommits > 0 ? "No pull requests." : "No pull requests were listed for this update."}
        </p>
      )}
      {(hidden > 0 || deploy.otherCommits > 0) && (
        <p className="text-xs text-sdc-muted">
          {hidden > 0
            ? `and ${hidden.toLocaleString()} other change${hidden === 1 ? "" : "s"} in this update, not shown. `
            : ""}
          {deploy.otherCommits > 0
            ? `${deploy.otherCommits} change${deploy.otherCommits === 1 ? "" : "s"} made without a pull request.`
            : ""}
        </p>
      )}
    </Band>
  );
}
