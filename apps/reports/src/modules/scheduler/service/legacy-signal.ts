import "server-only";

import { isLegacyEvent, sanitizeSignalPayload, type LegacyEvent, type SignalPayload } from "./signals";

// Module → old app (docs/scheduler/SPEC.md section 5, rule 4). After a write, tell the old
// Scheduler so its open tabs refresh as if a colleague had saved: POST
// ${SCHEDULER_LEGACY_URL}/api/integration/notify with the shared token, and the old app runs
// io.emit(event, payload).
//
// Never fails the write: no URL or token set is a no-op, and any failure is logged and
// swallowed. The timeout is short because the caller has already committed.

const TIMEOUT_MS = 2_000;

type Deps = { fetch: typeof fetch; env: Record<string, string | undefined> };

/** True when the old app accepted the signal; false when skipped or failed. Never throws. */
export async function signalLegacy(
  event: LegacyEvent,
  payload?: SignalPayload | null,
  deps: Deps = { fetch: globalThis.fetch, env: process.env },
): Promise<boolean> {
  const base = deps.env.SCHEDULER_LEGACY_URL?.trim().replace(/\/+$/, "");
  const token = deps.env.SCHEDULER_SHARED_TOKEN?.trim();
  if (!base || !token) return false;
  if (!isLegacyEvent(event)) {
    console.error(`[scheduler] not signalling the old app: "${String(event)}" is not an allowed event`);
    return false;
  }
  try {
    const res = await deps.fetch(`${base}/api/integration/notify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ event, payload: sanitizeSignalPayload(payload) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`[scheduler] old app refused ${event}: HTTP ${res.status}`);
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[scheduler] could not signal ${event} to the old app:`, err instanceof Error ? err.message : err);
    return false;
  }
}
