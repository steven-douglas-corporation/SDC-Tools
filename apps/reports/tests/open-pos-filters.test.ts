import test from "node:test";
import assert from "node:assert/strict";
import type { PartsCostLine } from "../src/lib/sync-totaleto";
import { buildOpenPos, poDates, type OpenPoJob, type OpenPoLine, type OpenPoRow } from "../src/lib/open-pos-rules";
import { incomingByItem } from "../src/lib/open-pos-assemblies";
import {
  lineBand,
  readinessLines,
  advCounts,
  advMatch,
  arrivesAfterRequired,
  clampSoonDays,
  datesArriveAfter,
  expectedBand,
  expectedOptions,
  expectedWithin,
  NO_ADV_FILTERS,
  shareMeetsPick,
  SOON_DAYS_MAX,
  soonRange,
  type AdvContext,
  type AdvFilters,
} from "../src/lib/open-pos-filters";

// Open POs' Advanced filters: any tick within a group, every group with ticks.

const TODAY = "2026-11-06";
const JOBS: OpenPoJob[] = [
  { jobId: "1101", jobName: "Alpha", status: "Active" },
  { jobId: "1102", jobName: "Bravo", status: "HeadStart" },
];

let n = 0;
const line = (o: Partial<PartsCostLine> & { po: string; total: number; posted?: number }): PartsCostLine => ({
  lineId: `pod:${++n}`,
  itemId: null,
  purchaseDate: "2026-09-01",
  invoicedDate: null,
  requiredDate: null,
  receivedQty: 0,
  supplier: "Acme",
  manufacturer: null,
  category: null,
  poNumber: o.po,
  partNumber: "P-1",
  description: null,
  quantity: 1,
  unitPrice: o.total,
  totalPrice: o.total,
  invoicedAmount: o.posted ?? 0,
  actualAmount: o.posted ?? 0,
  ...o,
});

const r = buildOpenPos(
  new Map([
    [
      "1101",
      [
        line({ po: "LATE", total: 100, requiredDate: "2026-10-01" }), // late, not invoiced, Acme
        line({ po: "SOON", total: 100, requiredDate: "2026-12-01", supplier: "Globex" }), // coming, not invoiced
        line({ po: "PAID", total: 100, posted: 100, requiredDate: "2026-12-01" }), // coming, invoiced not received
      ],
    ],
    ["1102", [line({ po: "HALF", total: 100, quantity: 4, unitPrice: 25, receivedQty: 2, requiredDate: "2026-12-01", supplier: "Globex" })]],
  ]),
  JOBS,
  TODAY,
);
const ctx: AdvContext = {
  today: TODAY,
  requiredByLine: new Map(),
  jobStatus: new Map(r.jobs.map((j) => [j.jobId, j.jobStatus])),
  trackedPos: new Set(),
  assemblyOf: new Map(),
  soonDays: 7,
};
const pick =(f: Partial<Record<keyof AdvFilters, string[]>>): AdvFilters => ({
  ...NO_ADV_FILTERS,
  ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, new Set(v)])),
});
const shown = (f: AdvFilters) => r.rows.filter((x) => advMatch(x, f, ctx)).map((x) => x.poNumber).sort();

test("nothing ticked lists every open PO", () => {
  assert.deepEqual(shown(NO_ADV_FILTERS), ["HALF", "LATE", "PAID", "SOON"]);
});

test("within a group any tick matches; across groups every group must", () => {
  assert.deepEqual(shown(pick({ timing: ["late"] })), ["LATE"]);
  assert.deepEqual(shown(pick({ timing: ["late"], received: ["partly"] })), []);
  assert.deepEqual(shown(pick({ received: ["none", "partly"] })), ["HALF", "LATE", "PAID", "SOON"]);
  assert.deepEqual(shown(pick({ timing: ["coming"], jobStatus: ["Active"] })), ["PAID", "SOON"]);
  assert.deepEqual(shown(pick({ jobStatus: ["HeadStart"] })), ["HALF"]);
});

test("received and invoiced are separate questions that combine: e.g. paid for, nothing here", () => {
  assert.deepEqual(shown(pick({ received: ["none"], invoiced: ["fully"] })), ["PAID"]);
  assert.deepEqual(shown(pick({ received: ["none"], invoiced: ["none"] })), ["LATE", "SOON"]);
  assert.deepEqual(shown(pick({ received: ["partly"] })), ["HALF"]);
});

test("each PO has exactly one received answer and one invoiced answer", () => {
  const more = buildOpenPos(
    new Map([
      [
        "1101",
        [
          line({ po: "ALL", total: 100, receivedQty: 1, posted: 40 }), // all here, partly invoiced
          line({ po: "OVER", total: 100, receivedQty: 1, posted: 130 }), // all here, over-invoiced
        ],
      ],
    ]),
    JOBS,
    TODAY,
  );
  for (const x of [...r.rows, ...more.rows]) {
    const rec = ["all", "partly", "none"].filter((o) => advMatch(x, pick({ received: [o] }), ctx));
    const inv = ["none", "partly", "fully", "over"].filter((o) => advMatch(x, pick({ invoiced: [o] }), ctx));
    assert.equal(rec.length, 1, `${x.poNumber} received: ${rec}`);
    assert.equal(inv.length, 1, `${x.poNumber} invoiced: ${inv}`);
  }
  const ans = (po: string) => more.rows.find((x) => x.poNumber === po)!;
  assert.ok(advMatch(ans("ALL"), pick({ received: ["all"], invoiced: ["partly"] }), ctx));
  assert.ok(advMatch(ans("OVER"), pick({ invoiced: ["over"] }), ctx));
});

test("vs required uses the next line to arrive and its BOM date", () => {
  const withBom: AdvContext = { ...ctx, requiredByLine: new Map(r.rows.flatMap((x) => x.items.map((l) => [l.lineId, x.poNumber === "SOON" ? "2026-11-20" : "2026-12-31"] as [string, string]))) };
  const f = pick({ required: ["after"] });
  assert.deepEqual(r.rows.filter((x) => advMatch(x, f, withBom)).map((x) => x.poNumber), ["SOON"]);
  // With no required dates loaded, everything still to arrive is "not on the BOM".
  assert.equal(r.rows.filter((x) => advMatch(x, pick({ required: ["noBom"] }), ctx)).length, 4);
});

test("the timeline's Arrives after it's required matches its red rows, a split PO's jobs included", () => {
  const withBom = new Map(r.rows.flatMap((x) => x.items.map((l) => [l.lineId, x.poNumber === "SOON" ? "2026-11-20" : "2026-12-31"] as [string, string])));
  assert.deepEqual(r.rows.filter((x) => arrivesAfterRequired(x, withBom)).map((x) => x.poNumber), ["SOON"]);
  // No required dates (not loaded, or not on the BOM): nothing can be shown arriving after.
  assert.equal(r.rows.filter((x) => arrivesAfterRequired(x, new Map())).length, 0);

  // Split across two jobs: the whole PO's next line (1101's) is in time, 1102's own line is
  // after, so its project row draws red and the PO is listed.
  const a = line({ po: "SPLIT", total: 100, requiredDate: "2026-11-10" });
  const b = line({ po: "SPLIT", total: 100, requiredDate: "2026-12-15" });
  const split = buildOpenPos(new Map([["1101", [a]], ["1102", [b]]]), JOBS, TODAY).rows[0];
  const bom = new Map([[a.lineId, "2026-12-31"], [b.lineId, "2026-12-01"]]);
  assert.equal(datesArriveAfter(poDates(split.items, undefined, bom)), false);
  assert.equal(datesArriveAfter(poDates(split.items, "1102", bom)), true);
  assert.equal(arrivesAfterRequired(split, bom), true);
});

test("a split PO goes on a job's project card only when that job's own lines meet the pick", () => {
  // The case from 2026-11-30: 1101's line has arrived; 1102's is late. The whole PO is Late,
  // but 1101's card would read "1/1 received · $0 late".
  const here = line({ po: "MIXED", total: 100, receivedQty: 1, requiredDate: "2026-10-01" });
  const late = line({ po: "MIXED", total: 100, receivedQty: 0, requiredDate: "2026-10-01" });
  const mixed = buildOpenPos(new Map([["1101", [here]], ["1102", [late]]]), JOBS, TODAY).rows[0];
  const jobs = (p: Parameters<typeof shareMeetsPick>[2]) => mixed.jobIds.filter((j) => shareMeetsPick(mixed, j, p, TODAY, new Map()));
  assert.ok(mixed.money.late > 0);
  assert.deepEqual(jobs("late"), ["1102"]);
  assert.deepEqual(jobs("notReceived"), ["1102"]);
  // All open: 1101's share is all here and its invoice isn't posted, so it still owes one.
  assert.deepEqual(jobs("all"), ["1101", "1102"]);

  // Received and invoiced in full on 1101: nothing open there, so All open drops it too.
  const paid = line({ po: "MIXED2", total: 100, receivedQty: 1, posted: 100 });
  const owed = line({ po: "MIXED2", total: 100, receivedQty: 0, requiredDate: "2026-12-01" });
  const m2 = buildOpenPos(new Map([["1101", [paid]], ["1102", [owed]]]), JOBS, TODAY).rows[0];
  assert.deepEqual(m2.jobIds.filter((j) => shareMeetsPick(m2, j, "all", TODAY, new Map())), ["1102"]);

  // Arrives after it's required: dated by the job's own lines.
  const a = line({ po: "SPLIT2", total: 100, requiredDate: "2026-11-10" });
  const b = line({ po: "SPLIT2", total: 100, requiredDate: "2026-12-15" });
  const split = buildOpenPos(new Map([["1101", [a]], ["1102", [b]]]), JOBS, TODAY).rows[0];
  const bom = new Map([[a.lineId, "2026-12-31"], [b.lineId, "2026-12-01"]]);
  assert.deepEqual(split.jobIds.filter((j) => shareMeetsPick(split, j, "after", TODAY, bom)), ["1102"]);

  // A job the PO doesn't charge is never a match.
  assert.equal(shareMeetsPick(mixed, "9999", "all", TODAY, new Map()), false);
});

test("a count is what ticking that box would leave, on top of the other groups", () => {
  const f = pick({ jobStatus: ["HeadStart"] });
  const c = advCounts(r.rows, f, ctx, { received: [], timing: ["late", "coming"], invoiced: [], required: [], expected: [], tracking: [], assembly: [], looseParts: [], jobStatus: ["Active", "HeadStart"] });
  // Timing counts are within HeadStart jobs; job-status counts ignore their own ticks.
  assert.deepEqual(c.timing, { late: 0, coming: 1 });
  assert.deepEqual(c.jobStatus, { Active: 3, HeadStart: 1 });
});

test("every loaded job comes back, not only those with open POs (a closed PO on Here can be on one)", () => {
  const withClosed = buildOpenPos(new Map([["1101", [line({ po: "DONE", total: 100, posted: 100, receivedQty: 1 })]]]), JOBS, TODAY);
  assert.equal(withClosed.rows.length, 0);
  assert.deepEqual(withClosed.here.map((x) => x.poNumber), ["DONE"]);
  assert.deepEqual(withClosed.allJobs.map((j) => j.jobId), ["1101", "1102"]);
});

test("expected: before today, in n days, later, not dated yet, by the next part to arrive", () => {
  // TODAY is Friday 2026-11-06. LATE is expected 2026-10-01; SOON, PAID and HALF 2026-12-01.
  const band = (po: string, days: number) => expectedBand(r.rows.find((x) => x.poNumber === po)!, TODAY, days);
  assert.equal(band("LATE", 7), "before");
  assert.equal(band("SOON", 7), "later");
  assert.equal(band("SOON", 25), "soon"); // 2026-12-01 is today + 25: the last day in
  assert.equal(band("SOON", 24), "later");
  // Advanced's group follows the n in the context (Basic's, shared).
  assert.deepEqual(shown(pick({ expected: ["soon"] })), []);
  assert.deepEqual(
    r.rows.filter((x) => advMatch(x, pick({ expected: ["soon"] }), { ...ctx, soonDays: 30 })).map((x) => x.poNumber).sort(),
    ["HALF", "PAID", "SOON"],
  );
  assert.deepEqual(shown(pick({ expected: ["before", "later"], timing: ["late"] })), ["LATE"]);

  const more = buildOpenPos(
    new Map([
      [
        "1101",
        [
          line({ po: "UNDATED", total: 10 }),
          line({ po: "HERE", total: 10, requiredDate: "2026-11-20", receivedQty: 1 }), // all here: in none
        ],
      ],
    ]),
    JOBS,
    TODAY,
  );
  const of = (po: string) => expectedBand(more.rows.find((x) => x.poNumber === po)!, TODAY, 7);
  assert.equal(of("UNDATED"), "none");
  assert.equal(of("HERE"), null);
});

test("expected options: before today, within and after the next n days, not dated yet", () => {
  const o = expectedOptions(TODAY, 7);
  assert.deepEqual(
    o.map((x) => x.id),
    ["before", "soon", "later", "none"],
  );
  assert.deepEqual(
    o.map((x) => x.label),
    ["Before today", "Within", "After", "Not dated yet"],
  );
  assert.match(o[1].tip, /Nov 6–Nov 13/);
  assert.equal(o[2].tip, "Next part expected after the next 7 days: after Nov 13");
  assert.match(expectedOptions(TODAY, 1)[1].tip, /the next 1 day:/);
});

test("tracking: only POs Total ETO has a tracking number for", () => {
  const withTracking: AdvContext = { ...ctx, trackedPos: new Set(["SOON", "HALF"]) };
  const list = (f: AdvFilters) => r.rows.filter((x) => advMatch(x, f, withTracking)).map((x) => x.poNumber).sort();
  assert.deepEqual(list(pick({ tracking: ["has"] })), ["HALF", "SOON"]);
  assert.deepEqual(list(pick({ tracking: ["has"], jobStatus: ["Active"] })), ["SOON"]);
  // Not read yet (or unreadable): nothing has tracking.
  assert.deepEqual(shown(pick({ tracking: ["has"] })), []);
});

test("assembly: any tick within the group, so 'In an assembly' alone turns off POs of only loose parts", () => {
  const withAssemblies: AdvContext = {
    ...ctx,
    assemblyOf: new Map([
      ["LATE", new Set(["in"])],
      ["SOON", new Set(["in", "loose"])],
      ["PAID", new Set(["loose"])],
      ["HALF", new Set(["nodata"])],
    ]),
  };
  const list = (f: AdvFilters) => r.rows.filter((x) => advMatch(x, f, withAssemblies)).map((x) => x.poNumber).sort();
  assert.deepEqual(list(pick({ assembly: ["in"] })), ["LATE", "SOON"]);
  assert.deepEqual(list(pick({ assembly: ["in", "nodata"] })), ["HALF", "LATE", "SOON"]);
  assert.deepEqual(list(pick({ assembly: ["loose"] })), ["PAID", "SOON"]);
  // Not read yet: no PO is anywhere.
  assert.deepEqual(shown(pick({ assembly: ["in"] })), []);
});

test("Exclude loose parts (Advanced, 2026-12-04): hides only POs whose parts are all loose", () => {
  const withAssemblies: AdvContext = {
    ...ctx,
    assemblyOf: new Map([
      ["LATE", new Set(["in"])],
      ["SOON", new Set(["in", "loose"])],
      ["PAID", new Set(["loose"])],
      ["HALF", new Set(["nodata"])],
    ]),
  };
  const list = (f: AdvFilters) => r.rows.filter((x) => advMatch(x, f, withAssemblies)).map((x) => x.poNumber).sort();
  const all = list(NO_ADV_FILTERS);
  assert.ok(all.includes("PAID"));
  // A PO partly in an assembly stays, as does a job with no assembly data and a PO with no part lines.
  assert.deepEqual(list(pick({ looseParts: ["exclude"] })), all.filter((p) => p !== "PAID"));
  // On top of the other groups, like any group.
  assert.deepEqual(list(pick({ looseParts: ["exclude"], assembly: ["loose"] })), ["SOON"]);
  // Assemblies not read yet: nothing is known to be loose, so nothing is hidden.
  assert.deepEqual(shown(pick({ looseParts: ["exclude"] })), shown(NO_ADV_FILTERS));
});

test("expected in n days: next part expected from today through today + n; late and undated are not", () => {
  // TODAY is Friday 2026-11-06.
  const soon = buildOpenPos(
    new Map([
      [
        "1101",
        [
          line({ po: "TODAY", total: 10, requiredDate: "2026-11-06" }),
          line({ po: "DAY7", total: 10, requiredDate: "2026-11-13" }), // today + 7: in at n = 7
          line({ po: "DAY8", total: 10, requiredDate: "2026-11-14" }), // today + 8: out at n = 7
          line({ po: "LATE", total: 10, requiredDate: "2026-11-05" }),
          line({ po: "UNDATED", total: 10 }),
          line({ po: "HERE", total: 10, requiredDate: "2026-11-07", receivedQty: 1 }), // all here
        ],
      ],
    ]),
    JOBS,
    TODAY,
  );
  const within = (days: number) => soon.rows.filter((x) => expectedWithin(x, TODAY, days)).map((x) => x.poNumber).sort();
  assert.deepEqual(within(7), ["DAY7", "TODAY"]);
  assert.deepEqual(within(8), ["DAY7", "DAY8", "TODAY"]);
  assert.deepEqual(within(1), ["TODAY"]);
  assert.equal(soonRange(TODAY, 7), "Nov 6–Nov 13");
});

test("expected in n days: typed n is a whole number from 1 to the max", () => {
  assert.equal(clampSoonDays(0), 1);
  assert.equal(clampSoonDays(-4), 1);
  assert.equal(clampSoonDays(2.6), 3);
  assert.equal(clampSoonDays(10_000), SOON_DAYS_MAX);
});

test("a split PO under Expected in n days: each job by its own next part to arrive", () => {
  const split = buildOpenPos(
    new Map([
      ["1101", [line({ po: "SPLIT", total: 10, requiredDate: "2026-11-08" })]],
      ["1102", [line({ po: "SPLIT", total: 10, requiredDate: "2026-11-20" })]],
    ]),
    JOBS,
    TODAY,
  );
  const row = split.rows.find((x) => x.poNumber === "SPLIT")!;
  const jobs = (days: number) => row.jobIds.filter((j) => shareMeetsPick(row, j, "soon", TODAY, new Map(), days)).sort();
  // The whole PO's next part is in 2 days, so it is in at n = 7, on 1101's card only.
  assert.equal(expectedWithin(row, TODAY, 7), true);
  assert.deepEqual(jobs(7), ["1101"]);
  assert.deepEqual(jobs(14), ["1101", "1102"]);
  // Without n, the default 7.
  assert.deepEqual(row.jobIds.filter((j) => shareMeetsPick(row, j, "soon", TODAY, new Map())), ["1101"]);
});

// ── Readiness "once these arrive" counts only the lines in the window picked (2026-12-03) ──
//
// By request: a PO expected in the next 7 days with another line due in 60 adds only the line
// due in the 7 days to the card's light bar, not both.

const pl = (o: Partial<OpenPoLine> & { lineId: string; itemId: number }): OpenPoLine => ({
  jobId: "1101",
  partNumber: "P",
  description: null,
  quantity: 1,
  receivedQty: 0,
  unitPrice: 1,
  expected: null,
  original: null,
  leftToInvoice: 0,
  ...o,
});
const SOON_LINE = pl({ lineId: "pod:a", itemId: 11, quantity: 2, expected: "2026-11-09" });
const LATER_LINE = pl({ lineId: "pod:b", itemId: 12, quantity: 3, expected: "2027-01-05" });
const LATE_LINE = pl({ lineId: "pod:c", itemId: 13, quantity: 4, expected: "2026-11-01" });
const UNDATED_LINE = pl({ lineId: "pod:d", itemId: 14, quantity: 5 });
const HERE_LINE = pl({ lineId: "pod:e", itemId: 15, quantity: 1, receivedQty: 1, expected: "2026-11-09" });
const SHIP_LINE = pl({ lineId: "pod:f", itemId: 16, partNumber: "Shipping", quantity: 189, expected: "2026-11-09" });
const WINDOW_PO = { poNumber: "W1", jobIds: ["1101"], items: [SOON_LINE, LATER_LINE, LATE_LINE, UNDATED_LINE, HERE_LINE, SHIP_LINE] } as unknown as OpenPoRow;

test("lineBand dates one line by its own expected date", () => {
  assert.equal(lineBand(SOON_LINE, TODAY, 7), "soon");
  assert.equal(lineBand(LATER_LINE, TODAY, 7), "later");
  assert.equal(lineBand(LATE_LINE, TODAY, 7), "before");
  assert.equal(lineBand(UNDATED_LINE, TODAY, 7), "none");
  assert.equal(lineBand(HERE_LINE, TODAY, 7), null, "all here: nothing to arrive");
  assert.equal(lineBand(SHIP_LINE, TODAY, 7), null, "a charge is not a part");
  assert.equal(lineBand(LATER_LINE, TODAY, 60), "soon", "n moves the window");
});

const incoming = (counts?: (l: OpenPoLine) => boolean) => Object.fromEntries(incomingByItem([WINDOW_PO], "1101", counts));

test("Expected in n days counts only the lines due in the n days; Late only the late ones", () => {
  assert.deepEqual(incoming(readinessLines({ basic: true, tile: "soon" }, TODAY, 7)), { 11: 2 });
  assert.deepEqual(incoming(readinessLines({ basic: true, tile: "late" }, TODAY, 7)), { 13: 4 });
});

test("other Basic picks count every line still to come", () => {
  for (const tile of ["notReceived", "all", "after"]) assert.equal(readinessLines({ basic: true, tile }, TODAY, 7), undefined, tile);
  assert.deepEqual(incoming(undefined), { 11: 2, 12: 3, 13: 4, 14: 5 });
});

test("Advanced: the Expected and Timing ticks pick the lines, both together when both are ticked", () => {
  const adv = (expected: string[], timing: string[]) => incoming(readinessLines({ basic: false, expected: new Set(expected), timing: new Set(timing) }, TODAY, 7));
  assert.equal(readinessLines({ basic: false, expected: new Set(), timing: new Set() }, TODAY, 7), undefined, "nothing ticked: every line");
  assert.deepEqual(adv(["soon", "none"], []), { 11: 2, 14: 5 });
  assert.deepEqual(adv([], ["late"]), { 13: 4 });
  assert.deepEqual(adv([], ["coming"]), { 11: 2, 12: 3, 14: 5 }, "coming: today or later, or not dated");
  assert.deepEqual(adv(["soon", "before"], ["coming"]), { 11: 2 }, "within the n days AND still coming");
});
