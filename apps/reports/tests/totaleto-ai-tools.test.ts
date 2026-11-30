import { test } from "node:test";
import assert from "node:assert/strict";
import { decideAccess } from "../src/modules/totaleto-ai/service/access";
import { assertReadOnlyQuery, QueryRejectedError } from "../src/modules/totaleto-ai/service/query-guard";
import {
  buildToolQuery,
  findTool,
  refusalFor,
  ToolInputError,
  ToolRefusedError,
  TOOLS,
  type ToolAccess,
} from "../src/modules/totaleto-ai/service/tools";

const ELT: ToolAccess = { seesRestricted: true, mayRunAdHoc: true };
const OTHER: ToolAccess = { seesRestricted: false, mayRunAdHoc: false };

// Every way the restricted figures are spelled in the statements these tools run. If a
// tool is added that selects one of these for a non-ELT person, the test below fails.
const RESTRICTED = /SalesPrice|Margin|Invoiced|ToBeInvoiced|TermsTotal|OutstandingTerms|CreditNotes|vwPaymentSchedule/i;
// get_unpaid_amounts is about SUPPLIER invoices (what SDC owes), which is the cost side
// and not restricted; its "Invoiced Amount" is the one allowed match.
const SUPPLIER_INVOICING = new Set(["get_unpaid_amounts"]);

const fixedTools = TOOLS.filter((t) => t.requires !== "adhoc");
const sampleArgs = { project_id: 1234 };

// ── Who gets what ────────────────────────────────────────────────────────────────────

test("ELT sees the restricted figures, may run free-form queries, and uses the full login", () => {
  assert.deepEqual(decideAccess("ELT", false), { seesRestricted: true, mayRunAdHoc: true, login: "full" });
  assert.deepEqual(decideAccess("ELT", true), { seesRestricted: true, mayRunAdHoc: true, login: "full" });
});

test("every other role is restricted, and has no free-form query until the restricted login exists", () => {
  for (const role of ["ALL", "MANAGER", "PM", "SALES", "", "elt", "Admin"]) {
    assert.deepEqual(decideAccess(role, false), { seesRestricted: false, mayRunAdHoc: false, login: "full" }, role);
    assert.deepEqual(decideAccess(role, true), { seesRestricted: false, mayRunAdHoc: true, login: "restricted" }, role);
  }
});

// ── What each person is sent ─────────────────────────────────────────────────────────

test("no fixed tool selects sales price, margin or customer invoicing for a non-ELT person", () => {
  for (const tool of fixedTools) {
    if (refusalFor(tool, OTHER)) continue; // refused outright; checked below
    if (SUPPLIER_INVOICING.has(tool.name)) continue;
    const { sql } = buildToolQuery(tool.name, sampleArgs, OTHER);
    assert.doesNotMatch(sql, RESTRICTED, `${tool.name} would send a restricted figure`);
  }
});

test("the ELT statements do include those figures", () => {
  assert.match(buildToolQuery("get_project_costing", sampleArgs, ELT).sql, /C\.SalesPrice[\s\S]*C\.BudgetMargin[\s\S]*C\.ActualMargin/);
  assert.match(buildToolQuery("get_project_specs", sampleArgs, ELT).sql, /S\.SalesPrice[\s\S]*S\.SAmountInvoicedtoDate/);
  assert.match(buildToolQuery("get_spec_costing", sampleArgs, ELT).sql, /C\.Margin/);
  assert.match(buildToolQuery("get_payment_schedule", sampleArgs, ELT).sql, /vwPaymentSchedule/);
});

test("a non-ELT person still gets hours and costs", () => {
  const { sql } = buildToolQuery("get_project_costing", sampleArgs, OTHER);
  assert.match(sql, /ActEngHours/);
  assert.match(sql, /ActTotalMaterials/);
  assert.match(sql, /ActTotalCost/);
});

test("costing is not ordered by margin for a person who may not see margin", () => {
  // Worst-margin-first ordering would leak the ranking even with the column left out.
  assert.doesNotMatch(buildToolQuery("get_project_costing", {}, OTHER).sql, /ORDER BY[^\n]*Margin/i);
  assert.match(buildToolQuery("get_project_costing", {}, ELT).sql, /ORDER BY C\.ActualMargin/);
});

test("the payment schedule is refused for a non-ELT person", () => {
  assert.throws(() => buildToolQuery("get_payment_schedule", sampleArgs, OTHER), ToolRefusedError);
});

test("the free-form query is refused without the right, and is never built as a fixed tool", () => {
  const tool = findTool("query_sdc");
  assert.ok(tool);
  assert.match(refusalFor(tool, OTHER) ?? "", /limited to the ELT role/);
  assert.equal(refusalFor(tool, { seesRestricted: false, mayRunAdHoc: true }), null);
  assert.throws(() => buildToolQuery("query_sdc", { sql: "SELECT 1" }, ELT), ToolInputError);
});

// ── Arguments ────────────────────────────────────────────────────────────────────────

test("arguments are bound as parameters, never written into the statement", () => {
  const built = buildToolQuery("get_project_specs", { project_id: 4321 }, ELT);
  assert.doesNotMatch(built.sql, /4321/);
  assert.deepEqual(built.inputs, [{ name: "projectId", type: "int", value: 4321 }]);

  const listed = buildToolQuery("list_active_projects", { status: "Quoted", limit: 5 }, ELT);
  assert.doesNotMatch(listed.sql, /Quoted/);
  assert.deepEqual(listed.inputs, [
    { name: "top", type: "int", value: 5 },
    { name: "status", type: "nvarchar", value: "Quoted" },
  ]);
});

test("every parameter a statement names is supplied, and nothing extra", () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ["list_active_projects", {}],
    ["get_project_costing", {}],
    ["get_project_costing", { project_id: 1 }],
    ["get_project_specs", { project_id: 1, active_only: false }],
    ["get_spec_costing", { project_id: 1 }],
    ["get_payment_schedule", {}],
    ["get_payment_schedule", { project_id: 1 }],
    ["get_open_purchase_orders", {}],
    ["get_open_purchase_orders", { project_id: 1, overdue_only: true }],
    ["get_receiver_log", {}],
    ["get_receiver_log", { project_id: 1, days: 30 }],
    ["get_unpaid_amounts", {}],
    ["get_unpaid_amounts", { project_id: 1 }],
  ];
  for (const [name, args] of cases) {
    const built = buildToolQuery(name, args, ELT);
    const named = new Set([...built.sql.matchAll(/@([A-Za-z]+)/g)].map((m) => m[1]));
    assert.deepEqual([...named].sort(), built.inputs.map((i) => i.name).sort(), `${name} ${JSON.stringify(args)}`);
  }
});

test("row limits are clamped", () => {
  const top = (name: string, args: Record<string, unknown>) => buildToolQuery(name, args, ELT).inputs.find((i) => i.name === "top")?.value;
  assert.equal(top("list_active_projects", { limit: 100000 }), 500);
  assert.equal(top("list_active_projects", { limit: 0 }), 1);
  assert.equal(top("get_project_costing", { project_id: 7, limit: 50 }), 1);
  assert.equal(top("get_open_purchase_orders", {}), 200);
});

test("bad arguments are refused with a reason", () => {
  assert.throws(() => buildToolQuery("get_project_specs", {}, ELT), /project_id is required/);
  assert.throws(() => buildToolQuery("get_project_specs", { project_id: "1 OR 1=1" }, ELT), /whole number/);
  assert.throws(() => buildToolQuery("get_project_specs", { project_id: 1.5 }, ELT), /whole number/);
  assert.throws(() => buildToolQuery("get_project_specs", { project_id: -1 }, ELT), /whole number/);
  assert.throws(() => buildToolQuery("list_active_projects", { status: "Sold' OR '1'='1" }, ELT), /status must be one of/);
  assert.throws(() => buildToolQuery("get_open_purchase_orders", { overdue_only: "yes" }, ELT), /true or false/);
  assert.throws(() => buildToolQuery("no_such_tool", {}, ELT), /Unknown tool/);
});

test("every tool has a name, a description and an object schema", () => {
  assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length);
  for (const tool of TOOLS) {
    assert.match(tool.name, /^[a-z_]+$/);
    assert.ok(tool.description.length > 20, tool.name);
    assert.equal(tool.inputSchema.type, "object");
  }
});

// ── The free-form query's checks ─────────────────────────────────────────────────────

const rejected = (sql: unknown, pattern: RegExp) =>
  assert.throws(() => assertReadOnlyQuery(sql), (e: unknown) => e instanceof QueryRejectedError && pattern.test(e.message));

test("a plain SELECT or WITH passes, minus a trailing semicolon", () => {
  assert.equal(assertReadOnlyQuery("  SELECT TOP 5 ProjectID FROM vwProjects;  "), "SELECT TOP 5 ProjectID FROM vwProjects");
  assert.match(assertReadOnlyQuery("WITH x AS (SELECT 1 AS a) SELECT a FROM x"), /^WITH/);
});

test("anything that is not one read-only statement is refused", () => {
  rejected("", /Empty/);
  rejected(42, /must be text/);
  rejected("UPDATE tblSpec SET SalesPrice = 0", /Only SELECT/);
  rejected("SELECT 1; DROP TABLE tblSpec", /one statement/);
  rejected("SELECT * INTO #t FROM tblSpec", /read-only/);
  rejected("WITH x AS (SELECT 1 AS a) DELETE FROM tblSpec", /read-only/);
  rejected("SELECT 1 FROM OPENROWSET('SQLNCLI', 'x', 'y')", /read-only/);
  rejected("SELECT * FROM t WHERE 1=1 EXEC xp_cmdshell 'dir'", /read-only/);
  rejected("SELECT 1 /* unfinished", /Unfinished comment/);
  rejected("SELECT " + "x".repeat(30000), /too long/);
});

test("a second statement cannot hide behind a comment or inside a string", () => {
  rejected("SELECT 1 /* ; */ ; DELETE FROM tblSpec", /one statement/);
  rejected("SELECT 1 -- harmless\n; DELETE FROM tblSpec", /one statement/);
  // A semicolon or keyword INSIDE a string is data, and is allowed.
  assert.ok(assertReadOnlyQuery("SELECT ProjectID FROM vwProjects WHERE PDescription = 'update; delete'"));
  assert.ok(assertReadOnlyQuery("SELECT ProjectID FROM vwProjects WHERE PDescription = N'it''s; fine'"));
});

test("password-like columns are refused, but ordinary words containing a keyword are not", () => {
  rejected("SELECT UserPassword, password FROM tblUsers", /sensitive column/);
  rejected("SELECT api_key FROM tblSettings", /sensitive column/);
  assert.ok(assertReadOnlyQuery("SELECT LastUpdated, CreatedDate, IsDeleted FROM vwProjects"));
});
