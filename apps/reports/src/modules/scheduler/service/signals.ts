// The change signals the old Scheduler and this module exchange while both run
// (docs/scheduler/SPEC.md section 5, rules 4 and 5). Pure: legacy-signal.ts, legacy-listener.ts
// and the tests share it, and the old app keeps the same list in routes/integration.js.

/** The only event names either side passes on. Each means "re-read this kind of data". */
export const LEGACY_EVENTS = [
  "tasks:updated",
  "team:updated",
  "settings:updated",
  "comments:updated",
  "notes:updated",
  "service:updated",
  "shop_parts:updated",
  "vendor_pos:updated",
  "users:updated",
] as const;

export type LegacyEvent = (typeof LEGACY_EVENTS)[number];

export function isLegacyEvent(value: unknown): value is LegacyEvent {
  return typeof value === "string" && (LEGACY_EVENTS as readonly string[]).includes(value);
}

/**
 * What a signal may carry. The old app's events carry a project name, a settings key or a task
 * id ({ project }, { key }, { taskId, project }): a hint for what to re-read, never data to
 * trust. Anything else is dropped, so nothing larger or nested passes through to every browser.
 */
export type SignalPayload = { project?: string; key?: string; taskId?: number };

const MAX_TEXT = 255;

export function sanitizeSignalPayload(raw: unknown): SignalPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: SignalPayload = {};
  if (typeof r.project === "string" && r.project.length <= MAX_TEXT) out.project = r.project;
  if (typeof r.key === "string" && r.key.length <= MAX_TEXT) out.key = r.key;
  if (typeof r.taskId === "number" && Number.isInteger(r.taskId)) out.taskId = r.taskId;
  return Object.keys(out).length > 0 ? out : null;
}

// ── The polling fallback ─────────────────────────────────────────────────────
//
// When the old app's socket is down, the listener reads two markers every few seconds instead:
// the newest task_history id (every task create, update and delete in either app writes one)
// and the newest settings.updated_at. A marker that moved is the matching event.

export type PollMarkers = { historyId: number | null; settingsAt: string | null };

/** Events implied by markers moving from `prev` to `next`. Nothing on the first read. */
export function pollEvents(prev: PollMarkers | null, next: PollMarkers): LegacyEvent[] {
  if (!prev) return [];
  const out: LegacyEvent[] = [];
  if (next.historyId !== prev.historyId) out.push("tasks:updated");
  if (next.settingsAt !== prev.settingsAt) out.push("settings:updated");
  return out;
}
