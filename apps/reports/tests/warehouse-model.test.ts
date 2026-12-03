import { test } from "node:test";
import assert from "node:assert/strict";
import { shapeWarehouseModel, shortName, type ModelLinkRow, type ModelStatusRow } from "../src/lib/warehouse-model-shape";
import { permissionForPath } from "../src/lib/route-permissions";

const row = (tableName: string, kind: string, status: string, subjectArea: string | null = null): ModelStatusRow => ({
  tableName, kind, subjectArea, status, grain: null, description: null, source: null,
});
const link = (factName: string, dimensionName: string, l: string, isEnforced: boolean): ModelLinkRow => ({
  factName, dimensionName, link: l, isEnforced,
});

const TABLES = [
  row("dimension.date", "dimension", "built"),
  row("dimension.job", "dimension", "planned"),
  row("dimension.section", "dimension", "proposed"),
  row("fact.invoice", "fact", "planned", "cost_and_revenue"),
  row("fact.job_hours", "fact", "built", "labor_and_schedule"),
  row("fact.stray", "fact", "not_in_design"),
];

test("the design keeps its order and splits into dimensions and facts", () => {
  const m = shapeWarehouseModel(TABLES, []);
  assert.deepEqual(m.dimensions.map((d) => d.name), ["dimension.date", "dimension.job", "dimension.section"]);
  assert.deepEqual(m.facts.map((f) => f.name), ["fact.invoice", "fact.job_hours"]);
  assert.deepEqual(m.dimensions.map((d) => d.status), ["built", "planned", "proposed"]);
});

test("a table the warehouse has and the design lacks is drift, not part of the model", () => {
  const m = shapeWarehouseModel(TABLES, []);
  assert.deepEqual(m.notInDesign, ["fact.stray"]);
  assert.ok(!m.facts.some((f) => f.name === "fact.stray"));
});

test("only a keyed link between two built tables can be unenforced", () => {
  const m = shapeWarehouseModel(TABLES, [
    link("fact.job_hours", "dimension.date", "key", false), // both built, no foreign key: drift
    link("fact.job_hours", "dimension.job", "code", false), // carries the code: nothing to enforce yet
    link("fact.invoice", "dimension.date", "key", false), // the fact is not built: nothing to enforce yet
  ]);
  assert.deepEqual(m.unenforced, [{ fact: "fact.job_hours", dimension: "dimension.date", link: "key" }]);
  assert.equal(m.links.length, 3);
  assert.equal(shapeWarehouseModel(TABLES, [link("fact.job_hours", "dimension.date", "key", true)]).unenforced.length, 0);
});

test("short names drop the schema", () => {
  assert.equal(shortName("fact.job_hours"), "job_hours");
});

test("the page is behind Data Management's permission", () => {
  assert.equal(permissionForPath("/admin/warehouse-model"), "data-management:view");
});
