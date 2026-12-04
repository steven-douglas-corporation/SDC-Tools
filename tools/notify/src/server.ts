// Entry point: reads the settings, listens on localhost and runs the pass every minute.
//
//   node src/server.ts
//
// Settings come from tools/notify/.env (secrets) and config.json (expected jobs).

import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, type Config } from "./app.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config = JSON.parse(readFileSync(join(root, "config.json"), "utf8")) as Config;
const port = Number(process.env.NOTIFY_PORT || 4016);
const dataDir = process.env.NOTIFY_DATA_DIR?.trim() || join(root, "data");

const app = createApp({ dataDir, config, env: process.env });

// Localhost only: callers are processes on this server. See ADR 0009.
createServer((req, res) => void app.handle(req, res)).listen(port, "127.0.0.1", () => {
  const { channels } = app.status();
  console.log(`[notify] listening on 127.0.0.1:${port}`);
  console.log(`[notify] Teams: ${channels.teams ? "on" : "OFF (NOTIFY_TEAMS_WEBHOOK_URL is not set)"}`);
  console.log(`[notify] email fallback: ${channels.email ? "on" : "OFF (NOTIFY_MAIL_* settings are not complete)"}`);
  console.log(`[notify] watching ${config.checks.length} check-in(s): ${config.checks.map((c) => c.name).join(", ")}`);
});

const pass = () => app.tick().catch((err) => console.error("[notify] pass failed:", err));
void pass();
setInterval(pass, 60_000);
