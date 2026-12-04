import Link from "next/link";
import { SectionTitle } from "@/components/ui/Typography";
import { TOOLBAR_BTN_ACTIVE, TOOLBAR_BTN_COMPACT, TOOLBAR_BTN_NEUTRAL, card } from "@/components/ui/classnames";
import {
  MEASURES,
  MEASURE_LABEL,
  PERIODS,
  PERIOD_LABEL,
  SHADES,
  shadeOf,
  type ActivityGrid,
  type Measure,
  type Period,
} from "@/lib/developer-activity-shape";

// The summary at the top of Version History: developers down the side, weeks or months across,
// each cell the pull requests they merged to master or the lines those changed.
//
// A table, not a drawing: every cell holds its number, so the colour only helps the eye find
// the busy patches and nothing is said by colour alone. One hue, pale to dark, because the
// cells say "how much" and nothing else.
//
// The two switches are links that change the address (?by=month&count=lines), so the page needs
// no script to work and a view can be bookmarked or sent to someone.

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
    <div role="group" aria-label={label} className="flex gap-1">
      {options.map((value) => (
        <Link
          key={value}
          href={href(value)}
          scroll={false}
          aria-current={value === current ? "true" : undefined}
          className={`${TOOLBAR_BTN_COMPACT} ${value === current ? TOOLBAR_BTN_ACTIVE : TOOLBAR_BTN_NEUTRAL}`}
        >
          {labels[value]}
        </Link>
      ))}
    </div>
  );
}

export function DeveloperActivity({
  grid,
  measure,
  basePath,
}: {
  grid: ActivityGrid;
  measure: Measure;
  /** The page's own address, which the switches add their choices to. */
  basePath: string;
}) {
  const href = (by: Period, of: Measure) => `${basePath}?by=${by}&count=${of}`;
  const max = grid.max[measure];
  const unit = measure === "prs" ? "pull requests merged" : "lines changed";
  const grand = grid.totals.reduce((sum, t) => sum + t[measure], 0);

  return (
    <section className={`${card("p-4")} mb-8 flex max-w-[1100px] min-w-0 flex-col gap-3`}>
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SectionTitle>Changes by developer</SectionTitle>
        <div className="ml-auto flex flex-wrap gap-x-4 gap-y-2">
          <Switch
            label="What to count"
            options={MEASURES}
            labels={MEASURE_LABEL}
            current={measure}
            href={(of) => href(grid.period, of)}
          />
          <Switch
            label="Group by"
            options={PERIODS}
            labels={PERIOD_LABEL}
            current={grid.period}
            href={(by) => href(by, measure)}
          />
        </div>
      </header>

      {grid.developers.length === 0 ? (
        <p className="text-sm text-sdc-gray-600">No pull requests have been recorded yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="border-separate border-spacing-[2px] text-xs tabular-nums">
            <caption className="sr-only">
              {MEASURE_LABEL[measure]} merged to master, by developer and {grid.period}
            </caption>
            <thead>
              <tr>
                <th scope="col" className="pr-3 text-left font-semibold text-sdc-navy">
                  Developer
                </th>
                {grid.periods.map((p) => (
                  <th
                    key={p.key}
                    scope="col"
                    title={p.title}
                    className="min-w-[3.25rem] px-1 pb-1 text-center font-medium whitespace-nowrap text-sdc-gray-600"
                  >
                    {p.label}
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
                    {dev.name}
                  </th>
                  {dev.cells.map((cell, i) => {
                    const value = cell[measure];
                    return (
                      <td
                        key={grid.periods[i]!.key}
                        title={`${dev.name}, ${grid.periods[i]!.title}: ${count(cell.prs)} pull request${
                          cell.prs === 1 ? "" : "s"
                        }, ${count(cell.lines)} lines changed`}
                        className={`h-7 rounded-[4px] px-1.5 text-center ${SHADE[shadeOf(value, max)]} ${
                          value === 0 ? "border border-sdc-border" : ""
                        }`}
                      >
                        {value === 0 ? <span aria-label="none">·</span> : count(value)}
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

      <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-sdc-muted">
        <span className="flex items-center gap-1" aria-hidden="true">
          Fewer
          {Array.from({ length: SHADES }, (_, i) => (
            <span key={i} className={`inline-block h-3 w-4 rounded-[3px] ${SHADE[i + 1]!.split(" ")[0]}`} />
          ))}
          More
        </span>
        <span>
          Counts {unit}, by the {grid.period} it reached master
          {grid.period === "week" ? " (weeks start on Monday)" : ""}.
          {measure === "lines"
            ? " Lines are added plus deleted, leaving out lock files. A big number is not a measure of effort: moving a folder counts every line in it."
            : ""}
        </span>
      </footer>
    </section>
  );
}
