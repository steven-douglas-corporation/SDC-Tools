import "server-only";

import type { RowDataPacket } from "mysql2";
import { io, type Socket } from "socket.io-client";
import { publishSchedulerSignal } from "@/lib/realtime-hub";
import { schedulerReadPool } from "../db";
import { LEGACY_EVENTS, pollEvents, sanitizeSignalPayload, type LegacyEvent, type PollMarkers } from "./signals";

// Old app → module (docs/scheduler/SPEC.md section 5, rule 5). One socket.io client of the old
// Scheduler per process. Each allow-listed "*:updated" it hears is republished through
// lib/realtime-hub.ts as a `scheduler` envelope, which a Scheduler page hears through
// subscribeSchedulerSignals (components/RealtimeProvider.tsx).
//
// The old app's socket needs no token. While it is unreachable, the listener polls the read
// pool instead (signals.ts pollEvents): the newest task_history id and settings.updated_at,
// every few seconds, and publishes when either moves.
//
// Started from instrumentation.ts, only when SCHEDULER_EXPERIMENTAL=1 and SCHEDULER_LEGACY_URL
// are set. The state lives on globalThis so dev HMR, or a second bundle importing this file,
// never opens a second socket.

const POLL_MS = 3_000;

export type ListenerMode = "off" | "socket" | "polling";

export type ListenerStatus = {
  mode: ListenerMode;
  url: string | null;
  lastEvent: LegacyEvent | null;
  lastEventAt: string | null;
  lastPollError: string | null;
};

type State = ListenerStatus & {
  socket: Socket | null;
  pollTimer: ReturnType<typeof setInterval> | null;
  markers: PollMarkers | null;
  polling: boolean;
};

const g = globalThis as unknown as { __sdcSchedulerLegacyListener?: State };

function publish(state: State, event: LegacyEvent, raw: unknown): void {
  state.lastEvent = event;
  state.lastEventAt = new Date().toISOString();
  publishSchedulerSignal({ event, payload: sanitizeSignalPayload(raw) });
}

async function readMarkers(): Promise<PollMarkers | null> {
  const pool = schedulerReadPool();
  if (!pool) return null;
  const [rows] = await pool.query<RowDataPacket[]>(
    "SELECT (SELECT MAX(id) FROM task_history) AS history_id, (SELECT MAX(updated_at) FROM settings) AS settings_at",
  );
  const r = rows[0] ?? {};
  const at = r.settings_at;
  return {
    historyId: r.history_id == null ? null : Number(r.history_id),
    settingsAt: at == null ? null : at instanceof Date ? at.toISOString() : String(at),
  };
}

async function pollOnce(state: State): Promise<void> {
  if (state.polling) return; // a slow read must not stack up behind the timer
  state.polling = true;
  try {
    const next = await readMarkers();
    if (!next) return;
    for (const event of pollEvents(state.markers, next)) publish(state, event, null);
    state.markers = next;
    state.lastPollError = null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (state.lastPollError !== message) console.error("[scheduler] polling the Scheduler database failed:", message);
    state.lastPollError = message;
  } finally {
    state.polling = false;
  }
}

function startPolling(state: State): void {
  if (state.pollTimer) return;
  state.mode = "polling";
  // A fresh baseline: changes made while the socket was up were already heard.
  state.markers = null;
  void pollOnce(state);
  state.pollTimer = setInterval(() => void pollOnce(state), POLL_MS);
}

function stopPolling(state: State): void {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = null;
}

/** Starts the listener once per process. Later calls are no-ops. */
export function startLegacyListener(): void {
  const url = process.env.SCHEDULER_LEGACY_URL?.trim();
  if (!url || g.__sdcSchedulerLegacyListener) return;

  const state: State = {
    mode: "off",
    url,
    lastEvent: null,
    lastEventAt: null,
    lastPollError: null,
    socket: null,
    pollTimer: null,
    markers: null,
    polling: false,
  };
  g.__sdcSchedulerLegacyListener = state;

  const socket = io(url, { reconnection: true, reconnectionDelayMax: 10_000 });
  state.socket = socket;

  // Polls until the socket is up: a first connection that fails raises connect_error, not
  // disconnect, so starting here covers an old app that is down when this app boots.
  startPolling(state);

  socket.on("connect", () => {
    stopPolling(state);
    state.mode = "socket";
    console.log(`[scheduler] listening to the old Scheduler at ${url}`);
  });
  socket.on("disconnect", (reason) => {
    console.warn(`[scheduler] lost the old Scheduler's socket (${reason}); polling the database instead`);
    startPolling(state);
    // socket.io does not reconnect by itself after the server closed the socket on purpose.
    if (reason === "io server disconnect") socket.connect();
  });
  for (const event of LEGACY_EVENTS) {
    socket.on(event, (payload: unknown) => publish(state, event, payload));
  }
}

/** For the module's own page: how the listener is hearing the old app, if at all. */
export function legacyListenerStatus(): ListenerStatus {
  const s = g.__sdcSchedulerLegacyListener;
  if (!s) return { mode: "off", url: null, lastEvent: null, lastEventAt: null, lastPollError: null };
  return { mode: s.mode, url: s.url, lastEvent: s.lastEvent, lastEventAt: s.lastEventAt, lastPollError: s.lastPollError };
}
