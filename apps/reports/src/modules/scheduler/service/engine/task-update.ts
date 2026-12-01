/**
 * Two field rules from the old app's task PUT handler (routes/tasks.js), which the module's
 * update must apply the same way (SPEC section 5.2).
 */

/**
 * The `completed_on` to write when progress changes: today's date when progress reaches 100,
 * null when it drops back below, `undefined` to leave it alone. Non-numbers count as 0. The
 * caller skips this when the edit sets completed_on itself.
 *
 * "Today" is the UTC date, so a line finished after 7 pm Eastern is stamped tomorrow. Kept on
 * purpose while both apps write (SPEC section 13).
 */
export function completedOnFor(oldProgress: unknown, newProgress: unknown, today: Date): string | null | undefined {
  const np = Number(newProgress) || 0;
  const op = Number(oldProgress) || 0;
  if (np >= 100 && op < 100) return today.toISOString().slice(0, 10);
  if (np < 100 && op >= 100) return null;
  return undefined;
}

/**
 * The `dates_locked` the edit adds (auto-pin), from the field names the edit sends:
 *  - an explicit dates_locked wins: `undefined` (write what was sent);
 *  - editing predecessors hands the dates back to the graph: 0;
 *  - a pure start or finish edit pins the line so the cascade stops moving it: 1. A duration
 *    edit also sends end_date but does not pin;
 *  - anything else: `undefined` (unchanged).
 */
export function autoPinFor(bodyKeys: Iterable<string>): 0 | 1 | undefined {
  const keys = new Set(bodyKeys);
  if (keys.has("dates_locked")) return undefined;
  if (keys.has("predecessors")) return 0;
  if ((keys.has("start_date") || keys.has("end_date")) && !keys.has("duration_days")) return 1;
  return undefined;
}
