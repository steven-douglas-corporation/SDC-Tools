// The Scheduler module's skeleton (docs/scheduler/SPEC.md, stage 0 work package 0c): the
// experimental gate, the permissions, the change signals and the schema check's pure parts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hasPermission, setOwnPermissions, EDITABLE_ROLES, type AppRole, type Permission } from "../src/lib/permissions";
import { ROUTE_PERMISSIONS, permissionForPath, safeFallbackPath } from "../src/lib/route-permissions";
import { PERMISSION_CATALOG } from "../src/lib/permission-catalog";
import { schedulerExperimentalEnabled, showExperimentalSchedulerLink } from "../src/modules/scheduler/experimental";
import { LEGACY_EVENTS, isLegacyEvent, pollEvents, sanitizeSignalPayload } from "../src/modules/scheduler/service/signals";
import { signalLegacy } from "../src/modules/scheduler/service/legacy-signal";
import {
  REQUIRED_SCHEMA,
  getSchedulerSchemaStatus,
  missingSchema,
  schemaStatusDetail,
  schemaStatusFrom,
} from "../src/modules/scheduler/service/schema-status";
import { pickDisplayName } from "../src/modules/scheduler/service/display-name";

const root = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

const SCHEDULER_KEYS: Permission[] = ["scheduler:view", "scheduler:edit", "scheduler:admin", "scheduler:money"];

// Every editable role holds what it holds today and none of the scheduler keys, as on deploy.
const NONE: Record<AppRole, readonly Permission[]> = {
  ALL: ["job-hour-details:view"],
  MANAGER: ["job-hour-details:view", "dashboard:view"],
  PM: ["job-hour-details:view"],
  SALES: ["job-hour-details:view"],
  ELT: [],
};

// ── The experimental gate ────────────────────────────────────────────────────

test("the flag is on only for exactly SCHEDULER_EXPERIMENTAL=1", () => {
  assert.equal(schedulerExperimentalEnabled({ SCHEDULER_EXPERIMENTAL: "1" }), true);
  for (const v of [undefined, "", "0", "true", "yes", " 1"]) {
    assert.equal(schedulerExperimentalEnabled({ SCHEDULER_EXPERIMENTAL: v }), false, `"${v}"`);
  }
});

test("the Experimental Scheduler tile needs both the flag and scheduler:view", () => {
  setOwnPermissions(NONE);
  const on = { SCHEDULER_EXPERIMENTAL: "1" };
  const off = {};
  // ELT holds every permission, so only the flag keeps the link out of production.
  assert.equal(showExperimentalSchedulerLink("ELT", on), true);
  assert.equal(showExperimentalSchedulerLink("ELT", off), false);
  // A role without the permission never sees it, flag or not.
  assert.equal(showExperimentalSchedulerLink("MANAGER", on), false);
  assert.equal(showExperimentalSchedulerLink(null, on), false);
  // A pilot role ticked on /admin/permissions sees it, with the flag only.
  setOwnPermissions({ ...NONE, PM: ["job-hour-details:view", "scheduler:view"] });
  assert.equal(showExperimentalSchedulerLink("PM", on), true);
  assert.equal(showExperimentalSchedulerLink("PM", off), false);
  setOwnPermissions(NONE);
});

test("the tools page shows the tile through the gate, right after the old Project Scheduler", () => {
  const page = read("src/app/(app)/page.tsx");
  assert.match(page, /const showExperimentalScheduler = showExperimentalSchedulerLink\(session\?\.user\?\.role\);/);
  assert.match(page, /\{showExperimentalScheduler && \(\s*<li>\s*<Link href="\/scheduler"/);
  const oldTile = page.indexOf(">Project Scheduler<");
  const newTile = page.indexOf(">Experimental Scheduler<");
  const adminTile = page.indexOf("{admin && (");
  assert.ok(oldTile > 0 && oldTile < newTile && newTile < adminTile, "sits between Project Scheduler and Admin");
  assert.doesNotMatch(read("src/app/(app)/dashboard/page.tsx"), /\/scheduler"/, "not on the Dashboard");
});

test("the Scheduler pages 404 without the flag, before anything else", () => {
  const layout = read("src/app/(app)/scheduler/layout.tsx");
  const flag = layout.indexOf("if (!schedulerExperimentalEnabled()) notFound();");
  assert.ok(flag > 0, "the layout checks the flag");
  assert.ok(flag < layout.indexOf('await requirePagePermission("scheduler:view")'), "flag first, then permission");
});

test("no sidebar, split-view or pane registration while experimental", () => {
  for (const f of ["src/components/Sidebar.tsx", "src/lib/split-view.ts", "src/components/PaneView.tsx"]) {
    assert.doesNotMatch(read(f), /["']\/scheduler["'/]/, `${f} must not register /scheduler yet`);
  }
});

// ── Permissions ──────────────────────────────────────────────────────────────

test("the four keys have matrix rows, and /scheduler is gated by view", () => {
  const keys = new Set(PERMISSION_CATALOG.flatMap((e) => [...e.keys]));
  for (const k of SCHEDULER_KEYS) assert.ok(keys.has(k), `${k} has a row`);
  assert.equal(permissionForPath("/scheduler"), "scheduler:view");
  assert.equal(permissionForPath("/scheduler/anything"), "scheduler:view");
});

test("/scheduler is late in the route list and never a fallback", () => {
  const idx = ROUTE_PERMISSIONS.findIndex((r) => r.path === "/scheduler");
  assert.ok(idx > ROUTE_PERMISSIONS.findIndex((r) => r.path === "/job-hours"));
  assert.ok(idx > ROUTE_PERMISSIONS.findIndex((r) => r.path === "/tracker"));
  // Even a role given only scheduler:view next to its first page lands on that page.
  setOwnPermissions({ ...NONE, ALL: ["job-hour-details:view", "scheduler:view"] });
  assert.equal(safeFallbackPath("ALL"), "/job-hours");
  setOwnPermissions(NONE);
});

test("off for every editable role, on for ELT", () => {
  setOwnPermissions(NONE);
  for (const k of SCHEDULER_KEYS) {
    for (const r of EDITABLE_ROLES) assert.equal(hasPermission(r, k), false, `${r} ${k}`);
    assert.equal(hasPermission("ELT", k), true);
  }
});

test("the migration seeds each key OFF for each editable role, and nothing for ELT", () => {
  const sql = read("prisma/migrations/20261201120000_add_scheduler_permissions/migration.sql").replace(/--[^\n]*/g, "");
  for (const k of SCHEDULER_KEYS) {
    for (const r of EDITABLE_ROLES) assert.match(sql, new RegExp(`'${r}',\\s+'${k}',\\s+FALSE`), `${r} ${k}`);
    assert.doesNotMatch(sql, new RegExp(`'ELT',\\s+'${k}'`));
  }
  // A no-op on a row that exists, so re-running cannot revoke a tick.
  assert.match(sql, /ON DUPLICATE KEY UPDATE `id` = `id`;/);
});

// ── Change signals ───────────────────────────────────────────────────────────

test("the allow-list is the spec's nine events, and the old app's list is the same", () => {
  assert.deepEqual(
    [...LEGACY_EVENTS].sort(),
    [
      "comments:updated",
      "notes:updated",
      "service:updated",
      "settings:updated",
      "shop_parts:updated",
      "tasks:updated",
      "team:updated",
      "users:updated",
      "vendor_pos:updated",
    ],
  );
  const oldApp = readFileSync(join(root, "..", "..", "SDC_Scheduler", "routes", "integration.js"), "utf8");
  const block = /const NOTIFY_EVENTS = new Set\(\[([\s\S]*?)\]\)/.exec(oldApp);
  assert.ok(block, "routes/integration.js has NOTIFY_EVENTS");
  const theirs = [...block[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(theirs, [...LEGACY_EVENTS].sort());
});

test("only allow-listed names are events", () => {
  assert.equal(isLegacyEvent("tasks:updated"), true);
  for (const v of ["presence:update", "projects_changed", "tasks:updated ", "", null, 3, {}]) {
    assert.equal(isLegacyEvent(v), false, String(v));
  }
});

test("a payload keeps only its small hints", () => {
  assert.deepEqual(sanitizeSignalPayload({ project: "Job A", taskId: 12, extra: "x" }), { project: "Job A", taskId: 12 });
  assert.deepEqual(sanitizeSignalPayload({ key: "theme" }), { key: "theme" });
  assert.equal(sanitizeSignalPayload({ taskId: 1.5, project: 7 }), null);
  assert.equal(sanitizeSignalPayload({ project: "x".repeat(256) }), null);
  for (const v of [null, undefined, "tasks", [1], 4]) assert.equal(sanitizeSignalPayload(v), null);
});

test("polling: nothing on the first read, then one event per marker that moved", () => {
  const a = { historyId: 10, settingsAt: "2026-12-01T10:00:00.000Z" };
  assert.deepEqual(pollEvents(null, a), []);
  assert.deepEqual(pollEvents(a, a), []);
  assert.deepEqual(pollEvents(a, { ...a, historyId: 11 }), ["tasks:updated"]);
  assert.deepEqual(pollEvents(a, { ...a, settingsAt: "2026-12-01T10:00:05.000Z" }), ["settings:updated"]);
  assert.deepEqual(pollEvents({ historyId: null, settingsAt: null }, a), ["tasks:updated", "settings:updated"]);
});

function fakeFetch(respond: () => Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond();
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const ENV = { SCHEDULER_LEGACY_URL: "http://localhost:4003/", SCHEDULER_SHARED_TOKEN: "test-token" };

test("signalLegacy posts the event with the shared token", async () => {
  const f = fakeFetch(async () => new Response("{}", { status: 200 }));
  assert.equal(await signalLegacy("tasks:updated", { project: "Job A", junk: 1 } as never, { fetch: f.fn, env: ENV }), true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0]!.url, "http://localhost:4003/api/integration/notify");
  assert.equal((f.calls[0]!.init.headers as Record<string, string>).Authorization, "Bearer test-token");
  assert.deepEqual(JSON.parse(String(f.calls[0]!.init.body)), { event: "tasks:updated", payload: { project: "Job A" } });
});

test("signalLegacy is a no-op when not configured, and refuses unknown events", async () => {
  const f = fakeFetch(async () => new Response("{}", { status: 200 }));
  assert.equal(await signalLegacy("tasks:updated", null, { fetch: f.fn, env: {} }), false);
  assert.equal(await signalLegacy("tasks:updated", null, { fetch: f.fn, env: { SCHEDULER_LEGACY_URL: ENV.SCHEDULER_LEGACY_URL } }), false);
  assert.equal(await signalLegacy("presence:update" as never, null, { fetch: f.fn, env: ENV }), false);
  assert.equal(f.calls.length, 0);
});

test("signalLegacy never throws: a refusal or a network failure is false", async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const refused = fakeFetch(async () => new Response("no", { status: 401 }));
    assert.equal(await signalLegacy("team:updated", null, { fetch: refused.fn, env: ENV }), false);
    const down = fakeFetch(async () => {
      throw new Error("connect ECONNREFUSED");
    });
    assert.equal(await signalLegacy("team:updated", null, { fetch: down.fn, env: ENV }), false);
  } finally {
    console.error = quiet;
  }
});

test("the stream sends scheduler signals only to sessions with scheduler:view", () => {
  const route = read("src/app/api/realtime/stream/route.ts");
  assert.match(route, /const hearsScheduler = hasPermission\(session\.user\.role, "scheduler:view"\);/);
  assert.match(route, /if \(payload\.type === "scheduler" && !hearsScheduler\) return;/);
});

test("the listener starts only behind the flag and an old-app address", () => {
  const src = read("src/instrumentation.ts");
  assert.match(src, /if \(schedulerExperimentalEnabled\(\) && process\.env\.SCHEDULER_LEGACY_URL\?\.trim\(\)\) \{/);
});

// ── Schema status ────────────────────────────────────────────────────────────

const everything = () =>
  Object.entries(REQUIRED_SCHEMA).flatMap(([table, cols]) => cols.map((column) => ({ table, column })));

test("tasks requires the old app's writable FIELDS plus id, version and client_ref", () => {
  const tasksJs = readFileSync(join(root, "..", "..", "SDC_Scheduler", "routes", "tasks.js"), "utf8");
  const m = /const FIELDS = \[([^\]]*)\]/.exec(tasksJs);
  assert.ok(m, "routes/tasks.js has FIELDS");
  const fields = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.deepEqual([...REQUIRED_SCHEMA.tasks!].sort(), ["id", ...fields, "version", "client_ref"].sort());
});

test("a complete database is ok, compared without case", () => {
  assert.deepEqual(schemaStatusFrom(everything()), { state: "ok" });
  const upper = everything().map(({ table, column }) => ({ table: table.toUpperCase(), column: column.toUpperCase() }));
  assert.deepEqual(missingSchema(upper), []);
});

test("a missing table is named once, a missing column as table.column", () => {
  const present = everything().filter(
    ({ table, column }) => table !== "task_comments" && !(table === "tasks" && column === "client_ref"),
  );
  const status = schemaStatusFrom(present);
  assert.deepEqual(status, { state: "missing", missing: ["tasks.client_ref", "task_comments"] });
  assert.match(schemaStatusDetail(status), /Missing: tasks\.client_ref, task_comments\./);
});

test("getSchedulerSchemaStatus: unconfigured, unreachable, then ok from information_schema", async () => {
  const g = globalThis as unknown as { __sdcSchedulerSchemaStatus?: unknown };
  assert.deepEqual(await getSchedulerSchemaStatus(null), { state: "unconfigured" });

  delete g.__sdcSchedulerSchemaStatus;
  const down = {
    query: async () => {
      throw new Error("connect ECONNREFUSED");
    },
  } as never;
  assert.deepEqual(await getSchedulerSchemaStatus(down), { state: "unreachable", reason: "connect ECONNREFUSED" });

  delete g.__sdcSchedulerSchemaStatus;
  let asked: unknown[] | undefined;
  const up = {
    query: async (_sql: string, params: unknown[]) => {
      asked = params;
      return [everything().map(({ table, column }) => ({ table_name: table, column_name: column }))];
    },
  } as never;
  assert.deepEqual(await getSchedulerSchemaStatus(up), { state: "ok" });
  assert.deepEqual(asked, [Object.keys(REQUIRED_SCHEMA)]);
  delete g.__sdcSchedulerSchemaStatus;
});

// ── Who wrote it ─────────────────────────────────────────────────────────────

test("history names the person as the old app does, falling back to this app's name", () => {
  const email = "someone@example.com";
  assert.equal(pickDisplayName({ legacyName: "Old Name", userName: "New Name", employeeName: "Roster Name", email }), "Old Name");
  assert.equal(pickDisplayName({ legacyName: "  ", userName: "New Name", employeeName: "Roster Name", email }), "New Name");
  assert.equal(pickDisplayName({ legacyName: null, userName: "", employeeName: "Roster Name", email }), "Roster Name");
  assert.equal(pickDisplayName({ legacyName: null, userName: null, employeeName: null, email }), email);
});
