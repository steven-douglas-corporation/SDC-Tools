// The rules for when a message goes out. Everything here is pure: it changes the
// state object it is given and returns the messages to send, and never touches
// the disk, the clock or the network. That is what makes the rules testable.
//
// The rules (ADR 0009):
//   - one post when a problem opens;
//   - one reminder per business day while it stays open, five at most;
//   - one post when it clears;
//   - a success posts nothing.

export type Severity = "error" | "warning";
export type MessageKind = "opened" | "reminder" | "resolved";

export interface Problem {
  source: string;
  key: string;
  severity: Severity;
  title: string;
  detail: string;
  openedAt: string;
  lastSeenAt: string;
  /** Eastern calendar day (YYYY-MM-DD) of the last post about this problem. */
  lastPostedDay: string;
  /** How many times it has been reported, posted or not. */
  count: number;
  reminders: number;
}

export interface CheckInRecord {
  lastOkAt: string | null;
  lastStatus: "ok" | "fail" | null;
  lastSeenAt: string | null;
  /** When the service first started expecting this check-in; the baseline until one arrives. */
  expectedFrom: string;
}

export interface Message {
  id: string;
  kind: MessageKind;
  severity: Severity;
  source: string;
  key: string;
  title: string;
  lines: string[];
  createdAt: string;
  attempts: number;
}

export interface State {
  problems: Record<string, Problem>;
  checkins: Record<string, CheckInRecord>;
  outbox: Message[];
  seq: number;
}

export interface CheckConfig {
  /** The name the job reports under. */
  name: string;
  /** What people call it, used in the alert title. */
  label: string;
  /** The longest gap allowed between two OK check-ins before the job counts as late. */
  maxAgeHours: number;
}

export interface AlertInput {
  source: string;
  key: string;
  severity?: Severity;
  title: string;
  detail?: string;
}

export const MAX_REMINDERS = 5;
/** Reminders wait until the working day has started, so nobody is pinged at midnight. */
export const REMINDER_HOUR_EASTERN = 8;

const ZONE = "America/New_York";

export function emptyState(): State {
  return { problems: {}, checkins: {}, outbox: [], seq: 0 };
}

export function easternDay(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: ZONE }); // YYYY-MM-DD
}

export function easternHour(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: ZONE, hour: "numeric", hourCycle: "h23" }).format(d));
}

export function isBusinessDay(d: Date): boolean {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, weekday: "short" }).format(d);
  return day !== "Sat" && day !== "Sun";
}

export function formatEastern(d: Date): string {
  return d.toLocaleString("en-US", { timeZone: ZONE, dateStyle: "medium", timeStyle: "short" });
}

function problemId(source: string, key: string): string {
  return `${source}/${key}`;
}

function message(state: State, kind: MessageKind, p: Problem, lines: string[], now: Date, title = p.title): Message {
  state.seq += 1;
  return {
    id: `${now.getTime()}-${state.seq}`,
    kind,
    severity: p.severity,
    source: p.source,
    key: p.key,
    title,
    lines,
    createdAt: now.toISOString(),
    attempts: 0,
  };
}

/** Reports a problem. Posts when it is new; otherwise only counts it. */
export function raise(state: State, input: AlertInput, now: Date): Message[] {
  const id = problemId(input.source, input.key);
  const existing = state.problems[id];
  if (existing) {
    existing.count += 1;
    existing.lastSeenAt = now.toISOString();
    existing.detail = input.detail ?? existing.detail;
    return [];
  }
  const p: Problem = {
    source: input.source,
    key: input.key,
    severity: input.severity ?? "error",
    title: input.title,
    detail: input.detail ?? "",
    openedAt: now.toISOString(),
    lastSeenAt: now.toISOString(),
    lastPostedDay: easternDay(now),
    count: 1,
    reminders: 0,
  };
  state.problems[id] = p;
  return [message(state, "opened", p, p.detail ? [p.detail] : [], now)];
}

/** Clears a problem. Posts once if it was open; says nothing if it was not. */
export function resolve(state: State, source: string, key: string, now: Date, detail?: string): Message[] {
  const id = problemId(source, key);
  const p = state.problems[id];
  if (!p) return [];
  delete state.problems[id];
  const lines = [detail || "Back to normal.", `It was open since ${formatEastern(new Date(p.openedAt))}.`];
  return [message(state, "resolved", p, lines, now, `Resolved: ${p.title}`)];
}

/** Records a job's check-in. OK clears that job's problems; a failure raises one. */
export function checkin(
  state: State,
  check: { name: string; label?: string },
  status: "ok" | "fail",
  now: Date,
  detail?: string,
): Message[] {
  const rec = (state.checkins[check.name] ??= {
    lastOkAt: null,
    lastStatus: null,
    lastSeenAt: null,
    expectedFrom: now.toISOString(),
  });
  rec.lastStatus = status;
  rec.lastSeenAt = now.toISOString();
  const label = check.label ?? check.name;
  if (status === "ok") {
    rec.lastOkAt = now.toISOString();
    return [
      ...resolve(state, check.name, "failed", now, `${label} ran successfully.`),
      ...resolve(state, check.name, "late", now, `${label} reported in.`),
    ];
  }
  return raise(state, { source: check.name, key: "failed", title: `${label} failed`, detail }, now);
}

/**
 * The once-a-minute pass: raises a problem for every check-in that is late, and
 * sends the daily reminder for problems that are still open.
 */
export function sweep(state: State, checks: CheckConfig[], now: Date): Message[] {
  const out: Message[] = [];

  for (const check of checks) {
    const rec = (state.checkins[check.name] ??= {
      lastOkAt: null,
      lastStatus: null,
      lastSeenAt: null,
      expectedFrom: now.toISOString(),
    });
    const since = new Date(rec.lastOkAt ?? rec.expectedFrom);
    const ageHours = (now.getTime() - since.getTime()) / 3_600_000;
    if (ageHours <= check.maxAgeHours) continue;
    const detail = rec.lastOkAt
      ? `Its last successful run was ${formatEastern(since)}. It is expected at least every ${check.maxAgeHours} hours.`
      : `It has not reported a successful run since monitoring started on ${formatEastern(since)}. It is expected at least every ${check.maxAgeHours} hours.`;
    if (state.problems[problemId(check.name, "late")]) continue; // already open; the reminder below covers it
    out.push(...raise(state, { source: check.name, key: "late", title: `${check.label} has not run`, detail }, now));
  }

  const today = easternDay(now);
  if (isBusinessDay(now) && easternHour(now) >= REMINDER_HOUR_EASTERN) {
    for (const p of Object.values(state.problems)) {
      if (p.lastPostedDay === today || p.reminders >= MAX_REMINDERS) continue;
      p.lastPostedDay = today;
      p.reminders += 1;
      const lines = [
        ...(p.detail ? [p.detail] : []),
        `Open since ${formatEastern(new Date(p.openedAt))}.` + (p.count > 1 ? ` Reported ${p.count} times.` : ""),
        ...(p.reminders === MAX_REMINDERS ? ["This is the last reminder. It stays open until it is resolved."] : []),
      ];
      out.push(message(state, "reminder", p, lines, now, `Still open: ${p.title}`));
    }
  }
  return out;
}

/** Raises a problem when the mail app's secret is within 30 days of expiring; clears it when renewed. */
export function checkSecretExpiry(state: State, expiresOn: string | undefined, now: Date): Message[] {
  if (!expiresOn) return [];
  const expires = new Date(`${expiresOn}T00:00:00Z`);
  if (Number.isNaN(expires.getTime())) return [];
  const days = Math.floor((expires.getTime() - now.getTime()) / 86_400_000);
  if (days > 30) return resolve(state, "sdc-notify", "mail-secret-expiring", now, "The secret was renewed.");
  if (state.problems[problemId("sdc-notify", "mail-secret-expiring")]) return [];
  return raise(
    state,
    {
      source: "sdc-notify",
      key: "mail-secret-expiring",
      severity: "warning",
      title: "The alert mailbox's app secret is about to expire",
      detail:
        days >= 0
          ? `It expires on ${expiresOn} (${days} days). Ask IT for a new one; until then email fallback keeps working.`
          : `It expired on ${expiresOn}. Email fallback is not working. Ask IT for a new one.`,
    },
    now,
  );
}
