import test from "node:test";
import assert from "node:assert/strict";
import type { PartsCostLine } from "../src/lib/sync-totaleto";
import type { BomNode, BomPart } from "../src/lib/job-bom-rules";
import type { JobBom } from "../src/lib/job-bom";
import { assemblyPartsOf } from "../src/lib/build-readiness-assembly-parts";
import { buildOpenPos, type OpenPoJob } from "../src/lib/open-pos-rules";
import {
  assembliesForItems,
  assemblyIndex,
  assemblyKeysOf,
  assemblyReadiness,
  assemblyStatusOf,
  incomingByItem,
  NO_ASSEMBLY,
  onlyOutsideAssemblies,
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

test("a PO's place against assemblies, over every job it charges; Basic's box hides only POs known to be in none", () => {
  const index = assemblyIndex(UNITS);
  // 1101 has assemblies; 1102 has none read yet.
  const only1101 = new Map([["1101", index]]);
  assert.deepEqual([...assemblyStatusOf(row("MORE"), only1101)], ["in"]);
  assert.deepEqual([...assemblyStatusOf(row("SHIP"), only1101)], ["none"]);
  assert.deepEqual([...assemblyStatusOf(row("MIX"), only1101)].sort(), ["in", "nodata", "none"]);
  assert.equal(onlyOutsideAssemblies(assemblyStatusOf(row("SHIP"), only1101)), true);
  assert.equal(onlyOutsideAssemblies(assemblyStatusOf(row("MORE"), only1101)), false);
  // Partly unknown (a job with no data yet): never hidden.
  assert.equal(onlyOutsideAssemblies(new Set(["none", "nodata"])), false);
  assert.equal(onlyOutsideAssemblies(undefined), false);
});

test("an assembly that needs nothing has no readiness to show", () => {
  const r = assemblyReadiness({ key: "Z", label: "Z", requiredQty: 0, coveredQty: 0, items: {} }, new Map());
  assert.equal(r.now, null);
  assert.equal(r.after, null);
});
