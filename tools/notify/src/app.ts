// The service itself, without the listening socket: request handling, the saved
// state, and the once-a-minute pass. server.ts wires it to a port and a timer;
// the tests drive it directly.

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { deliver, type Channels, type MailSettings } from "./delivery.ts";
import {
  checkin,
  checkSecretExpiry,
  emptyState,
  raise,
  resolve,
  sweep,
  type CheckConfig,
  type Message,
  type State,
} from "./rules.ts";

export interface Config {
  checks: CheckConfig[];
  /** Sources that post to a different Teams channel: source name -> name of the env var holding its webhook. */
  teamsWebhookEnvBySource?: Record<string, string>;
}

export interface AppOptions {
  dataDir: string;
  config: Config;
  env: Record<string, string | undefined>;
  now?: () => Date;
  fetch?: typeof fetch;
}

const MAX_BODY_BYTES = 64 * 1024;
const GIVE_UP_AFTER_MS = 24 * 3_600_000;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

class BadRequest extends Error {}

function text(v: unknown, field: string, max: number, required = true): string | undefined {
  if (v === undefined || v === null || v === "") {
    if (required) throw new BadRequest(`"${field}" is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new BadRequest(`"${field}" must be text`);
  return v.length > max ? `${v.slice(0, max - 1)}…` : v;
}

function name(v: unknown, field: string): string {
  if (typeof v !== "string" || !NAME.test(v)) {
    throw new BadRequest(`"${field}" must be 1-80 letters, digits, dots, dashes or underscores`);
  }
  return v;
}

export function mailSettings(env: Record<string, string | undefined>): MailSettings | undefined {
  const tenantId = env.NOTIFY_MAIL_TENANT_ID?.trim();
  const clientId = env.NOTIFY_MAIL_CLIENT_ID?.trim();
  const clientSecret = env.NOTIFY_MAIL_CLIENT_SECRET?.trim();
  const from = env.NOTIFY_MAIL_FROM?.trim();
  const to = (env.NOTIFY_MAIL_TO ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!tenantId || !clientId || !clientSecret || !from || to.length === 0) return undefined;
  return { tenantId, clientId, clientSecret, from, to };
}

export function createApp(opts: AppOptions) {
  const now = opts.now ?? (() => new Date());
  const { config, env } = opts;
  const stateFile = join(opts.dataDir, "state.json");
  const logFile = join(opts.dataDir, "notify.log");
  mkdirSync(opts.dataDir, { recursive: true });

  const state: State = existsSync(stateFile)
    ? { ...emptyState(), ...(JSON.parse(readFileSync(stateFile, "utf8")) as Partial<State>) }
    : emptyState();

  const channels: Channels = {
    teamsWebhookFor(source) {
      const override = config.teamsWebhookEnvBySource?.[source];
      return (override && env[override]?.trim()) || env.NOTIFY_TEAMS_WEBHOOK_URL?.trim() || undefined;
    },
    mail: mailSettings(env),
    fetch: opts.fetch,
  };

  function save(): void {
    const tmp = `${stateFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSync(tmp, stateFile);
  }

  function log(event: string, data: Record<string, unknown>): void {
    appendFileSync(logFile, `${JSON.stringify({ at: now().toISOString(), event, ...data })}\n`);
  }

  function queue(messages: Message[]): number {
    state.outbox.push(...messages);
    save();
    return messages.length;
  }

  let inFlight: Promise<void> | null = null;
  let queuedMeanwhile = false;
  /**
   * Sends everything waiting. A message that cannot be sent stays for the next
   * pass, for up to 24 hours. Calls made while a send is under way share it, and
   * anything queued in the meantime is sent before it finishes.
   */
  function flush(): Promise<void> {
    if (inFlight) {
      queuedMeanwhile = true;
      return inFlight;
    }
    inFlight = (async () => {
      try {
        do {
          queuedMeanwhile = false;
          await sendWaiting();
        } while (queuedMeanwhile);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  async function sendWaiting(): Promise<void> {
    for (const m of [...state.outbox]) {
      const result = await deliver(m, channels);
      const remove = () => {
        state.outbox = state.outbox.filter((x) => x.id !== m.id);
      };
      const about = { id: m.id, kind: m.kind, source: m.source, key: m.key, title: m.title };
      if (result.delivered) {
        remove();
        log("sent", { ...about, via: result.via, teamsError: result.teamsError });
      } else {
        m.attempts += 1;
        if (m.attempts === 1) log("not-sent", { ...about, ...result, note: "will retry every minute" });
        if (now().getTime() - new Date(m.createdAt).getTime() > GIVE_UP_AFTER_MS) {
          remove();
          log("gave-up", { ...about, ...result, attempts: m.attempts });
        }
      }
      save();
    }
  }

  /** The once-a-minute pass. */
  async function tick(): Promise<void> {
    const t = now();
    queue([...sweep(state, config.checks, t), ...checkSecretExpiry(state, env.NOTIFY_MAIL_SECRET_EXPIRES?.trim(), t)]);
    await flush();
  }

  function status() {
    const t = now().getTime();
    return {
      ok: true,
      channels: { teams: Boolean(channels.teamsWebhookFor("")), email: Boolean(channels.mail) },
      waitingToSend: state.outbox.length,
      problems: Object.values(state.problems),
      checkins: config.checks.map((c) => {
        const rec = state.checkins[c.name];
        const since = rec ? new Date(rec.lastOkAt ?? rec.expectedFrom).getTime() : t;
        return {
          name: c.name,
          label: c.label,
          maxAgeHours: c.maxAgeHours,
          lastOkAt: rec?.lastOkAt ?? null,
          lastStatus: rec?.lastStatus ?? null,
          late: (t - since) / 3_600_000 > c.maxAgeHours,
        };
      }),
    };
  }

  function route(method: string, path: string, body: Record<string, unknown>): unknown {
    const t = now();
    if (method === "GET" && path === "/health") return { ok: true };
    if (method === "GET" && path === "/status") return status();
    if (method !== "POST") return undefined;

    if (path === "/alert") {
      const severity = body.severity ?? "error";
      if (severity !== "error" && severity !== "warning") throw new BadRequest('"severity" must be error or warning');
      const queued = queue(
        raise(
          state,
          {
            source: name(body.source, "source"),
            key: name(body.key, "key"),
            severity,
            title: text(body.title, "title", 200)!,
            detail: text(body.detail, "detail", 2000, false),
          },
          t,
        ),
      );
      save();
      return { ok: true, posted: queued > 0 };
    }
    if (path === "/resolve") {
      const queued = queue(
        resolve(state, name(body.source, "source"), name(body.key, "key"), t, text(body.detail, "detail", 2000, false)),
      );
      return { ok: true, posted: queued > 0 };
    }
    if (path === "/checkin") {
      const checkName = name(body.name, "name");
      if (body.status !== "ok" && body.status !== "fail") throw new BadRequest('"status" must be ok or fail');
      const known = config.checks.find((c) => c.name === checkName);
      const queued = queue(
        checkin(
          state,
          { name: checkName, label: known?.label },
          body.status,
          t,
          text(body.detail, "detail", 2000, false),
        ),
      );
      save();
      return { ok: true, posted: queued > 0, expected: Boolean(known) };
    }
    return undefined;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (code: number, payload: unknown) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    try {
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > MAX_BODY_BYTES) throw new BadRequest("request is too large");
      }
      let body: Record<string, unknown> = {};
      if (raw.trim()) {
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          throw new BadRequest("request body is not valid JSON");
        }
        if (typeof body !== "object" || body === null || Array.isArray(body)) {
          throw new BadRequest("request body must be a JSON object");
        }
      }
      const path = (req.url ?? "/").split("?")[0];
      const result = route(req.method ?? "GET", path, body);
      if (result === undefined) return send(404, { ok: false, error: "not found" });
      send(200, result);
      if (req.method === "POST") void flush();
    } catch (err) {
      if (err instanceof BadRequest) return send(400, { ok: false, error: err.message });
      log("error", { message: err instanceof Error ? err.message : String(err) });
      send(500, { ok: false, error: "internal error" });
    }
  }

  return { handle, tick, flush, status, state };
}
