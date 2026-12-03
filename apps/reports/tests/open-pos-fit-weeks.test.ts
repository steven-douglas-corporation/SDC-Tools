import test from "node:test";
import assert from "node:assert/strict";
import { addDays, fitWeeks, mondayOf, timelineSlot } from "../src/lib/open-pos-rules";

// A Monday, so the week maths read plainly: this week starts on asOf.
const asOf = "2026-11-30";
const onTrack = (days: string[], fit: { weeks: number; offset: number }) => {
  const start = addDays(mondayOf(asOf), fit.offset * 7);
  return days.every((d) => timelineSlot(d, start, fit.weeks).lane === "track");
};

test("fitWeeks: no dates keeps the old start (12 weeks, today a third in)", () => {
  assert.deepEqual(fitWeeks([], asOf), { weeks: 12, offset: -4 });
  assert.deepEqual(fitWeeks([null, undefined], asOf), { weeks: 12, offset: -4 });
});

test("fitWeeks: dates near today fit the smallest step, a week before the earliest", () => {
  const days = ["2026-12-02", "2026-12-10"];
  const fit = fitWeeks(days, asOf);
  assert.deepEqual(fit, { weeks: 4, offset: -1 });
  assert.ok(onTrack([...days, asOf], fit));
});

test("fitWeeks: months-late POs land on the track instead of in Earlier", () => {
  const days = ["2026-08-20", "2026-09-15", "2026-12-20"];
  const fit = fitWeeks(days, asOf);
  assert.equal(fit.weeks, 26);
  assert.ok(onTrack([...days, asOf], fit));
});

test("fitWeeks: a span wider than 26 weeks starts as early as it can with a third of it after today", () => {
  const fit = fitWeeks(["2026-01-05", "2027-01-10"], asOf);
  // 17 weeks back, 9 ahead: today clear of the Key on the right.
  assert.deepEqual(fit, { weeks: 26, offset: -17 });
  assert.ok(onTrack([asOf, addDays(asOf, 8 * 7)], fit));
});

test("fitWeeks: only future dates still include today", () => {
  const fit = fitWeeks(["2027-01-20"], asOf);
  assert.ok(onTrack(["2027-01-20", asOf], fit));
  assert.equal(fit.offset, -1);
});
