import test from "node:test";
import assert from "node:assert/strict";
import type { PartsCostLine } from "../src/lib/sync-totaleto";
import type { BomNode, BomPart } from "../src/lib/job-bom-rules";
import type { JobBom } from "../src/lib/job-bom";
import { assemblyPartsOf, bomSectionsOf, parseReadinessParts, readinessPartsVersion, READINESS_PARTS_VERSION } from "../src/lib/build-readiness-assembly-parts";
import { classifyJobBom } from "../src/lib/build-readiness-sync";
import { quantityReadiness } from "../src/lib/job-bom-rules";
import { buildOpenPos, deliveryMix, type OpenPoJob } from "../src/lib/open-pos-rules";
import {
  readinessForItems,
  readinessOrder,
  type CardReadiness,
  poImpact,
  supplierDependence,
  assembliesForItems,
  assemblyIndex,
  assemblyKeysOf,
  assemblyReadiness,
  assemblyStatusOf,
  incomingByItem,
  isLooseKey,
  NO_ASSEMBLY,
  onlyLooseParts,
  readinessOutdated,
  assemblyTreeFor,
  treePath,
  sectionNodeKey,
  dueByItem,
  readyBy,
  readinessSteps,
} from "../src/lib/open-pos-assemblies";

// Open POs' Split by assembly: which assembly a PO line goes under, and each assembly's
// readiness now and once the POs shown arrive.

// ── The BOM side: each unit's own parts, as the Build Readiness pass stores them ──────────

function part(id: number, qty: number, receivedQty: number): BomPart {
  return {
    id, pn: `P${id}`, desc: "", manufacturer: "", qty, poQty: 0, receivedQty, unitPrice: 1, costBasis: "none", source: "po", release: "contentsOnly",
    isAssembly: false, pullQty: 0, requiredDate: null, expectedDate: null, originalDate: null, revisedDate: null, poDate: null, receivedDate: null,
    status: receivedQty >= qty ? "received" : "ordered", hold: false, supplier: null, poId: null, packetId: null, packetLabel: null,
  };
}
function node(o: Partial<BomNode>): BomNode {
  return {
    key: "n", id: 1, depth: 1, label: "Node", pn: "", desc: "", isAssembly: true, release: "contentsOnly", self: null, packetId: null, packetLabel: null,
    children: [], parts: [], stats: { total: 0, received: 0, noPO: 0, ordered: 0, stock: 0, pct: 0 }, totalCost: 0, totalPartQty: 0, nestedAssemblies: 0, ...o,
  };
}

// walkJobBomUnits keys a sub-assembly by its parent's key path: "A" then "A/B".
const sub = node({ key: "B", label: "B-100 — Bracket", parts: [part(20, 4, 4)] });
const asmA = node({ key: "A", label: "A-100 — Frame", self: part(10, 1, 0), parts: [part(11, 10, 2), part(12, 5, 5), part(11, 3, 0)], children: [sub] });
const empty = node({ key: "E", label: "E-100 — Nothing yet" });
const section = node({ key: "s1", depth: 0, isAssembly: false, label: "Section 1 · Base", children: [asmA, empty], parts: [part(30, 2, 0)] });
const BOM: JobBom = { jobId: "1101", roots: [section], grandTotalCost: 0, grandTotalPartQty: 0, rowCount: 0, vendors: [] };

test("each unit keeps its OWN parts: its buy line and direct parts, a sub-assembly's under its own key", () => {
  const units = assemblyPartsOf(BOM);
  assert.deepEqual(
    units.map((u) => u.key),
    ["A", "A/B", "s1/s1-loose"],
  );
  // Self line first, then direct parts; part 11 twice under A: the first edge only.
  assert.deepEqual(units[0].parts, [
    [10, 1, 0],
    [11, 10, 2],
    [12, 5, 5],
  ]);
  assert.deepEqual(units[1].parts, [[20, 4, 4]]);
  // A section's loose parts say which section; an assembly with no parts is left out.
  assert.equal(units[2].label, "Loose parts · Section 1 · Base");
  assert.deepEqual(units[2].parts, [[30, 2, 0]]);
});

test("for the page: assemblies with a part on open lines, totals over ALL their parts", () => {
  const units = assembliesForItems(assemblyPartsOf(BOM), new Set([11, 30]));
  assert.deepEqual(
    units.map((u) => u.key),
    ["A", "s1/s1-loose"],
  );
  // A: needs 1 + 10 + 5 = 16, has 0 + 2 + 5 = 7. Only part 11 travels: it's on an open line.
  assert.equal(units[0].requiredQty, 16);
  assert.equal(units[0].coveredQty, 7);
  assert.deepEqual(units[0].items, { "11": [10, 2] });
});

// ── The PO side ────────────────────────────────────────────────────────────────────────────

const TODAY = "2026-11-06";
const JOBS: OpenPoJob[] = [
  { jobId: "1101", jobName: "Alpha", status: "Active" },
  { jobId: "1102", jobName: "Bravo", status: "Active" },
];
let n = 0;
const line = (o: Partial<PartsCostLine> & { po: string }): PartsCostLine => ({
  lineId: `pod:${++n}`, itemId: null, purchaseDate: "2026-09-01", invoicedDate: null, requiredDate: "2026-12-01", receivedQty: 0, supplier: "Acme",
  manufacturer: null, category: null, poNumber: o.po, partNumber: "P", description: null, quantity: 1, unitPrice: 1, totalPrice: 1,
  invoicedAmount: 0, actualAmount: 0, ...o,
});

const open = buildOpenPos(
  new Map([
    [
      "1101",
      [
        line({ po: "MIX", itemId: 11, quantity: 6, receivedQty: 0 }), // in A, and in L below
        line({ po: "MIX", itemId: 99, quantity: 1 }), // on no assembly
        line({ po: "MIX", itemId: null, partNumber: "SHIPPING", quantity: 1 }), // a charge: no assembly's
        line({ po: "SHIP", itemId: null, partNumber: "Shipping", quantity: 1 }),
        line({ po: "MORE", itemId: 11, quantity: 20, receivedQty: 5 }),
      ],
    ],
    ["1102", [line({ po: "MIX", itemId: 12, quantity: 2 })]],
  ]),
  JOBS,
  TODAY,
);
const row = (po: string) => open.rows.find((r) => r.poNumber === po)!;
const UNITS = [
  { key: "A", label: "A", requiredQty: 16, coveredQty: 7, items: { "11": [10, 2] as [number, number] } },
  { key: "L", label: "Loose", requiredQty: 3, coveredQty: 2, items: { "11": [3, 2] as [number, number] } },
];

test("a PO goes under every assembly its job's lines are for; unknown parts under none; charges skipped", () => {
  const index = assemblyIndex(UNITS);
  assert.deepEqual(assemblyKeysOf(row("MIX"), "1101", index), ["A", "L", NO_ASSEMBLY]);
  // Only the card's job's lines: 1102's line of MIX is part 12, in no 1102 assembly here.
  assert.deepEqual(assemblyKeysOf(row("MIX"), "1102", index), [NO_ASSEMBLY]);
  // A PO of charges alone still has a heading to go under.
  assert.deepEqual(assemblyKeysOf(row("SHIP"), "1101", index), [NO_ASSEMBLY]);
});

test("readiness now, and after the POs shown arrive: each part capped at what the BOM needs", () => {
  const unit = UNITS[0];
  // Nothing shown: after is now.
  assert.deepEqual(assemblyReadiness(unit, new Map()), { now: 44, after: 44, requiredQty: 16, coveredQty: 7, coveredAfter: 7 });
  // MIX brings 6 of part 11: 2 + 6 = 8 of 10, so 7 + 6 = 13 of 16.
  // (Part 99 is incoming too, but in no assembly; the charge line brings nothing.)
  const mix = incomingByItem([row("MIX")], "1101");
  assert.deepEqual([...mix], [
    [11, 6],
    [99, 1],
  ]);
  assert.equal(assemblyReadiness(unit, mix).after, 81);
  // MIX and MORE bring 6 + 15 = 21: part 11 is capped at its 10, so 7 + 8 = 15 of 16.
  const both = incomingByItem([row("MIX"), row("MORE")], "1101");
  assert.equal(both.get(11), 21);
  assert.deepEqual(assemblyReadiness(unit, both), { now: 44, after: 94, requiredQty: 16, coveredQty: 7, coveredAfter: 15 });
});

test("loose parts: a section's own loose parts and parts not on the BOM; charges are neither", () => {
  assert.equal(isLooseKey(NO_ASSEMBLY), true);
  assert.equal(isLooseKey("S10/S10-loose"), true);
  assert.equal(isLooseKey("S10/123/456"), false);
  // 1101: part 11 in a real assembly, part 99 among section S10's loose parts. 1102: no data yet.
  const only1101 = new Map([["1101", new Map([[11, ["S10/1/2"]], [99, ["S10/S10-loose"]]])]]);
  assert.deepEqual([...assemblyStatusOf(row("MORE"), only1101)], ["in"]);
  assert.deepEqual([...assemblyStatusOf(row("MIX"), only1101)].sort(), ["in", "loose", "nodata"]);
  // A part on no BOM at all is loose too.
  const noBom = new Map([["1101", new Map<number, string[]>()]]);
  assert.deepEqual([...assemblyStatusOf(row("MORE"), noBom)], ["loose"]);
  // Charges alone: nowhere, so neither listed by "Loose parts" nor hidden by "Exclude loose parts".
  assert.deepEqual([...assemblyStatusOf(row("SHIP"), only1101)], []);
});

test("Basic's Exclude loose parts hides only POs known to be all loose", () => {
  assert.equal(onlyLooseParts(new Set(["loose"])), true);
  assert.equal(onlyLooseParts(new Set(["loose", "in"])), false);
  // Partly unknown (a job with no data yet): never hidden.
  assert.equal(onlyLooseParts(new Set(["loose", "nodata"])), false);
  assert.equal(onlyLooseParts(new Set()), false);
  assert.equal(onlyLooseParts(undefined), false);
});

test("an assembly that needs nothing has no readiness to show", () => {
  const r = assemblyReadiness({ requiredQty: 0, coveredQty: 0, items: {} }, new Map());
  assert.equal(r.now, null);
  assert.equal(r.after, null);
});

// ── The project card's bar: job readiness now, and once the card's POs arrive ─────────────

test("the job parts the pass stores give exactly Build Readiness's own job figure", () => {
  const c = classifyJobBom(BOM, "1101", "Alpha", Date.UTC(2026, 10, 6));
  // Stamped with the format version, so Open POs can tell an out-of-date copy.
  assert.equal(c.readinessParts.v, READINESS_PARTS_VERSION);
  const r = quantityReadiness(c.readinessParts.job.map(([, qty, inHand]) => ({ qty, receivedQty: inHand })));
  assert.equal(r.pct, c.overallReadinessPct);
  assert.equal(Math.round(r.requiredQty), c.requiredQtyTotal);
  assert.equal(Math.round(r.coveredQty), c.coveredQtyTotal);
  // Each part once (part 11 sits under A twice), as flattenBomParts lists them.
  assert.equal(new Set(c.readinessParts.job.map(([id]) => id)).size, c.readinessParts.job.length);
  assert.deepEqual(
    c.readinessParts.units.map((u) => u.key),
    ["A", "A/B", "s1/s1-loose"],
  );
});

test("stored readiness parts read back in both shapes; anything else is unreadable", () => {
  const job: [number, number, number][] = [[11, 10, 2]];
  assert.deepEqual(parseReadinessParts(JSON.stringify({ units: [], job })), { units: [], job });
  // Written before the job's parts were added: units only, no job readiness yet.
  assert.deepEqual(parseReadinessParts(JSON.stringify([{ key: "A", label: "A", parts: [] }])), { units: [{ key: "A", label: "A", parts: [] }], job: [] });
  assert.equal(parseReadinessParts("not json"), null);
  assert.equal(parseReadinessParts(JSON.stringify({ nope: true })), null);
  assert.equal(parseReadinessParts(null), null);
});

test("stored readiness format version: bare array 0, unstamped object 1, else its own v", () => {
  assert.equal(readinessPartsVersion(JSON.stringify([])), 0);
  assert.equal(readinessPartsVersion(JSON.stringify({ units: [], job: [] })), 1);
  assert.equal(readinessPartsVersion(JSON.stringify({ v: 3, units: [], job: [] })), 3);
  assert.equal(readinessPartsVersion(JSON.stringify({ v: "x", units: [] })), 1);
  assert.equal(readinessPartsVersion(JSON.stringify({ nope: true })), null);
  assert.equal(readinessPartsVersion("not json"), null);
  assert.equal(readinessPartsVersion(null), null);
});

test("a refresh is asked for only when the BOM was read but its readiness is missing or older", () => {
  const current = JSON.stringify({ v: READINESS_PARTS_VERSION, units: [], job: [] });
  // The pass ran before the deploy that added the column (found live 2026-12-04).
  assert.equal(readinessOutdated("ok", null), true);
  assert.equal(readinessOutdated("notReleased", null), true);
  // Written in the first shape (units only).
  assert.equal(readinessOutdated("ok", JSON.stringify([])), true);
  assert.equal(readinessOutdated("ok", current), false);
  assert.equal(readinessOutdated("ok", JSON.stringify({ v: READINESS_PARTS_VERSION + 1, units: [], job: [] })), false);
  // No BOM, or the read failed: no copy by design, and a refresh is no promise of one.
  assert.equal(readinessOutdated("empty", null), false);
  assert.equal(readinessOutdated("failed", null), false);
  // Written by the latest pass (it started before this row): a refresh would bring it.
  const passStart = new Date("2026-12-04T13:00:00Z");
  assert.equal(readinessOutdated("ok", null, new Date("2026-12-04T13:05:00Z"), passStart), true);
  // Left over from before it (a job the pass no longer covers, or one it hasn't reached yet).
  assert.equal(readinessOutdated("ok", null, new Date("2026-10-05T18:23:00Z"), passStart), false);
  // No pass recorded: by the row alone.
  assert.equal(readinessOutdated("ok", null, new Date("2026-10-05T18:23:00Z"), null), true);
});

test("a malformed entry costs only itself: the rest of the job's parts still read", () => {
  const json = JSON.stringify({
    units: [{ key: "A", label: "A", parts: [[11, 2, 1], "junk", [12, "x", 0], [13, 1]] }, null, { label: "no key", parts: [] }, { key: "B", parts: [[14, 1, 1]] }],
    job: [[11, 2, 1], { id: 12 }],
  });
  assert.deepEqual(parseReadinessParts(json), {
    units: [
      { key: "A", label: "A", parts: [[11, 2, 1]] },
      { key: "B", label: "B", parts: [[14, 1, 1]] },
    ],
    job: [[11, 2, 1]],
  });
});

test("job readiness after: what the card's POs bring, each part capped at what the job needs", () => {
  // Job needs 10 of part 11 (2 in hand) and 6 of part 12 (6 in hand): 8 of 16 now.
  const job = readinessForItems(
    [
      [11, 10, 2],
      [12, 6, 6],
    ],
    new Set([11]),
  );
  // Part 12 is in hand in full, so nothing short is left off the POs.
  assert.deepEqual(job, { requiredQty: 16, coveredQty: 8, items: { "11": [10, 2] }, shortNotOnPos: 0 });
  // MIX brings 6 of part 11: 14 of 16. MIX and MORE bring 21: capped at 10, so 16 of 16.
  assert.deepEqual(assemblyReadiness(job, incomingByItem([row("MIX")], "1101")), { now: 50, after: 88, requiredQty: 16, coveredQty: 8, coveredAfter: 14 });
  assert.equal(assemblyReadiness(job, incomingByItem([row("MIX"), row("MORE")], "1101")).after, 100);
  // No POs on the card: after is now.
  assert.equal(assemblyReadiness(job, new Map()).after, 50);
});

test("ordering project cards by readiness: least ready; no data last", () => {
  const cards = {
    small: { now: 40, after: 90 }, // +50
    big: { now: 60, after: 65 }, // +5
    stuck: { now: 20, after: 20 }, // +0
    tie: { now: 30, after: 80 }, // +50, less ready than "small"
    none: { now: null, after: null },
  };
  const order = Object.entries(cards)
    .sort(([, a], [, b]) => readinessOrder("least", a, b))
    .map(([k]) => k);
  assert.deepEqual(order, ["stuck", "tie", "small", "big", "none"]);
  assert.equal(readinessOrder("least", cards.none, { now: null, after: null }), 0);
});

test("Soonest to 100%: reaching 100% soonest first, then no date, then can't finish (furthest along first)", () => {
  const cards: Record<string, CardReadiness> = {
    later: { now: 40, after: 100, by: { kind: "date", date: "2026-12-20" } },
    sooner: { now: 30, after: 100, by: { kind: "date", date: "2026-12-10" } },
    sameDayReadier: { now: 70, after: 100, by: { kind: "date", date: "2026-12-10" } },
    undated: { now: 50, after: 90, by: { kind: "undated", parts: 1 } },
    shortFar: { now: 20, after: 60, by: { kind: "short", parts: 3 } },
    shortClose: { now: 50, after: 95, by: { kind: "short", parts: 1 } },
    done: { now: 100, after: 100, by: { kind: "ready" } },
    none: { now: null, after: null },
  };
  const order = Object.entries(cards)
    .sort(([, a], [, b]) => readinessOrder("soonest", a, b))
    .map(([k]) => k);
  assert.deepEqual(order, ["sameDayReadier", "sooner", "later", "undated", "shortClose", "shortFar", "done", "none"]);
});

test("one PO's effect on its job: the job and each assembly it feeds, not-on-BOM and charges apart", () => {
  // Job 1101: part 11 in real assembly "S10/1/2" and in section S10's loose parts; 99 on no assembly.
  const ja = {
    computedAt: "2026-11-06T12:00:00.000Z",
    tree: [],
    units: [
      { key: "S10/1/2", label: "A-100 — Frame", requiredQty: 16, coveredQty: 7, items: { "11": [10, 2] as [number, number] } },
      { key: "S10/S10-loose", label: "Loose parts · S10", requiredQty: 4, coveredQty: 1, items: { "11": [3, 1] as [number, number] } },
    ],
    job: { requiredQty: 20, coveredQty: 8, items: { "11": [10, 2] as [number, number] } },
  };
  const mix = row("MIX"); // 1101: part 11 × 6 still to come, part 99 × 1, a SHIPPING charge
  const i = poImpact(mix, "1101", ja)!;
  // The job: 8 + 6 = 14 of 20.
  assert.deepEqual(i.job, { now: 40, after: 70, requiredQty: 20, coveredQty: 8, coveredAfter: 14 });
  // Both assemblies part 11 is in, the bigger gain first: loose 25 → 75 (+50), then A 44 → 81 (+37).
  assert.deepEqual(
    i.assemblies.map((a) => [a.label, a.loose, a.readiness.now, a.readiness.after]),
    [
      ["Loose parts · S10", true, 25, 75],
      ["A-100 — Frame", false, 44, 81],
    ],
  );
  const pn = (ids: string[]) => ids.map((id) => mix.items.find((l) => l.lineId === id)!.partNumber);
  assert.equal(i.notOnBom.length, 1); // part 99
  assert.deepEqual(pn(i.charges), ["SHIPPING"]);
  // A job with no assemblies in Build Readiness: nothing to say.
  assert.equal(poImpact(mix, "1102", undefined), null);
});

test("a supplier's dependence: the share of its jobs' missing quantity its POs bring; jobs without data apart", () => {
  // Job 1101 needs 20, has 8: 12 missing, part 11 needing 10 with 2 in hand. 1102 has no data.
  const byJob = new Map([
    ["1101", { computedAt: "2026-11-06T12:00:00.000Z", units: [], tree: [], job: { requiredQty: 20, coveredQty: 8, items: { "11": [10, 2] as [number, number] } } }],
  ]);
  // MIX brings 6 of part 11: 6 of the 12 missing.
  const one = supplierDependence([row("MIX")], byJob);
  assert.equal(one.pct, 50);
  assert.deepEqual([one.missingQty, one.bringsQty], [12, 6]);
  assert.deepEqual(one.jobs.map((j) => [j.jobId, j.now, j.after]), [["1101", 40, 70]]);
  assert.deepEqual(one.noData, ["1102"]);
  // MIX and MORE bring 21 of part 11, capped at the 8 it lacks: 8 of 12.
  assert.equal(supplierDependence([row("MIX"), row("MORE")], byJob).pct, 67);
  // Nothing missing: no share to show.
  const full = new Map([["1101", { computedAt: "", units: [], tree: [], job: { requiredQty: 10, coveredQty: 10, items: {} } }]]);
  assert.equal(supplierDependence([row("MORE")], full).pct, null);
  // No job with data at all.
  assert.equal(supplierDependence([row("MIX")], new Map()).pct, null);
});

// ── The assembly tree and the date to 100% (2026-12-04) ───────────────────────────────────

// Section s2: top assembly T with no parts of its own, its AA (ready) and AB (nothing in hand).
const aa = node({ key: "AA", label: "AA", parts: [part(40, 5, 5)] });
const ab = node({ key: "AB", label: "AB", parts: [part(41, 5, 0)] });
const top = node({ key: "T", label: "T", children: [aa, ab] });
const section2 = node({ key: "s2", depth: 0, isAssembly: false, label: "Section 2", children: [top] });
const TREE_BOM: JobBom = { jobId: "1101", roots: [section, section2], grandTotalCost: 0, grandTotalPartQty: 0, rowCount: 0, vendors: [] };

test("stored units carry their parent and section; a part-less assembly with parts below it is kept", () => {
  const units = assemblyPartsOf(TREE_BOM);
  assert.deepEqual(
    units.map((u) => [u.key, u.parent, u.section, u.parts.length]),
    [
      ["A", null, "s1", 3],
      ["A/B", "A", "s1", 1],
      ["s1/s1-loose", null, "s1", 1],
      // T has no parts of its own, but AA and AB under it do. E (nothing anywhere) stays out.
      ["T", null, "s2", 0],
      ["T/AA", "T", "s2", 1],
      ["T/AB", "T", "s2", 1],
    ],
  );
  assert.deepEqual(bomSectionsOf(TREE_BOM), [
    { key: "s1", label: "Section 1 · Base" },
    { key: "s2", label: "Section 2" },
  ]);
});

test("the tree: each heading over everything under it, so T goes 50% → 100% when only AB is coming", () => {
  const parts = { units: assemblyPartsOf(TREE_BOM), job: [], sections: bomSectionsOf(TREE_BOM) };
  // Only part 41 (AB's) is on a PO: section 1 and AA have nothing on one, so they're left out.
  const tree = assemblyTreeFor(parts, new Set([41]));
  assert.deepEqual(
    tree.map((n) => [n.key, n.parent, n.kind]),
    [
      [sectionNodeKey("s2"), null, "section"],
      ["T", sectionNodeKey("s2"), "assembly"],
      ["T/AB", "T", "assembly"],
    ],
  );
  const t = tree.find((n) => n.key === "T")!;
  // T: AA's 5 of 5 and AB's 0 of 5, so 50% now; AB's PO for 5 brings it to 100%.
  assert.deepEqual([t.requiredQty, t.coveredQty, t.items], [10, 5, { "41": [5, 0] }]);
  const r = assemblyReadiness(t, new Map([[41, 5]]));
  assert.deepEqual([r.now, r.after], [50, 100]);
  assert.deepEqual(treePath("T/AB", new Map(tree.map((n) => [n.key, n]))), [sectionNodeKey("s2"), "T", "T/AB"]);
  // Not in the tree: just itself.
  assert.deepEqual(treePath("ZZ", new Map()), ["ZZ"]);
  // A copy older than version 2 has no parents: no tree.
  assert.deepEqual(assemblyTreeFor({ units: [{ key: "A", label: "A", parts: [[41, 5, 0]] }], job: [] }, new Set([41])), []);
});

test("a PO goes under the assemblies it still has something due for; all here, by all its lines", () => {
  const due = buildOpenPos(
    new Map([
      [
        "1101",
        [
          // The T90036 case: its BOM line has arrived; what's still due is on no BOM.
          line({ po: "DONE", itemId: 11, quantity: 14, receivedQty: 14 }),
          line({ po: "DONE", itemId: 99, quantity: 27, receivedQty: 13 }),
          // All here (waiting on its invoice): by all its lines, as before.
          line({ po: "HERE", itemId: 11, quantity: 2, receivedQty: 2 }),
        ],
      ],
    ]),
    JOBS,
    TODAY,
  );
  const index = assemblyIndex(UNITS);
  const of = (po: string) => assemblyKeysOf(due.rows.concat(due.here).find((r) => r.poNumber === po)!, "1101", index);
  assert.deepEqual(of("DONE"), [NO_ASSEMBLY]);
  assert.deepEqual(of("HERE"), ["A", "L"]);
  // The filters go by the same lines, so Exclude loose parts hides DONE: its listing is loose only.
  const status = (po: string) => assemblyStatusOf(due.rows.concat(due.here).find((r) => r.poNumber === po)!, new Map([["1101", index]]));
  assert.deepEqual([...status("DONE")], ["loose"]);
  assert.equal(onlyLooseParts(status("DONE")), true);
  assert.deepEqual([...status("HERE")], ["in"]);
});

test("100% by: the date of the line that covers each part's shortfall, the latest of them; or why not", () => {
  const dated = buildOpenPos(
    new Map([
      [
        "1101",
        [
          line({ po: "P1", itemId: 41, quantity: 3, expectedDate: "2026-12-10" }),
          line({ po: "P2", itemId: 41, quantity: 4, expectedDate: "2026-12-20" }),
          line({ po: "P3", itemId: 42, quantity: 1, expectedDate: "2026-12-05" }),
          line({ po: "P4", itemId: 43, quantity: 9, expectedDate: null, requiredDate: null }),
        ],
      ],
    ]),
    JOBS,
    TODAY,
  );
  const due = dueByItem(dated.rows, "1101");
  const unit = (items: Record<string, [number, number]>, shortNotOnPos = 0) => {
    const req = Object.values(items).reduce((s, [q]) => s + q, 0);
    const cov = Object.values(items).reduce((s, [q, h]) => s + Math.min(q, h), 0);
    return { requiredQty: req, coveredQty: cov, items, shortNotOnPos };
  };
  // Part 41 short 5: P1's 3 aren't enough, P2's 4 finish it on Dec 20. Part 42 short 1: Dec 5.
  assert.deepEqual(readyBy(unit({ "41": [5, 0], "42": [1, 0] }), due), { kind: "date", date: "2026-12-20" });
  // Short 2 of part 41: P1 alone covers it, Dec 10.
  assert.deepEqual(readyBy(unit({ "41": [5, 3] }), due), { kind: "date", date: "2026-12-10" });
  // Short 9 of part 41: its open lines bring only 7.
  assert.deepEqual(readyBy(unit({ "41": [9, 0] }), due), { kind: "short", parts: 1 });
  // A short part on no PO at all can't finish either, whatever the rest does.
  assert.deepEqual(readyBy(unit({ "42": [1, 0] }, 2), due), { kind: "short", parts: 2 });
  // The line that would finish part 43 has no expected date.
  assert.deepEqual(readyBy(unit({ "43": [9, 0] }), due), { kind: "undated", parts: 1 });
  // Nothing short: ready now.
  assert.deepEqual(readyBy(unit({ "41": [5, 5] }), due), { kind: "ready" });
});

test("readiness over time: now, overdue lines at today, then each expected day; undated counted apart", () => {
  // Needs 10 of 41 and 10 of 42 (20), 5 + 5 in hand: 50% now.
  const unit = { requiredQty: 20, coveredQty: 10, items: { "41": [10, 5] as [number, number], "42": [10, 5] as [number, number] } };
  const due = new Map([
    [41, [{ qty: 2, expected: "2026-11-01" }, { qty: 9, expected: "2026-12-10" }]], // overdue 2, then 9 (only 3 count: capped)
    [42, [{ qty: 5, expected: "2026-12-20" }, { qty: 1, expected: null }]],
  ]);
  const r = readinessSteps(unit, due, TODAY);
  assert.deepEqual(r.steps, [
    { date: TODAY, pct: 50, overdue: false },
    { date: TODAY, pct: 60, overdue: true }, // the overdue 2: 12 of 20
    { date: "2026-12-10", pct: 75, overdue: false }, // 41 full: 15 of 20
    { date: "2026-12-20", pct: 100, overdue: false },
  ]);
  // The undated line (1 of 42) adds nothing: 42 is already full by Dec 20.
  assert.equal(r.withUndated, 100);
});

test("readiness over time: when only late lines finish the job, the 100% step is the overdue one", () => {
  // Needs 10, 4 in hand, the other 6 on a line expected before today. "100% by" gives that past
  // date (the card says overdue); the chart puts it at today, marked overdue, so its caption says
  // "if the late lines came today" and not "reaches 100% today".
  const unit = { requiredQty: 10, coveredQty: 4, items: { "41": [10, 4] as [number, number] } };
  const due = new Map([[41, [{ qty: 6, expected: "2026-11-01" }]]]);
  assert.deepEqual(readinessSteps(unit, due, TODAY).steps, [
    { date: TODAY, pct: 40, overdue: false },
    { date: TODAY, pct: 100, overdue: true },
  ]);
  assert.deepEqual(readyBy(unit, due), { kind: "date", date: "2026-11-01" });
});

test("the card's pie: each part line still to come once, overdue first, else late or on time against required", () => {
  const mixed = buildOpenPos(
    new Map([
      [
        "1101",
        [
          line({ po: "M", lineId: "pod:9001", itemId: 1, quantity: 2, expectedDate: "2026-11-01" }), // overdue (also after required)
          line({ po: "M", lineId: "pod:9002", itemId: 2, quantity: 2, expectedDate: "2026-12-20" }), // late: required Dec 10
          line({ po: "M", lineId: "pod:9003", itemId: 3, quantity: 2, expectedDate: "2026-12-05" }), // on time
          line({ po: "M", lineId: "pod:9004", itemId: 4, quantity: 2, expectedDate: "2026-12-05" }), // no required date
          line({ po: "M", lineId: "pod:9005", itemId: 5, quantity: 2, receivedQty: 2 }), // here: left out
          line({ po: "M", lineId: "pod:9006", itemId: null, partNumber: "SHIPPING", quantity: 1 }), // a charge: left out
        ],
      ],
    ]),
    JOBS,
    TODAY,
  );
  const required = new Map([
    ["pod:9001", "2026-10-01"],
    ["pod:9002", "2026-12-10"],
    ["pod:9003", "2026-12-10"],
  ]);
  assert.deepEqual(deliveryMix(mixed.rows, TODAY, required), { overdue: 1, late: 1, onTime: 1, noDate: 1 });
  assert.deepEqual(deliveryMix(mixed.rows, TODAY, required, "1102"), { overdue: 0, late: 0, onTime: 0, noDate: 0 });
});
