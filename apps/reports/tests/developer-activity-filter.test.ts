// A click on the summary grid filters the log of updates below it (src/lib/developer-activity-shape.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NO_TOPIC,
  activityGrid,
  filterLabel,
  filteredPullRequests,
  readFilter,
  type PullRequestRow,
} from "../src/lib/developer-activity-shape";

// Thursday 3 December 2026, mid-afternoon at SDC.
const NOW = new Date("2026-12-03T20:00:00Z");
const pr = (number: number, author: string, mergedAt: string, lines = 10): PullRequestRow => ({
  number,
  author,
  mergedAt,
  lines,
});
const ROWS = [
  pr(1, "Ann Example", "2026-11-17T15:00:00Z"),
  pr(2, "aexample", "2026-12-01T15:00:00Z"), // Ann, under her other name
  pr(3, "Ann Example", "2026-12-02T15:00:00Z"),
  pr(4, "Bea Other", "2026-12-02T16:00:00Z"),
  pr(5, "Bea Other", "2026-11-30T02:00:00Z"), // 9 PM Sunday at SDC: the week before
];

test("the filter is read from the address, and nonsense is no filter", () => {
  assert.deepEqual(readFilter("Ann Example", "2026-11-30"), { developer: "Ann Example", periodKey: "2026-11-30" });
  assert.deepEqual(readFilter(" Ann Example ", undefined), { developer: "Ann Example", periodKey: null });
  assert.deepEqual(readFilter(undefined, "2026-11-30"), { developer: null, periodKey: "2026-11-30" });
  assert.equal(readFilter(undefined, undefined), null);
  assert.equal(readFilter("  ", "last week"), null);
  assert.deepEqual(readFilter("Ann", "2026-11-30'; DROP"), { developer: "Ann", periodKey: null }, "a date or nothing");
});

test("a cell gives exactly the pull requests it counts", () => {
  const grid = activityGrid(ROWS, "week", NOW);
  for (const dev of grid.developers) {
    dev.cells.forEach((cell, i) => {
      const numbers = filteredPullRequests(ROWS, "week", { developer: dev.name, periodKey: grid.periods[i]!.key }, NOW);
      assert.equal(numbers.length, cell.prs, `${dev.name}, ${grid.periods[i]!.label}`);
    });
  }
  assert.deepEqual(
    filteredPullRequests(ROWS, "week", { developer: "Ann Example", periodKey: "2026-11-30" }, NOW),
    [2, 3],
    "both of Ann's names, and only this week",
  );
  assert.deepEqual(
    filteredPullRequests(ROWS, "week", { developer: "Bea Other", periodKey: "2026-11-23" }, NOW),
    [5],
    "Sunday night belongs to the week that is ending, as in the grid",
  );
});

test("a name gives all of one developer's, and a heading everyone's in that period", () => {
  assert.deepEqual(filteredPullRequests(ROWS, "week", { developer: "Ann Example", periodKey: null }, NOW), [1, 2, 3]);
  assert.deepEqual(filteredPullRequests(ROWS, "week", { developer: null, periodKey: "2026-11-30" }, NOW), [2, 3, 4]);
  assert.deepEqual(
    filteredPullRequests(ROWS, "month", { developer: null, periodKey: "2026-11-01" }, NOW),
    [1, 5],
    "by month, with the same Sunday night still in November",
  );
});

test("what matches nothing gives nothing, never everything", () => {
  assert.deepEqual(filteredPullRequests(ROWS, "week", { developer: "Nobody", periodKey: null }, NOW), []);
  // The other name of a developer is not a row on the grid, so it is not a filter either.
  assert.deepEqual(filteredPullRequests(ROWS, "week", { developer: "aexample", periodKey: null }, NOW), []);
  // A week's key while looking by month matches no month.
  assert.deepEqual(filteredPullRequests(ROWS, "month", { developer: null, periodKey: "2026-11-30" }, NOW), []);
  // Rows read without their numbers cannot be filtered to.
  const bare = ROWS.map(({ author, mergedAt, lines }) => ({ author, mergedAt, lines }));
  assert.deepEqual(filteredPullRequests(bare, "week", { developer: "Ann Example", periodKey: null }, NOW), []);
});

test("the filter is said in words", () => {
  assert.equal(
    filterLabel({ developer: "Ann Example", periodKey: "2026-11-30" }, "week"),
    "Ann Example, week of November 30, 2026",
  );
  assert.equal(filterLabel({ developer: null, periodKey: "2026-11-01" }, "month"), "November 2026");
  assert.equal(filterLabel({ developer: "Ann Example", periodKey: null }, "week"), "Ann Example");
});

test("by topic: the rows are topics, what has none is counted under No topic and listed last", () => {
  const topicOf = new Map([
    [1, "Scheduler"],
    [2, "Zebra printing"],
    [3, "Scheduler"],
  ]);
  const grid = activityGrid(ROWS, "week", NOW, topicOf);
  assert.deepEqual(
    grid.developers.map((d) => [d.name, d.total.prs]),
    [
      ["Scheduler", 2],
      ["Zebra printing", 1],
      [NO_TOPIC, 2],
    ],
  );
  // The same pull requests, so the same totals as by developer.
  assert.deepEqual(grid.totals, activityGrid(ROWS, "week", NOW).totals);

  assert.deepEqual(
    filteredPullRequests(ROWS, "week", { developer: "Scheduler", periodKey: null }, NOW, topicOf),
    [1, 3],
  );
  assert.deepEqual(filteredPullRequests(ROWS, "week", { developer: NO_TOPIC, periodKey: null }, NOW, topicOf), [4, 5]);
  assert.deepEqual(
    filteredPullRequests(ROWS, "week", { developer: NO_TOPIC, periodKey: "2026-11-30" }, NOW, topicOf),
    [4],
    "a cell, by topic",
  );
  // A developer's name is not a row when the rows are topics.
  assert.deepEqual(filteredPullRequests(ROWS, "week", { developer: "Ann Example", periodKey: null }, NOW, topicOf), []);
  // With no topics given to anything yet, everything is under No topic.
  assert.deepEqual(
    activityGrid(ROWS, "week", NOW, new Map()).developers.map((d) => [d.name, d.total.prs]),
    [[NO_TOPIC, 5]],
  );
});
