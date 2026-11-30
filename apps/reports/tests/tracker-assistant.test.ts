import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ASSISTANT_TOOLS,
  runAssistantTool,
  toolStatusLabel,
  type AssistantReads,
} from "../src/modules/tracker/assistant/tools";
import { TrackerError, type Actor } from "../src/modules/tracker/service/database";

// The assistant's tools are the only thing it can do, so these tests pin two properties:
// every call is routed to the right read AS the signed-in person (RBAC rides on the actor), and
// the surface is read-only — there is no tool that changes anything. No database, no network.

const ACTOR: Actor = { personId: 42, admin: false };

/** A fake reads layer that records what it was asked for, returning a sentinel per method. */
function recordingReads() {
  const calls: { method: string; args: unknown[] }[] = [];
  const make =
    (method: string) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      return { from: method };
    };
  const reads: AssistantReads = {
    listProjects: make("listProjects") as AssistantReads["listProjects"],
    getProjectBoard: make("getProjectBoard") as AssistantReads["getProjectBoard"],
    getProjectTimeline: make("getProjectTimeline") as AssistantReads["getProjectTimeline"],
    getPortfolioTimeline: make("getPortfolioTimeline") as AssistantReads["getPortfolioTimeline"],
    getTaskDetail: make("getTaskDetail") as AssistantReads["getTaskDetail"],
    getCapacityOverview: make("getCapacityOverview") as AssistantReads["getCapacityOverview"],
  };
  return { reads, calls };
}

test("each tool routes to its read, with the actor passed through", async () => {
  const { reads, calls } = recordingReads();

  await runAssistantTool(reads, ACTOR, "list_projects", {});
  await runAssistantTool(reads, ACTOR, "get_project_board", { projectKey: "acme-robot" });
  await runAssistantTool(reads, ACTOR, "get_project_timeline", { projectKey: "ACME-ROBOT" });
  await runAssistantTool(reads, ACTOR, "get_portfolio_timeline", {});
  await runAssistantTool(reads, ACTOR, "get_task_detail", { projectKey: "ACME-ROBOT", taskNumber: 12 });
  await runAssistantTool(reads, ACTOR, "get_capacity_overview", {});

  assert.deepEqual(
    calls.map((c) => c.method),
    [
      "listProjects",
      "getProjectBoard",
      "getProjectTimeline",
      "getPortfolioTimeline",
      "getTaskDetail",
      "getCapacityOverview",
    ],
  );
  // The actor is the first argument of every read — this is what enforces the person's own access.
  for (const c of calls) assert.equal(c.args[0], ACTOR);
  // Arguments are forwarded as parsed: key for the board, key + number for the task.
  assert.deepEqual(calls[1].args.slice(1), ["acme-robot"]);
  assert.deepEqual(calls[4].args.slice(1), ["ACME-ROBOT", 12]);
});

test("a missing or empty project key is a readable refusal, not a crash", async () => {
  const { reads, calls } = recordingReads();
  for (const bad of [{}, { projectKey: "" }, { projectKey: "   " }]) {
    await assert.rejects(() => runAssistantTool(reads, ACTOR, "get_project_board", bad), (e) => {
      assert.ok(e instanceof TrackerError && e.code === "invalid");
      return true;
    });
  }
  assert.equal(calls.length, 0, "a bad request never reaches the database");
});

test("a task number that is not a positive integer is refused", async () => {
  const { reads } = recordingReads();
  for (const bad of [{ projectKey: "A", taskNumber: 0 }, { projectKey: "A", taskNumber: 1.5 }, { projectKey: "A" }]) {
    await assert.rejects(
      () => runAssistantTool(reads, ACTOR, "get_task_detail", bad),
      (e) => e instanceof TrackerError && e.code === "invalid",
    );
  }
});

test("an unknown tool is refused rather than silently ignored", async () => {
  const { reads } = recordingReads();
  await assert.rejects(
    () => runAssistantTool(reads, ACTOR, "delete_project", { projectKey: "ACME-ROBOT" }),
    (e) => e instanceof TrackerError && e.code === "invalid",
  );
});

test("the tool surface is read-only", () => {
  const names = ASSISTANT_TOOLS.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "get_capacity_overview",
    "get_portfolio_timeline",
    "get_project_board",
    "get_project_timeline",
    "get_task_detail",
    "list_projects",
  ]);
  // No tool whose name implies a change. If v1 ever grows a write tool, this is the line that
  // should make someone stop and think about permissions first.
  const writeish = /create|update|delete|remove|add|set|move|close|archive|change|edit|assign/;
  for (const name of names) assert.ok(!writeish.test(name), `${name} reads as a write — v1 is read-only`);
});

test("every tool has a human status label", () => {
  for (const t of ASSISTANT_TOOLS) assert.ok(toolStatusLabel(t.name).length > 0);
});
