// Drives the real service over HTTP against a stand-in Teams webhook on localhost.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { createApp, type Config } from "../src/app.ts";

const config: Config = {
  checks: [{ name: "nightly-backup", label: "The nightly database backup", maxAgeHours: 26 }],
};

interface Card {
  attachments: { content: { body: { text: string }[] } }[];
}

let teams: Server;
let teamsUrl: string;
let teamsStatus = 202;
let teamsPosts: string[][] = []; // each post as its lines of text
let clock = new Date("2026-12-03T00:00:00Z");
const dirs: string[] = [];
const servers: Server[] = [];

const listen = (s: Server) =>
  new Promise<number>((done) => s.listen(0, "127.0.0.1", () => done((s.address() as AddressInfo).port)));

before(async () => {
  teams = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (teamsStatus < 300) {
      teamsPosts.push((JSON.parse(raw) as Card).attachments[0].content.body.map((b) => b.text));
    }
    res.writeHead(teamsStatus).end();
  });
  teamsUrl = `http://127.0.0.1:${await listen(teams)}/webhook`;
});

beforeEach(() => {
  teamsStatus = 202;
  teamsPosts = [];
  clock = new Date("2026-12-03T00:00:00Z");
});

after(() => {
  for (const s of [teams, ...servers]) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function start(env: Record<string, string> = {}, dataDir?: string, doFetch?: typeof fetch) {
  const dir = dataDir ?? mkdtempSync(join(tmpdir(), "sdc-notify-"));
  if (!dataDir) dirs.push(dir);
  const app = createApp({
    dataDir: dir,
    config,
    env: { NOTIFY_TEAMS_WEBHOOK_URL: teamsUrl, ...env },
    now: () => clock,
    fetch: doFetch,
  });
  const server = createServer((req, res) => void app.handle(req, res));
  servers.push(server);
  const base = `http://127.0.0.1:${await listen(server)}`;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(base + path, { method: "POST", body: JSON.stringify(body) });
    const json = (await res.json()) as Record<string, unknown>;
    await app.flush(); // the service sends after it answers; wait for that before asserting
    return { status: res.status, json };
  };
  const get = async (path: string) => (await fetch(base + path)).json() as Promise<Record<string, any>>;
  return { app, dir, post, get };
}

const backupFailed = { name: "nightly-backup", status: "fail", detail: "sdc_scheduler: mysqldump exit code 2" };

test("a failed backup posts to Teams once, and the next good run posts resolved", async () => {
  const { post, get } = await start();

  const first = await post("/checkin", backupFailed);
  assert.deepEqual(first.json, { ok: true, posted: true, expected: true });
  assert.deepEqual(teamsPosts, [
    ["The nightly database backup failed", "sdc_scheduler: mysqldump exit code 2", "Source: nightly-backup"],
  ]);

  const again = await post("/checkin", backupFailed);
  assert.equal(again.json.posted, false);
  assert.equal(teamsPosts.length, 1, "the repeat is not posted");

  const status = await get("/status");
  assert.equal(status.problems.length, 1);
  assert.equal(status.problems[0].count, 2);
  assert.deepEqual(status.channels, { teams: true, email: false });

  await post("/checkin", { name: "nightly-backup", status: "ok" });
  assert.equal(teamsPosts.length, 2);
  assert.equal(teamsPosts[1][0], "Resolved: The nightly database backup failed");
  assert.equal((await get("/status")).problems.length, 0);
});

test("a successful check-in posts nothing", async () => {
  const { post } = await start();
  const res = await post("/checkin", { name: "nightly-backup", status: "ok" });
  assert.deepEqual(res.json, { ok: true, posted: false, expected: true });
  assert.deepEqual(teamsPosts, []);
});

test("a backup that does not run is reported by the minute pass", async () => {
  const { app, post, get } = await start();
  await post("/checkin", { name: "nightly-backup", status: "ok" });

  clock = new Date("2026-12-04T01:00:00Z"); // 25 hours later
  await app.tick();
  assert.deepEqual(teamsPosts, []);

  clock = new Date("2026-12-04T02:30:00Z"); // 26.5 hours later
  await app.tick();
  assert.equal(teamsPosts.length, 1);
  assert.equal(teamsPosts[0][0], "The nightly database backup has not run");
  assert.equal((await get("/status")).checkins[0].late, true);
});

test("an alert from an app opens and resolves", async () => {
  const { post } = await start();
  const body = {
    source: "sdc-reports",
    key: "hours-load",
    title: "Hours data is out of date",
    detail: "No load today",
  };
  await post("/alert", body);
  await post("/alert", body);
  await post("/resolve", { source: "sdc-reports", key: "hours-load", detail: "The load succeeded at 9:30 AM." });
  assert.deepEqual(
    teamsPosts.map((p) => p[0]),
    ["Hours data is out of date", "Resolved: Hours data is out of date"],
  );
  assert.equal(teamsPosts[1][1], "The load succeeded at 9:30 AM.");
});

test("when Teams is down and email is not set up, the message waits and is sent later", async () => {
  const { app, dir, post, get } = await start();
  teamsStatus = 500;
  await post("/checkin", backupFailed);
  assert.deepEqual(teamsPosts, []);
  assert.equal((await get("/status")).waitingToSend, 1);

  teamsStatus = 202;
  await app.tick();
  assert.equal(teamsPosts.length, 1);
  assert.equal((await get("/status")).waitingToSend, 0);

  const log = readFileSync(join(dir, "notify.log"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(
    log.map((l) => l.event),
    ["not-sent", "sent"],
  );
  assert.equal(log[0].teamsError, "Teams webhook answered HTTP 500");
  assert.equal(log[0].emailError, "email is not set up");
});

test("when Teams is down, the message goes by email through Graph", async () => {
  const calls: { url: string; body: string; auth?: string }[] = [];
  const fakeMicrosoft: typeof fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith("https://")) return fetch(input, init); // the stand-in Teams webhook
    const headers = new Headers(init?.headers);
    calls.push({ url, body: String(init?.body), auth: headers.get("Authorization") ?? undefined });
    if (url.includes("login.microsoftonline.com")) return Response.json({ access_token: "token-123" });
    return new Response(null, { status: 202 });
  };
  const { dir, post, get } = await start(
    {
      NOTIFY_MAIL_TENANT_ID: "tenant-1",
      NOTIFY_MAIL_CLIENT_ID: "client-1",
      NOTIFY_MAIL_CLIENT_SECRET: "not-a-real-secret",
      NOTIFY_MAIL_FROM: "alerts@example.test",
      NOTIFY_MAIL_TO: "one@example.test, two@example.test",
    },
    undefined,
    fakeMicrosoft,
  );
  teamsStatus = 500;
  await post("/checkin", backupFailed);

  assert.equal((await get("/status")).waitingToSend, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://login.microsoftonline.com/tenant-1/oauth2/v2.0/token");
  assert.match(calls[0].body, /grant_type=client_credentials/);
  assert.equal(calls[1].url, "https://graph.microsoft.com/v1.0/users/alerts%40example.test/sendMail");
  assert.equal(calls[1].auth, "Bearer token-123");
  const mail = JSON.parse(calls[1].body).message;
  assert.equal(mail.subject, "[SDC Tools] The nightly database backup failed");
  assert.deepEqual(
    mail.toRecipients.map((r: { emailAddress: { address: string } }) => r.emailAddress.address),
    ["one@example.test", "two@example.test"],
  );
  assert.match(mail.body.content, /Sent by email because the Teams post failed \(Teams webhook answered HTTP 500\)/);

  const log = readFileSync(join(dir, "notify.log"), "utf8");
  assert.match(log, /"via":"email"/);
  assert.doesNotMatch(log, /not-a-real-secret|token-123/, "secrets never reach the log");
});

test("open problems survive a restart", async () => {
  const first = await start();
  await first.post("/checkin", backupFailed);
  const second = await start({}, first.dir);
  const status = await second.get("/status");
  assert.equal(status.problems.length, 1);
  await second.post("/checkin", backupFailed);
  assert.equal(teamsPosts.length, 1, "still only the one post");
});

test("bad requests are refused with a reason", async () => {
  const { post, get } = await start();
  assert.equal((await post("/alert", { source: "x", key: "y" })).json.error, '"title" is required');
  assert.equal((await post("/alert", { source: "has spaces", key: "y", title: "t" })).status, 400);
  assert.equal((await post("/checkin", { name: "nightly-backup", status: "maybe" })).status, 400);
  assert.equal((await post("/nope", {})).status, 404);
  assert.deepEqual(await get("/health"), { ok: true });
  assert.deepEqual(teamsPosts, []);
});
