import test from "node:test";
import assert from "node:assert/strict";
import { earliestDay, timelineGroupOrder, timelinePoOrder, type PoDates, type TimelineGroupFacts } from "../src/lib/open-pos-rules";

const g = (name: string, needed: string | null, next: string | null, amount: number): TimelineGroupFacts => ({ name, needed, next, amount });
const names = (by: Parameters<typeof timelineGroupOrder>[0], gs: TimelineGroupFacts[]) =>
  [...gs].sort((a, b) => timelineGroupOrder(by, a, b)).map((x) => x.name);

test("timeline order: Needed soonest puts the earliest required date first, no required date last", () => {
  const gs = [g("9003", "2026-12-20", "2026-12-01", 10), g("9001", null, "2026-11-01", 999), g("9002", "2026-12-05", "2026-12-30", 5)];
  assert.deepEqual(names("needed", gs), ["9002", "9003", "9001"]);
});

test("timeline order: ties go to the bigger amount, then the name (job numbers in number order)", () => {
  const gs = [g("1000", "2026-12-05", null, 5), g("998", "2026-12-05", null, 5), g("999", "2026-12-05", null, 50)];
  assert.deepEqual(names("needed", gs), ["999", "998", "1000"]);
});

test("timeline order: the other three orders", () => {
  const gs = [g("B", "2026-12-01", "2026-12-10", 1), g("A", "2026-12-09", "2026-11-01", 2), g("C", null, null, 3)];
  assert.deepEqual(names("name", gs), ["A", "B", "C"]);
  assert.deepEqual(names("next", gs), ["A", "B", "C"]);
  assert.deepEqual(names("amount", gs), ["C", "A", "B"]);
});

const d = (expected: string | null, required: string | null): PoDates => ({ outstanding: true, expected, original: null, revised: false, required });

test("timeline PO order: needed sorts by required then expected; expected ignores required", () => {
  const pos = [d("2026-12-01", "2026-12-20"), d("2026-12-15", "2026-12-02"), d("2026-11-20", null)];
  assert.deepEqual(
    [...pos].sort((a, b) => timelinePoOrder("needed", a, b)).map((x) => x.required),
    ["2026-12-02", "2026-12-20", null],
  );
  assert.deepEqual(
    [...pos].sort((a, b) => timelinePoOrder("expected", a, b)).map((x) => x.expected),
    ["2026-11-20", "2026-12-01", "2026-12-15"],
  );
});

test("earliestDay: skips blanks; null when there is nothing", () => {
  assert.equal(earliestDay(["2026-12-03", null, "2026-11-30", undefined]), "2026-11-30");
  assert.equal(earliestDay([null, undefined]), null);
  assert.equal(earliestDay([]), null);
});
