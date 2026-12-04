import Link from "next/link";
import { SectionTitle } from "@/components/ui/Typography";
import { card } from "@/components/ui/classnames";
import {
  MEASURES,
  MEASURE_LABEL,
  PERIODS,
  ROWS,
  SHADES,
  shadeOf,
  type ActivityFilter,
  type ActivityGrid,
  type Measure,
  type Period,
  type Rows,
} from "@/lib/developer-activity-shape";

// The summary at the top of Version History: developers down the side, weeks or months across,
// each cell the pull requests they merged to master or the lines those changed.
//
// A table, not a drawing: every cell holds its number, so the colour only helps the eye find
// the busy patches and nothing is said by colour alone. One hue, pale to dark, because the
// cells say "how much" and nothing else.
//
// The three switches are links that change the address (?by=month&count=lines), so the page
// needs no script to work and a view can be bookmarked or sent to someone. Each is one joined
// control with its question written in front of it (Count, Group by, Period), so it reads as
// one choice among its options and not as six loose buttons. What is counted comes first,
// then how it is grouped.
//
// Everything in the grid is a link too. A cell filters the log of updates below it to that
// developer in that period; a name, to that developer; a column's heading, to that period.
// Clicking what is already chosen clears it. The choice is in the address as well (&dev=…&at=…).

/** Pale to dark, one hue. The last two are dark enough to need white text. */
const SHADE: readonly string[] = [
  "bg-white text-sdc-muted",
  "bg-sdc-blue-light text-sdc-navy",
  "bg-sdc-blue-100 text-sdc-navy",
  "bg-[#5ea3d9] text-sdc-navy",
  "bg-sdc-blue text-white",
  "bg-sdc-blue-dark text-white",
];

const count = (n: number) => n.toLocaleString("en-US");

/** A name or a column heading that can be clicked: plain until hovered, so the grid stays quiet. */
const PICK = "rounded-sm underline-offset-2 hover:text-sdc-blue-dark hover:underline";
/** The chosen cell, and the cells of a chosen row or column. An outline, so the shade is untouched. */
const RING_ON = "outline outline-2 outline-offset-1 outline-sdc-navy";
const RING_WITHIN = "outline outline-1 outline-sdc-navy/60";

/** A filter as the end of an address. Empty for none. */
function pickQuery(filter: ActivityFilter | null): string {
  if (!filter) return "";
  return (
    (filter.developer ? `&dev=${encodeURIComponent(filter.developer)}` : "") +
    (filter.periodKey ? `&at=${filter.periodKey}` : "")
  );
}

// Said without "By": the word in front of each switch already asks the question.
const ROWS_OPTION: Record<Rows, string> = { topic: "Topic", developer: "Developer" };
const PERIOD_OPTION: Record<Period, string> = { week: "Week", month: "Month" };

function Switch<T extends string>({
  label,
  options,
  labels,
  current,
  href,
}: {
  label: string;
  options: readonly T[];
  labels: Record<T, string>;
  current: T;
  href: (value: T) => string;
}) {
  return (
    <div role="group" aria-label={label} className="flex items-center gap-1.5">
      <span aria-hidden="true" className="text-xs font-medium text-sdc-muted">
        {label}
      </span>
      <div className="inline-flex overflow-hidden rounded-md border border-sdc-border">
        {options.map((value, i) => (
          <Link
            key={value}
            href={href(value)}
            scroll={false}
            aria-current={value === current ? "true" : undefined}
            className={`px-2.5 py-1 text-xs whitespace-nowrap ${i > 0 ? "border-l border-sdc-border" : ""} ${
              value === current
                ? "bg-sdc-blue-light font-semibold text-sdc-navy"
                : "bg-white text-sdc-gray-600 hover:bg-sdc-gray-100 hover:text-sdc-navy"
            }`}
          >
            {labels[value]}
          </Link>
        ))}
      </div>
    </div>
  );
}

export function DeveloperActivity({
  grid,
  measure,
  basePath,
  filter,
  rows,
  canShowTopics,
}: {
  grid: ActivityGrid;
  measure: Measure;
  /** What the rows are: developers or topics. */
  rows: Rows;
  /** False when the topics could not be read, and the switch to them is left out. */
  canShowTopics: boolean;
  /** The page's own address, which the switches add their choices to. */
  basePath: string;
  /** What the log below is filtered to, if anything: shown here as the chosen cell, row or column. */
  filter: ActivityFilter | null;
}) {
  // A switch keeps the developer chosen but drops the period: a week is not a month.
  // Topics are what the grid shows unless told otherwise, so only developers are said in the address.
  const rowsQuery = (r: Rows) => (r === "developer" ? "&rows=developer" : "");
  const href = (by: Period, of: Measure) => {
    const keep = filter && (by === grid.period ? filter : { developer: filter.developer, periodKey: null });
    return `${basePath}?by=${by}&count=${of}${rowsQuery(rows)}${pickQuery(keep)}`;
  };
  // Changing what the rows are keeps the period chosen but drops the row: a developer is not a topic.
  const rowsHref = (r: Rows) =>
    `${basePath}?by=${grid.period}&count=${measure}${rowsQuery(r)}${pickQuery(
      filter && r !== rows ? { developer: null, periodKey: filter.periodKey } : filter,
    )}`;
  const view = `${basePath}?by=${grid.period}&count=${measure}${rowsQuery(rows)}`;
  const byTopic = rows === "topic";
  /** Where a click leads: to that choice, or back to everything when it is already the choice. */
  const choose = (developer: string | null, periodKey: string | null) =>
    filter?.developer === developer && filter?.periodKey === periodKey
      ? view
      : `${view}${pickQuery({ developer, periodKey })}`;
  const chosen = (developer: string | null, periodKey: string | null) =>
    filter !== null && filter.developer === developer && filter.periodKey === periodKey;
  /** Inside the chosen row or column, when it is a whole row or column that is chosen. */
  const within = (developer: string, periodKey: string) =>
    filter !== null &&
    ((filter.developer === developer && filter.periodKey === null) ||
      (filter.periodKey === periodKey && filter.developer === null));
  const max = grid.max[measure];
  const unit = measure === "prs" ? "pull requests merged" : "lines changed";
  const grand = grid.totals.reduce((sum, t) => sum + t[measure], 0);

  return (
    <section className={`${card("p-4")} mb-8 flex w-fit max-w-full min-w-0 flex-col gap-3`}>
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SectionTitle>{byTopic ? "Changes by topic" : "Changes by developer"}</SectionTitle>
        <div className="ml-auto flex flex-wrap gap-x-5 gap-y-2">
          <Switch
            label="Count"
            options={MEASURES}
            labels={MEASURE_LABEL}
            current={measure}
            href={(of) => href(grid.period, of)}
          />
          {canShowTopics && (
            <Switch label="Group by" options={ROWS} labels={ROWS_OPTION} current={rows} href={rowsHref} />
          )}
          <Switch
            label="Period"
            options={PERIODS}
            labels={PERIOD_OPTION}
            current={grid.period}
            href={(by) => href(by, measure)}
          />
        </div>
      </header>

      {/* Above the numbers, not under them: it is to be read before the grid is. */}
      <p className="w-0 min-w-full rounded-md border border-sdc-border bg-sdc-yellow-bg px-3 py-2 text-sm text-sdc-yellow-text">
        This is not a competition, and it is not indicative of code or feature quality. It shows where changes landed
        and when, nothing more.
      </p>

      {grid.developers.length === 0 ? (
        <p className="text-sm text-sdc-gray-600">No pull requests have been recorded yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="border-separate border-spacing-[2px] text-xs tabular-nums">
            <caption className="sr-only">
              {MEASURE_LABEL[measure]} merged to master, by {byTopic ? "topic" : "developer"} and {grid.period}
            </caption>
            <thead>
              <tr>
                <th scope="col" className="pr-3 text-left font-semibold text-sdc-navy">
                  {byTopic ? "Topic" : "Developer"}
                </th>
                {grid.periods.map((p) => (
                  <th
                    key={p.key}
                    scope="col"
                    className="min-w-[3.25rem] px-1 pb-1 text-center font-medium whitespace-nowrap text-sdc-gray-600"
                  >
                    <Link
                      href={choose(null, p.key)}
                      scroll={false}
                      title={`${p.title}. Click to show only this ${grid.period} below.`}
                      aria-current={chosen(null, p.key) ? "true" : undefined}
                      className={`${PICK} ${chosen(null, p.key) ? "font-semibold text-sdc-blue-dark underline" : ""}`}
                    >
                      {p.label}
                    </Link>
                  </th>
                ))}
                <th scope="col" className="pl-3 text-right font-semibold text-sdc-navy">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {grid.developers.map((dev) => (
                <tr key={dev.name}>
                  <th
                    scope="row"
                    className="max-w-[14rem] truncate pr-3 text-left font-medium whitespace-nowrap text-sdc-navy"
                  >
                    <Link
                      href={choose(dev.name, null)}
                      scroll={false}
                      title={
                        byTopic
                          ? `Click to show only the changes on ${dev.name} below.`
                          : `Click to show only ${dev.name}'s changes below.`
                      }
                      aria-current={chosen(dev.name, null) ? "true" : undefined}
                      className={`${PICK} ${chosen(dev.name, null) ? "font-semibold text-sdc-blue-dark underline" : ""}`}
                    >
                      {dev.name}
                    </Link>
                  </th>
                  {dev.cells.map((cell, i) => {
                    const value = cell[measure];
                    const key = grid.periods[i]!.key;
                    const says = `${dev.name}, ${grid.periods[i]!.title}: ${count(cell.prs)} pull request${
                      cell.prs === 1 ? "" : "s"
                    }, ${count(cell.lines)} lines changed`;
                    const shape = `h-7 rounded-[4px] text-center ${SHADE[shadeOf(value, max)]} ${
                      value === 0 ? "border border-sdc-border" : ""
                    }`;
                    // Nothing to filter to in an empty cell, so it is not a link.
                    if (cell.prs === 0) {
                      return (
                        <td key={key} title={says} className={`${shape} px-1.5`}>
                          <span aria-label="none">·</span>
                        </td>
                      );
                    }
                    const on = chosen(dev.name, key);
                    return (
                      <td
                        key={key}
                        className={`${shape} p-0 ${on ? RING_ON : within(dev.name, key) ? RING_WITHIN : ""}`}
                      >
                        <Link
                          href={choose(dev.name, key)}
                          scroll={false}
                          title={`${says}. Click to ${on ? "show everything again" : "show only these below"}.`}
                          aria-current={on ? "true" : undefined}
                          className="flex h-7 w-full items-center justify-center rounded-[4px] px-1.5 hover:outline hover:outline-2 hover:outline-sdc-navy focus-visible:outline focus-visible:outline-2 focus-visible:outline-sdc-navy"
                        >
                          {count(value)}
                        </Link>
                      </td>
                    );
                  })}
                  <td className="pl-3 text-right font-semibold text-sdc-navy">{count(dev.total[measure])}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" className="pt-1 pr-3 text-left font-semibold text-sdc-navy">
                  Everyone
                </th>
                {grid.totals.map((t, i) => (
                  <td key={grid.periods[i]!.key} className="pt-1 text-center font-semibold text-sdc-navy">
                    {count(t[measure])}
                  </td>
                ))}
                <td className="pt-1 pl-3 text-right font-semibold text-sdc-navy">{count(grand)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      <footer className="flex w-0 min-w-full flex-wrap items-center gap-x-4 gap-y-1 text-xs text-sdc-muted">
        <span className="flex items-center gap-1" aria-hidden="true">
          Fewer
          {Array.from({ length: SHADES }, (_, i) => (
            <span key={i} className={`inline-block h-3 w-4 rounded-[3px] ${SHADE[i + 1]!.split(" ")[0]}`} />
          ))}
          More
        </span>
        <span>
          Darker means more. Click a number, a {byTopic ? "topic" : "name"} or a heading to show only those changes
          below.
        </span>
        <details className="basis-full">
          <summary className="w-fit cursor-pointer text-sdc-gray-600 underline-offset-2 hover:underline">
            How this is counted
          </summary>
          <p className="mt-1 max-w-3xl">
            Counts {unit}, by the {grid.period} it reached master
            {grid.period === "week" ? " (weeks start on Monday)" : ""}. Each shade is a multiple of the one before, not
            an equal step, so one very large {grid.period} does not wash out the rest.
            {measure === "lines"
              ? " Lines are added plus deleted, leaving out lock files. A big number is not a measure of effort: moving a folder counts every line in it."
              : ""}
            {byTopic
              ? " A pull request takes the topic it was given in Internal Projects; one that has not been given a topic is counted under No topic."
              : ""}
          </p>
        </details>
      </footer>
    </section>
  );
}
