import { test } from "node:test";
import assert from "node:assert/strict";
import { shapeWarehouseModel, shortName, type ModelLinkRow, type ModelStatusRow } from "../src/lib/warehouse-model-shape";
import { permissionForPath } from "../src/lib/route-permissions";
import { DOMAINS, FLOW_BANDS, FLOW_COLUMNS, FLOW_LANES, JOB_FLOW, RELATIONSHIPS, SYSTEMS, builtCount, coverageOf, entityCoverage, entityNames } from "../src/lib/business-model";

const row = (tableName: string, kind: string, status: string, subjectArea: string | null = null): ModelStatusRow => ({
  tableName, kind, subjectArea, status, grain: null, description: null, source: null,
});
const link = (factName: string, dimensionName: string, l: string, isEnforced: boolean, isOneToOne = false): ModelLinkRow => ({
  factName, dimensionName, link: l, isEnforced, isOneToOne,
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
  assert.deepEqual(m.unenforced, [{ fact: "fact.job_hours", dimension: "dimension.date", link: "key", oneToOne: false }]);
  assert.equal(m.links.length, 3);
  assert.equal(shapeWarehouseModel(TABLES, [link("fact.job_hours", "dimension.date", "key", true)]).unenforced.length, 0);
});

test("short names drop the schema", () => {
  assert.equal(shortName("fact.job_hours"), "job_hours");
});

test("the page is behind Data Management's permission", () => {
  assert.equal(permissionForPath("/admin/warehouse-model"), "data-management:view");
});

test("a business table's coverage is looked up in the catalog, and a table the design lacks says so", () => {
  const m = shapeWarehouseModel(TABLES, []);
  assert.equal(coverageOf(m, "fact.job_hours"), "built");
  assert.equal(coverageOf(m, "dimension.job"), "planned");
  assert.equal(coverageOf(m, "dimension.section"), "proposed");
  assert.equal(coverageOf(m, "fact.service_request"), "missing");
  assert.equal(coverageOf(m, "fact.stray"), "missing"); // in the warehouse, not in the design
});

test("the business flow and conceptual model only name things that exist", () => {
  const names = entityNames();
  assert.equal(new Set(names).size, names.length, "entity names are unique");
  for (const r of RELATIONSHIPS) {
    assert.ok(names.includes(r.from), `relationship from an unknown entity: ${r.from}`);
    assert.ok(names.includes(r.to), `relationship to an unknown entity: ${r.to}`);
  }
  // An entity nothing relates to is a box with no line: it does not belong in the picture yet.
  for (const n of names) assert.ok(RELATIONSHIPS.some((r) => r.from === n || r.to === n), `no relationship for ${n}`);
  const tables = [...JOB_FLOW.flatMap((s) => s.tables), ...DOMAINS.flatMap((d) => d.entities.flatMap((e) => e.tables))];
  for (const t of tables) assert.match(t, /^(fact|dimension)\.[a-z_]+$/, `not a warehouse table name: ${t}`);
  for (const s of JOB_FLOW) {
    assert.ok(s.systems.length > 0, `${s.name} names no system`);
    assert.ok(s.teams.length > 0 && s.tables.length > 0, `${s.name} names no team or no table`);
    // A date can only be in the warehouse if its system is copied there.
    for (const d of s.dates) if (d.inWarehouse) assert.equal(SYSTEMS[d.system].feed, "copied", `${s.name}: ${d.name}`);
  }
});

test("an entity is built once any of its tables is, and a stage counts only its built tables", () => {
  const m = shapeWarehouseModel(TABLES, []);
  assert.equal(entityCoverage(m, ["dimension.job", "fact.job_hours"]), "built");
  assert.equal(entityCoverage(m, ["dimension.job", "dimension.section"]), "planned");
  assert.equal(entityCoverage(m, ["fact.service_request"]), "missing");
  assert.equal(entityCoverage(m, []), "missing");
  assert.equal(builtCount(m, ["fact.job_hours", "dimension.date", "dimension.job", "fact.work_order"]), 2);
});

test("a link is many to one unless the warehouse says the fact holds one row per dimension row", () => {
  const m = shapeWarehouseModel(TABLES, [
    link("fact.job_hours", "dimension.date", "key", true),
    link("fact.job_hours", "dimension.job", "key", true, true),
  ]);
  assert.deepEqual(m.links.map((l) => l.oneToOne), [false, true]);
});

test("every relationship says how many at both ends", () => {
  for (const r of RELATIONSHIPS) {
    assert.ok(["one", "many"].includes(r.fromCard) && ["one", "many"].includes(r.toCard), `${r.from} to ${r.to}`);
    assert.doesNotMatch(r.verb, / an?$/, `the verb should not end in an article now the count is spelled out: ${r.verb}`);
  }
});

test("stages on the same row of the flow picture never overlap, and all fit the grid", () => {
  for (const s of JOB_FLOW) {
    assert.ok(s.lane.from >= 1 && s.lane.to <= FLOW_COLUMNS && s.lane.from <= s.lane.to, s.name);
    for (const o of JOB_FLOW) {
      if (o === s || o.lane.row !== s.lane.row) continue;
      assert.ok(s.lane.to < o.lane.from || o.lane.to < s.lane.from, `${s.name} overlaps ${o.name}`);
    }
  }
});

test("every stage sits in a labelled row, and a band holds only stages of its section", () => {
  for (const s of JOB_FLOW) assert.ok(s.lane.row >= 1 && s.lane.row <= FLOW_LANES.length, s.name);
  for (const band of FLOW_BANDS) {
    const inside = JOB_FLOW.filter(
      (s) => s.lane.row >= band.rowFrom && s.lane.row <= band.rowTo && s.lane.from <= band.to && s.lane.to >= band.from,
    );
    assert.ok(inside.length > 1, band.label);
    for (const s of inside) {
      assert.ok(s.lane.from >= band.from && s.lane.to <= band.to, `${s.name} sticks out of ${band.label}`);
      assert.ok(band.label.includes(`Section ${s.section}`), `${s.name} is not in ${band.label}`);
    }
  }
});
