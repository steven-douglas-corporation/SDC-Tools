import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOpenPosPrefs, type OpenPosPrefChoices } from "../src/lib/open-pos-prefs";

// Open POs keeps its filters per browser (2026-12-03). A saved pick comes back only while it is
// still on offer: a stale one nobody can see would quietly empty the page (filter-choice.ts).

const CHOICES: OpenPosPrefChoices = {
  tile: ["soon", "notReceived", "late", "here", "all"],
  timelineTile: ["after", "late", "notReceived"],
  filterMode: ["basic", "advanced"],
  groupBy: ["projects", "suppliers"],
  sort: (g) => (g === "projects" ? ["name", "soonest", "least", "needed", "next"] : ["name", "depends", "next", "amount"]),
  timelineSort: ["needed", "name", "next", "amount"],
  dotsBy: ["status", "required"],
  adv: {
    received: ["all", "partly", "none"],
    timing: ["late", "coming"],
    invoiced: ["none", "partly", "fully", "over"],
    required: ["after", "inTime", "noBom"],
    expected: ["before", "soon", "later", "none"],
    tracking: ["has"],
    assembly: ["in", "loose", "nodata"],
    looseParts: ["exclude"],
    jobStatus: ["Active", "HeadStart"],
  },
};
const parse = (o: unknown, fallback = "projects") => parseOpenPosPrefs(JSON.stringify(o), CHOICES, fallback);

test("every kept pick round-trips", () => {
  const saved = {
    tile: "soon",
    timelineTile: "late",
    soonDays: 14,
    trackedOnly: true,
    filterMode: "advanced",
    adv: { expected: ["soon"], assembly: ["loose"], jobStatus: ["Active"] },
    groupBy: "suppliers",
    sort: "depends",
    timelineSort: "name",
    bySupplier: false,
    byAssembly: true,
    byProject: true,
    dotsBy: "required",
  };
  assert.deepEqual(parse(saved), saved);
});

test("nothing saved, or something unreadable, restores nothing", () => {
  assert.deepEqual(parseOpenPosPrefs(null, CHOICES, "projects"), {});
  assert.deepEqual(parseOpenPosPrefs("not json", CHOICES, "projects"), {});
  assert.deepEqual(parseOpenPosPrefs("[1,2]", CHOICES, "projects"), {});
  assert.deepEqual(parseOpenPosPrefs("null", CHOICES, "projects"), {});
});

test("a pick no longer on offer is dropped, the rest kept", () => {
  const p = parse({ tile: "thisWeek", timelineTile: "here", filterMode: "basic", dotsBy: "rainbow", trackedOnly: "yes" });
  assert.deepEqual(p, { filterMode: "basic" }, "an old Basic pick, a Cards-only pick on the Timeline, a bad colour, a non-boolean");
});

test("Advanced keeps only ticks that still exist, and a job status no loaded job has is dropped", () => {
  const p = parse({ adv: { expected: ["week:2026-11-30", "soon"], jobStatus: ["Closed"], nope: ["x"], timing: "late" } });
  assert.deepEqual(p.adv, { expected: ["soon"] });
});

test("the card order must belong to the grouping it is restored with", () => {
  assert.equal(parse({ groupBy: "projects", sort: "depends" }).sort, undefined, "Depends is a supplier order");
  assert.equal(parse({ groupBy: "suppliers", sort: "depends" }).sort, "depends");
  assert.equal(parse({ sort: "soonest" }, "projects").sort, "soonest", "no grouping saved: checked against the page's own");
  assert.equal(parse({ sort: "soonest" }, "suppliers").sort, undefined);
});

test("n days is brought into 1 to 365 and made whole", () => {
  assert.equal(parse({ soonDays: 0 }).soonDays, 1);
  assert.equal(parse({ soonDays: 9000 }).soonDays, 365);
  assert.equal(parse({ soonDays: 6.6 }).soonDays, 7);
  assert.equal(parse({ soonDays: "7" }).soonDays, undefined);
});
