// The Version History page's summary by developer: a grid of developers down the side and
// weeks or months across the top, each cell the pull requests they merged to master in that
// period or the lines those changed. Worked out from the rows of integration.pull_request
// (tools/data-warehouse/sql/11_pull_request.sql). No database and no server-only code here, so
// it can be tested on its own.

export type Period = "week" | "month";
export type Measure = "prs" | "lines";

export const PERIODS: readonly Period[] = ["week", "month"];
export const MEASURES: readonly Measure[] = ["prs", "lines"];
export const PERIOD_LABEL: Record<Period, string> = { week: "By week", month: "By month" };
export const MEASURE_LABEL: Record<Measure, string> = { prs: "Pull requests", lines: "Lines changed" };

/** What the rows of the grid are: the developers who made the changes, or the topics they were on. */
export type Rows = "developer" | "topic";
// Topics first: that is what the grid shows when the address does not say.
export const ROWS: readonly Rows[] = ["topic", "developer"];
export const ROWS_LABEL: Record<Rows, string> = { developer: "By developer", topic: "By topic" };
/** The row for pull requests that have not been given a topic. Always listed last. */
export const NO_TOPIC = "No topic";
/**
 * The topic of each pull request that has one, by its number (Internal Projects keeps these).
 * Given to the grid and the filter, it makes the rows topics; left out, they are developers.
 */
export type TopicOf = ReadonlyMap<number, string>;

/** How many columns at most: about a quarter of weeks, or a year of months. */
export const MAX_PERIODS: Record<Period, number> = { week: 13, month: 12 };

/** integration.pull_request, as the reader selects it. */
export interface PullRequestRow {
  /** The pull request's number. Needed only to filter the log below the grid. */
  number?: number;
  author: string;
  mergedAt: Date | string;
  /** Lines added plus lines deleted. */
  lines: number;
}

export interface ActivityCell {
  prs: number;
  lines: number;
}

export interface ActivityGrid {
  period: Period;
  /** Oldest first. `label` is what heads the column; `title` says it in full. */
  periods: { key: string; label: string; title: string }[];
  /** The rows: developers, or topics when the grid was made by topic. By name, so a row stays put whichever count is shown. */
  developers: { name: string; cells: ActivityCell[]; total: ActivityCell }[];
  /** Per period, everyone together. */
  totals: ActivityCell[];
  /** The largest single cell of each count: what the darkest colour stands for. */
  max: ActivityCell;
}

// SDC's local date, named rather than taken from the machine: a pull request merged at 9 PM on
// a Sunday belongs to that week here, whatever the server's clock or UTC says.
const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "numeric",
  day: "numeric",
});
const SHORT_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const SHORT_MONTH = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short" });
const LONG_MONTH = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
const LONG_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });

const DAY_MS = 86_400_000;

/** The start of the period a moment falls in, as a UTC midnight carrying SDC's calendar date. */
export function periodStart(at: Date, period: Period): Date {
  const parts = Object.fromEntries(PARTS.formatToParts(at).map((p) => [p.type, Number(p.value)]));
  const day = new Date(Date.UTC(parts.year!, parts.month! - 1, parts.day!));
  if (period === "month") return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1));
  // Weeks run Monday to Sunday.
  const sinceMonday = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - sinceMonday * DAY_MS);
}

function nextPeriod(start: Date, period: Period): Date {
  return period === "month"
    ? new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1))
    : new Date(start.getTime() + 7 * DAY_MS);
}

const keyOf = (start: Date) => start.toISOString().slice(0, 10);

const squash = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * One person commits under more than one name: "Ann Example" from one computer, "aexample" or
 * just "Ann" from another. Left alone that is three rows for one developer. This maps each
 * name to the fullest one it plainly belongs to, and to itself otherwise:
 *
 *   the same letters, whatever the capitals and spaces     "ann example" -> "Ann Example"
 *   first initial and last name run together               "aexample"    -> "Ann Example"
 *   the first name alone                                   "Ann"         -> "Ann Example"
 *
 * A short name is only folded in when exactly one full name fits it. With two Anns, "Ann" stays
 * a row of its own: showing it apart is better than giving one person another's work.
 */
export function canonicalNames(names: Iterable<string>): Map<string, string> {
  const all = [...new Set([...names].map((n) => n.trim()).filter(Boolean))];
  const full = all.filter((n) => /\s/.test(n));
  const shortForms = (name: string) => {
    const words = name.toLowerCase().split(/\s+/);
    return [squash(name), squash(words[0]!), squash(words[0]![0]! + words[words.length - 1]!)];
  };
  const result = new Map<string, string>();
  for (const name of all) {
    if (full.includes(name)) {
      // Two spellings of one full name: the first seen stands for both.
      result.set(
        name,
        full.find((f) => squash(f) === squash(name))!,
      );
      continue;
    }
    const fits = full.filter((f) => shortForms(f).includes(squash(name)));
    const distinct = new Set(fits.map(squash));
    result.set(name, distinct.size === 1 ? (result.get(fits[0]!) ?? fits[0]!) : name);
  }
  return result;
}

/**
 * The rows as the grid counts them: each under the one name its developer is shown by, and
 * without any whose time cannot be read or is still to come. The grid and the filter both start
 * here, so a cell and the log it filters can never disagree about who or when.
 */
function named(rows: PullRequestRow[], now: Date, topicOf: TopicOf | null = null) {
  const merged = rows
    .map((r) => ({
      number: r.number ?? null,
      name: r.author.trim() || "unknown",
      at: new Date(r.mergedAt),
      lines: Math.max(0, r.lines || 0),
    }))
    .filter((r) => !Number.isNaN(r.at.getTime()) && r.at <= now);
  if (topicOf) {
    // By topic: the row is the pull request's topic, and who wrote it does not come into it.
    for (const r of merged) r.name = (r.number !== null && topicOf.get(r.number)) || NO_TOPIC;
    return merged;
  }
  // Over everyone in the data, not only the columns shown, so a row's name does not change
  // when the view does.
  const nameOf = canonicalNames(merged.map((r) => r.name));
  for (const r of merged) r.name = nameOf.get(r.name) ?? r.name;
  return merged;
}

/**
 * What a click on the grid asks the log below to show: one developer, one period, or one
 * developer in one period (a cell). Both null is no filter.
 */
export interface ActivityFilter {
  /** The row's name as the grid shows it: a developer's, or a topic's when the rows are topics. */
  developer: string | null;
  /** The period's key, the date it starts on: "2026-11-30". */
  periodKey: string | null;
}

/** The filter in the address (?dev=…&at=…), or null when there is none or it cannot be read. */
export function readFilter(dev: string | undefined, at: string | undefined): ActivityFilter | null {
  const developer = dev?.trim() ? dev.trim().slice(0, 200) : null;
  const periodKey = at && /^\d{4}-\d{2}-\d{2}$/.test(at) ? at : null;
  return developer || periodKey ? { developer, periodKey } : null;
}

/**
 * The numbers of the pull requests a filter picks out, counted exactly as the grid counts them:
 * the same names, the same periods. A cell showing 3 gives three numbers.
 */
export function filteredPullRequests(
  rows: PullRequestRow[],
  period: Period,
  filter: ActivityFilter,
  now: Date = new Date(),
  topicOf: TopicOf | null = null,
): number[] {
  return named(rows, now, topicOf)
    .filter(
      (r) =>
        r.number !== null &&
        (filter.developer === null || r.name === filter.developer) &&
        (filter.periodKey === null || keyOf(periodStart(r.at, period)) === filter.periodKey),
    )
    .map((r) => r.number!);
}

/** The filter in words: "Ann Example, week of November 30, 2026". */
export function filterLabel(filter: ActivityFilter, period: Period): string {
  const parts: string[] = [];
  if (filter.developer) parts.push(filter.developer);
  if (filter.periodKey) {
    const start = new Date(`${filter.periodKey}T00:00:00Z`);
    parts.push(period === "month" ? LONG_MONTH.format(start) : `week of ${LONG_DAY.format(start)}`);
  }
  return parts.join(", ");
}

/**
 * The grid. Columns run from the first period with a pull request to the one `now` is in, with
 * none left out in between (an empty week is information), and only the latest MAX_PERIODS of
 * them. Someone with nothing in the columns shown is not listed.
 */
export function activityGrid(
  rows: PullRequestRow[],
  period: Period,
  now: Date = new Date(),
  topicOf: TopicOf | null = null,
): ActivityGrid {
  const empty = (): ActivityCell => ({ prs: 0, lines: 0 });
  const merged = named(rows, now, topicOf);

  const last = periodStart(now, period);
  let first = last;
  for (const r of merged) {
    const start = periodStart(r.at, period);
    if (start < first) first = start;
  }
  let starts: Date[] = [];
  for (let s = first; s <= last; s = nextPeriod(s, period)) starts.push(s);
  starts = starts.slice(-MAX_PERIODS[period]);

  const column = new Map(starts.map((s, i) => [keyOf(s), i]));
  const byName = new Map<string, ActivityCell[]>();
  const totals = starts.map(empty);
  for (const r of merged) {
    const i = column.get(keyOf(periodStart(r.at, period)));
    if (i === undefined) continue;
    let cells = byName.get(r.name);
    if (!cells) byName.set(r.name, (cells = starts.map(empty)));
    cells[i]!.prs += 1;
    cells[i]!.lines += r.lines;
    totals[i]!.prs += 1;
    totals[i]!.lines += r.lines;
  }

  const max = empty();
  const developers = [...byName.entries()]
    .map(([name, cells]) => {
      const total = empty();
      for (const c of cells) {
        total.prs += c.prs;
        total.lines += c.lines;
        max.prs = Math.max(max.prs, c.prs);
        max.lines = Math.max(max.lines, c.lines);
      }
      return { name, cells, total };
    })
    .sort(
      (a, b) =>
        // What has no topic goes last, under the topics, whatever the alphabet says.
        Number(topicOf !== null && a.name === NO_TOPIC) - Number(topicOf !== null && b.name === NO_TOPIC) ||
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }),
    );

  return {
    period,
    periods: starts.map((s) => ({
      key: keyOf(s),
      label: period === "month" ? SHORT_MONTH.format(s) : SHORT_DAY.format(s),
      title: period === "month" ? LONG_MONTH.format(s) : `Week of ${LONG_DAY.format(s)}`,
    })),
    developers,
    totals,
    max,
  };
}

/** How many shades the grid has above "nothing". */
export const SHADES = 5;

/**
 * Which shade a value gets: 0 for nothing, then 1 to SHADES. On a logarithmic scale: each shade
 * stands for a multiple of the one before, not an equal step. Lines changed run from tens to
 * hundreds of thousands (moving a folder counts every line in it), and on an even scale, or
 * even by square root, one such week left every other cell the palest shade.
 */
export function shadeOf(value: number, max: number): number {
  if (!(value > 0) || !(max > 0)) return 0;
  return Math.min(SHADES, Math.max(1, Math.ceil((Math.log(value + 1) / Math.log(max + 1)) * SHADES)));
}

/** A switch's value from the address, or the default when it is missing or not one of them. */
export function pick<T extends string>(value: string | undefined, allowed: readonly T[]): T {
  return allowed.includes(value as T) ? (value as T) : allowed[0]!;
}
