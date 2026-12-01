/**
 * Business-day math for the Scheduler: Monday to Friday, no holidays, dates as `YYYY-MM-DD`
 * strings read as UTC calendar days.
 *
 * Ported line for line from SDC_Scheduler/lib/scheduleEngine.js (formerly server.js) and held
 * equal to it by tests/scheduler-engine-parity.test.ts. Keep the JavaScript Date handling as it
 * is: a malformed date string makes `toISOString` throw, and the old cascade relies on that
 * throw happening at the same point.
 */

export function isWeekend(d: Date): boolean {
  const day = d.getUTCDay();
  return day === 0 || day === 6;
}

/**
 * Moves `n` business days from `dateStr` (backwards when negative). A weekend start counts from
 * where it is: Saturday + 1 is Monday. `n = 0` returns the date unchanged, even on a weekend.
 */
export function addBusinessDaysISO(dateStr: string | null | undefined, n: number): string | null {
  if (!dateStr) return null;
  if (n === 0) return dateStr;
  const d = new Date(dateStr + "T00:00:00Z");
  let remaining = Math.abs(n);
  const dir = n >= 0 ? 1 : -1;
  while (remaining > 0) {
    d.setUTCDate(d.getUTCDate() + dir);
    if (!isWeekend(d)) remaining--;
  }
  return d.toISOString().slice(0, 10);
}

/** Business days from start to end, both included; 0 when either is missing or end < start. */
export function businessDaysSpanInclusive(start: string | null | undefined, end: string | null | undefined): number {
  if (!start || !end) return 0;
  const s = new Date(start + "T00:00:00Z");
  const e = new Date(end + "T00:00:00Z");
  if (e < s) return 0;
  let count = 0;
  const cur = new Date(s);
  while (cur <= e) {
    if (!isWeekend(cur)) count++;
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return count;
}
