'use strict';

// The scheduling rules, with no database and no Express: predecessor parsing, business-day
// math, the predecessor cascade, duration links and the priority queue order. Moved here
// verbatim from server.js and routes/tasks.js (2026-12-01) so the Reports Scheduler module can
// run its TypeScript port against the exact same code (apps/reports/docs/scheduler/SPEC.md,
// section 10). Behaviour is unchanged: server.js and routes/tasks.js still run the same queries
// in the same order and ask these functions what to write.
//
// The per-row decisions (cascadeUpdateFor, durationLinkUpdateFor) are what the server loops
// call, row by row, so a throw part-way through a pass (a malformed date string makes
// toISOString throw) leaves the earlier rows of that pass written, exactly as before. The
// whole-pass helpers (cascadePass, durationLinkPass, compactPriorities) exist for tests.

// ---------- Schedule auto-computation (FS/SS/FF/SF + lag) ----------
// All scheduling is done in BUSINESS DAYS (Mon–Fri).
function parsePredecessorRef(s) {
  // Accepts half-week decimals too, e.g. "5FF -5.5w" (27.5 bd → rounds to 28).
  const m = String(s || '').trim().match(/^(\d+)\s*(FS|SS|FF|SF)?\s*([+-]\s*\d+(?:\.\d+)?)?\s*([wd])?$/i);
  if (!m) return null;
  const id = Number(m[1]);
  const type = (m[2] || 'FS').toUpperCase();
  let lagDays = 0;
  if (m[3]) {
    const n = Number(m[3].replace(/\s+/g, ''));
    lagDays = Math.round((m[4] || 'd').toLowerCase() === 'w' ? n * 5 : n);
  }
  return { id, type, lagDays };
}

function isWeekend(d) {
  const day = d.getUTCDay();
  return day === 0 || day === 6;
}

function addBusinessDaysISO(dateStr, n) {
  if (!dateStr) return null;
  if (n === 0) return dateStr;
  const d = new Date(dateStr + 'T00:00:00Z');
  let remaining = Math.abs(n);
  const dir = n >= 0 ? 1 : -1;
  while (remaining > 0) {
    d.setUTCDate(d.getUTCDate() + dir);
    if (!isWeekend(d)) remaining--;
  }
  return d.toISOString().slice(0, 10);
}

function businessDaysSpanInclusive(start, end) {
  if (!start || !end) return 0;
  const s = new Date(start + 'T00:00:00Z');
  const e = new Date(end + 'T00:00:00Z');
  if (e < s) return 0;
  let count = 0;
  const cur = new Date(s);
  while (cur <= e) {
    if (!isWeekend(cur)) count++;
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return count;
}

function computeDatesFromPreds(task, tasksById) {
  if (!task.predecessors) return null;
  const preds = String(task.predecessors).split(',').map(s => parsePredecessorRef(s.trim())).filter(Boolean);
  if (preds.length === 0) return null;

  let start = null, end = null;
  for (const p of preds) {
    const pred = tasksById[p.id];
    if (!pred || !pred.start_date || !pred.end_date) continue;
    let cStart = null, cEnd = null;
    switch (p.type) {
      case 'FS': cStart = addBusinessDaysISO(pred.end_date,   1 + p.lagDays); break;
      case 'SS': cStart = addBusinessDaysISO(pred.start_date, p.lagDays);     break;
      case 'FF': cEnd   = addBusinessDaysISO(pred.end_date,   p.lagDays);     break;
      case 'SF': cEnd   = addBusinessDaysISO(pred.start_date, p.lagDays);     break;
    }
    if (cStart && (!start || cStart > start)) start = cStart;
    if (cEnd   && (!end   || cEnd   > end))   end   = cEnd;
  }

  const dur = task.is_milestone ? 1 : Math.max(1,
    task.duration_days != null
      ? Number(task.duration_days)
      : (businessDaysSpanInclusive(task.start_date, task.end_date) || 1)
  );
  if (start && !end) end   = task.is_milestone ? start : addBusinessDaysISO(start, dur - 1);
  if (end   && !start) start = task.is_milestone ? end   : addBusinessDaysISO(end,   -(dur - 1));
  if (start && end) return { start_date: start, end_date: end };
  return null;
}

// One task's step of a cascade pass. tasksById is the whole table as SELECTed at the start of
// the pass; it is not refreshed as rows are written, so later tasks in the same pass see the
// pass-start dates (the next pass picks up the rest). Returns null (no write),
// { id, start_date, end_date } (UPDATE both) or { id, end_date } (UPDATE end only).
function cascadeUpdateFor(t, tasksById) {
  // Manually pinned dates win over the graph: skip recomputing this task's
  // own dates. Its successors still schedule FROM these frozen dates (they
  // read t via byId), so the downstream chain stays consistent.
  if (t.dates_locked) return null;
  if (t.predecessors) {
    const next = computeDatesFromPreds(t, tasksById);
    if (next && (next.start_date !== t.start_date || next.end_date !== t.end_date)) {
      return { id: t.id, start_date: next.start_date, end_date: next.end_date };
    }
  } else if (
    t.start_date && !t.is_milestone &&
    t.duration_days != null && Number(t.duration_days) > 0
  ) {
    const dur = Number(t.duration_days);
    const wantedEnd = addBusinessDaysISO(t.start_date, dur - 1);
    if (wantedEnd !== t.end_date) {
      return { id: t.id, end_date: wantedEnd };
    }
  }
  return null;
}

// Every write one pass of server.js cascadeSchedule would make, in order, for the rows of one
// `SELECT * FROM tasks`.
function cascadePass(allTasks) {
  const byId = Object.fromEntries(allTasks.map(t => [t.id, t]));
  const updates = [];
  for (const t of allTasks) {
    const u = cascadeUpdateFor(t, byId);
    if (u) updates.push(u);
  }
  return updates;
}

// ---------- Duration links ----------
// One linked task's step of a routes/tasks.js cascadeDurationLinks pass. dep is its row from
// the pass's SELECT; src is the `SELECT duration_days FROM tasks WHERE id = ?` row of the task
// it copies (read fresh per dependent), or null when that task is gone. Returns null (no
// write) or { id, duration_days, end_date, is_milestone }.
function durationLinkUpdateFor(dep, src) {
  if (!src || dep.duration_link_task_id === dep.id) return null;
  const newDur = Number(src.duration_days) || 0;
  if (newDur === dep.duration_days) return null;
  const newMilestone = newDur === 0 ? 1 : 0;
  let newEnd = dep.end_date;
  if (newDur === 0) {
    newEnd = dep.start_date;
  } else if (dep.start_date) {
    newEnd = addBusinessDaysISO(dep.start_date, newDur - 1);
  }
  return { id: dep.id, duration_days: newDur, end_date: newEnd, is_milestone: newMilestone };
}

// Every write one cascadeDurationLinks pass would make, in order, given the whole table in
// SELECT order. The server re-reads the source's duration per dependent, so a write earlier
// in the pass IS visible to a later dependent; this applies each write to a working copy to
// match.
function durationLinkPass(allTasks) {
  const live = new Map(allTasks.map(t => [t.id, { ...t }]));
  const linked = allTasks
    .filter(t => t.duration_link_task_id != null && Number(t.dates_locked ?? 0) === 0)
    .map(t => ({ ...t }));
  const updates = [];
  for (const dep of linked) {
    const srcRow = live.get(dep.duration_link_task_id);
    const u = durationLinkUpdateFor(dep, srcRow ? { duration_days: srcRow.duration_days } : null);
    if (!u) continue;
    Object.assign(live.get(u.id), { duration_days: u.duration_days, end_date: u.end_date, is_milestone: u.is_milestone });
    updates.push(u);
  }
  return updates;
}

// ---------- Priority queue ----------
// What routes/tasks.js compactPrioritiesForAssignee does in SQL, for the rows of ONE
// (assignee, project) pair (the caller filters them; MySQL's `assignee = ?` is
// case-insensitive, so filtering stays the caller's job). Open, non-milestone rows are
// renumbered 1..N in `ORDER BY (priority IS NULL), priority, (id = preferredId) DESC, id`;
// done and milestone rows that hold a priority are cleared. routes/tasks.js still runs its
// own SQL; this is the reference the TypeScript port is tested against.
function compactPriorities(rows, preferredId) {
  const pref = preferredId ?? -1;
  const queue = rows
    .filter(r => Number(r.is_milestone ?? 0) === 0 && Number(r.progress ?? 0) < 100)
    .slice()
    .sort((a, b) => {
      const an = a.priority == null ? 1 : 0;
      const bn = b.priority == null ? 1 : 0;
      if (an !== bn) return an - bn;
      if (an === 0 && a.priority !== b.priority) return a.priority - b.priority;
      const ap = a.id === pref ? 1 : 0;
      const bp = b.id === pref ? 1 : 0;
      if (ap !== bp) return bp - ap;
      return a.id - b.id;
    });
  const assignments = [];
  queue.forEach((r, i) => {
    const target = i + 1;
    if (r.priority !== target) assignments.push({ id: r.id, priority: target });
  });
  const cleared = rows
    .filter(r => r.priority != null && (Number(r.progress ?? 0) >= 100 || Number(r.is_milestone ?? 0) === 1))
    .map(r => r.id);
  return { assignments, cleared };
}

module.exports = {
  parsePredecessorRef,
  isWeekend,
  addBusinessDaysISO,
  businessDaysSpanInclusive,
  computeDatesFromPreds,
  cascadeUpdateFor,
  cascadePass,
  durationLinkUpdateFor,
  durationLinkPass,
  compactPriorities,
};
