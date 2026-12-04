import { test } from "node:test";
import assert from "node:assert/strict";
import { createHandlers, STATUS_TOOL } from "../lib/mcp-handlers.js";
import { createServiceClient, normalizeBaseUrl } from "../lib/service-client.js";

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("the Reports address must be a web address", () => {
  assert.equal(normalizeBaseUrl(" http://reports.example:4006/ "), "http://reports.example:4006");
  assert.throws(() => normalizeBaseUrl(""), /not set/);
  assert.throws(() => normalizeBaseUrl("reports"), /not a web address/);
  assert.throws(() => normalizeBaseUrl("file:///c:/x"), /http/);
});

test("the tool list is read without signing in", async () => {
  let tokenAsked = false;
  const client = createServiceClient({
    baseUrl: "http://reports.example:4006",
    getToken: async () => {
      tokenAsked = true;
      return "t";
    },
    fetchImpl: async (url, init) => {
      assert.equal(url, "http://reports.example:4006/api/ai/totaleto/tools");
      assert.equal(init?.headers?.authorization, undefined);
      return json(200, { tools: [{ name: "list_active_projects", description: "d", inputSchema: { type: "object", properties: {} } }] });
    },
  });
  const tools = await client.listTools();
  assert.equal(tools.length, 1);
  assert.equal(tokenAsked, false);
});

test("a tool call carries the person's sign-in and the arguments", async () => {
  const seen = [];
  const client = createServiceClient({
    baseUrl: "http://reports.example:4006",
    getToken: async () => "token-1",
    fetchImpl: async (url, init) => {
      seen.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) });
      return json(200, { ok: true, rows: [{ a: 1 }], rowCount: 1, truncated: false });
    },
  });
  const result = await client.callTool("get_project_specs", { project_id: 5 });
  assert.deepEqual(result.rows, [{ a: 1 }]);
  assert.deepEqual(seen, [
    {
      url: "http://reports.example:4006/api/ai/totaleto/call",
      auth: "Bearer token-1",
      body: { tool: "get_project_specs", arguments: { project_id: 5 } },
    },
  ]);
});

test("an expired sign-in is renewed once and the call repeated", async () => {
  const tokenRequests = [];
  let calls = 0;
  const client = createServiceClient({
    baseUrl: "http://reports.example:4006",
    getToken: async ({ forceRefresh }) => {
      tokenRequests.push(forceRefresh);
      return forceRefresh ? "fresh" : "stale";
    },
    fetchImpl: async (_url, init) => {
      calls += 1;
      return init.headers.authorization === "Bearer fresh"
        ? json(200, { ok: true, rows: [], rowCount: 0, truncated: false })
        : json(401, { ok: false, error: "The sign-in has expired. Sign in again." });
    },
  });
  const result = await client.callTool("list_active_projects", {});
  assert.equal(result.ok, true);
  assert.equal(calls, 2);
  assert.deepEqual(tokenRequests, [false, true]);
});

test("a second refusal is reported, not retried forever", async () => {
  let calls = 0;
  const client = createServiceClient({
    baseUrl: "http://reports.example:4006",
    getToken: async () => "t",
    fetchImpl: async () => {
      calls += 1;
      return json(401, { ok: false, error: "Missing sign-in token." });
    },
  });
  const result = await client.callTool("list_active_projects", {});
  assert.deepEqual(result, { ok: false, error: "Missing sign-in token." });
  assert.equal(calls, 2);
});

test("an answer that is not the service's JSON is reported as such", async () => {
  const client = createServiceClient({
    baseUrl: "http://reports.example:4006",
    getToken: async () => "t",
    fetchImpl: async () => new Response("<html>login</html>", { status: 200 }),
  });
  const result = await client.callTool("list_active_projects", {});
  assert.equal(result.ok, false);
  assert.match(result.error, /unexpected answer/);
});

test("Claude is shown the service's tools plus the access tool, all marked read-only", async () => {
  const handlers = createHandlers({
    client: { listTools: async () => [{ name: "get_receiver_log", description: "d", inputSchema: { type: "object", properties: {} } }] },
  });
  const { tools } = await handlers.listTools();
  assert.deepEqual(tools.map((t) => t.name), ["get_receiver_log", STATUS_TOOL.name]);
  assert.ok(tools.every((t) => t.annotations.readOnlyHint === true));
});

test("when the service cannot be reached, the access tool is still offered and explains why", async () => {
  const handlers = createHandlers({
    client: {
      listTools: async () => {
        throw new Error("connect ECONNREFUSED");
      },
      whoAmI: async () => ({ ok: true, email: "a@sdcautomation.com", role: "PM", seesSalesPriceAndMargin: false, mayRunFreeFormQuery: false }),
    },
  });
  const { tools } = await handlers.listTools();
  assert.deepEqual(tools.map((t) => t.name), [STATUS_TOOL.name]);
  const answer = await handlers.callTool(STATUS_TOOL.name, {});
  assert.match(answer.content[0].text, /role: PM/);
  assert.match(answer.content[0].text, /not included for this role/);
  assert.match(answer.content[0].text, /ECONNREFUSED/);
});

test("a refusal from the service reaches Claude as an error with the service's wording", async () => {
  const handlers = createHandlers({
    client: { callTool: async () => ({ ok: false, error: "get_payment_schedule returns sales price and customer invoicing, which are limited to the ELT role." }) },
  });
  const answer = await handlers.callTool("get_payment_schedule", {});
  assert.equal(answer.isError, true);
  assert.match(answer.content[0].text, /limited to the ELT role/);
});

test("rows come back as compact JSON, and a cut-off result says so", async () => {
  const full = createHandlers({ client: { callTool: async () => ({ ok: true, rows: [{ a: 1 }], rowCount: 1, truncated: false }) } });
  assert.equal((await full.callTool("x", {})).content[0].text, '[{"a":1}]');

  const cut = createHandlers({ client: { callTool: async () => ({ ok: true, rows: [{ a: 1 }], rowCount: 5000, truncated: true }) } });
  assert.deepEqual(JSON.parse((await cut.callTool("x", {})).content[0].text), { truncatedTo: 1, rowCount: 5000, rows: [{ a: 1 }] });
});

test("a failure inside the extension is an error message, not a crash", async () => {
  const handlers = createHandlers({
    client: {
      callTool: async () => {
        throw new Error("Microsoft sign-in is not set up for this extension");
      },
    },
  });
  const answer = await handlers.callTool("list_active_projects", {});
  assert.equal(answer.isError, true);
  assert.match(answer.content[0].text, /sign-in is not set up/);
});
