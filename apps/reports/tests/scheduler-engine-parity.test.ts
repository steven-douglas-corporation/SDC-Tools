// Scheduler engine parity: the TypeScript port against the old app's own code.
//
// The old app's rules live in SDC_Scheduler/lib/scheduleEngine.js; its server.js and
// routes/tasks.js call them row by row. This file loads that module and drives it the way those
// loops do, then runs the port on the same generated task tables. Any difference fails, naming
// the seed so the case can be replayed (SPEC section 10).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { addBusinessDaysISO, businessDaysSpanInclusive } from "../src/modules/scheduler/service/engine/business-days";
import { parsePredecessorRef, type PredecessorRef } from "../src/modules/scheduler/service/engine/predecessors";
import {
  cascade,
  cascadePass,
  computeDatesFromPreds,
  MAX_CASCADE_PASSES,
  type CascadeRow,
  type CascadeUpdate,
} from "../src/modules/scheduler/service/engine/cascade";
import {
  durationLinkPass,
  durationLinks,
  MAX_DURATION_LINK_PASSES,
  type DurationLinkUpdate,
} from "../src/modules/scheduler/service/engine/duration-links";
import { compactPriorities, type PriorityCompaction, type PriorityRow } from "../src/modules/scheduler/service/engine/priorities";
import type { SchedulerTaskRow } from "../src/modules/scheduler/service/engine/types";

interface OldEngine {
  parsePredecessorRef(s: string): PredecessorRef | null;
  addBusinessDaysISO(dateStr: string | null, n: number): string | null;
  businessDaysSpanInclusive(start: string | null, end: string | null): number;
  computeDatesFromPreds(task: CascadeRow, byId: Record<number, CascadeRow>): { start_date: string; end_date: string } | null;
  cascadeUpdateFor(task: CascadeRow, byId: Record<number, CascadeRow>): CascadeUpdate | null;
  durationLinkUpdateFor(dep: SchedulerTaskRow, src: { duration_days: number | null } | null): DurationLinkUpdate | null;
  cascadePass(rows: SchedulerTaskRow[]): CascadeUpdate[];
  durationLinkPass(rows: SchedulerTaskRow[]): DurationLinkUpdate[];
  compactPriorities(rows: PriorityRow[], preferredId?: number | null): PriorityCompaction;
}

const old = createRequire(import.meta.url)(
  join(import.meta.dirname, "..", "..", "..", "SDC_Scheduler", "lib", "scheduleEngine.js"),
) as OldEngine;

const SEEDS = 1000;

// ---------- seeded generator (no Math.random) ----------

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rng(seed: number) {
  const rnd = mulberry32(seed);
  return {
    rnd,
    int: (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1)),
    chance: (p: number) => rnd() < p,
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)],
  };
}

const DAY = 86_400_000;
const BASE = Date.UTC(2026, 0, 1);
const iso = (d: number) => new Date(BASE + d * DAY).toISOString().slice(0, 10);

const TYPES = ["", "", "FS", "SS", "FF", "SF", "fs", "ss", "ff", "sf", " FS"];
const LAGS = ["", "", "", "+1", "-1", "+2d", "-3d", "+1w", "-1w", "+0.5w", "-0.5w", "+1.5w", "-5.5w", " + 2 d", "- 1w", "+0", "-0", "+0.4", "-0.6d", "+10", "+2W", "+3D"];
const JUNK = ["abc", "#3", "", " ", "FS", "3XX", "5w", "2 + 1", "007SS"];
const BAD_DATES = ["garbage", "2026-02-30", "2026-13-01", ""];

/**
 * A task table in id order, with gaps in the ids. Chains (refs to the previous few rows), refs
 * to any row (self and forward refs make cycles), refs to missing ids, junk refs, every type in
 * both cases, lags in days and weeks with half weeks and both signs, locks, milestones, missing
 * and weekend dates, end before start, nulls where the columns allow them, duration links
 * (chains, self, missing), and now and then a malformed date that makes the old code throw.
 */
function genTasks(seed: number): SchedulerTaskRow[] {
  const { int, chance, pick, rnd } = rng(seed);
  const n = int(1, 25);
  const ids: number[] = [];
  let next = 1;
  for (let i = 0; i < n; i++) {
    next += chance(0.15) ? int(2, 4) : 1;
    ids.push(next);
  }
  return ids.map((id, idx) => {
    const s = chance(0.85) ? int(0, 400) : null;
    let start_date: string | null = s == null ? null : iso(s);
    let end_date: string | null =
      s == null ? (chance(0.2) ? iso(int(0, 400)) : null) : chance(0.85) ? iso(s + int(-3, 20)) : null;
    if (chance(0.01)) start_date = pick(BAD_DATES);
    if (chance(0.01)) end_date = pick(BAD_DATES);
    let predecessors: string | null = null;
    if (chance(0.7)) {
      const refs: string[] = [];
      for (let j = int(1, 3); j > 0; j--) {
        const r = rnd();
        let ref: number | null;
        if (r < 0.65 && idx > 0) ref = ids[int(Math.max(0, idx - 4), idx - 1)];
        else if (r < 0.8) ref = pick(ids);
        else if (r < 0.9) ref = 900 + int(0, 50);
        else ref = null;
        if (ref == null) refs.push(pick(JUNK));
        else refs.push(String(ref) + pick(TYPES) + (chance(0.5) ? " " : "") + pick(LAGS));
      }
      predecessors = chance(0.05) ? "" : refs.join(pick([",", ", ", " , "]));
    }
    const d = rnd();
    return {
      id,
      project: null,
      assignee: null,
      start_date,
      end_date,
      duration_days: d < 0.15 ? null : d < 0.22 ? 0 : d < 0.24 ? -1 : int(1, 15),
      predecessors,
      is_milestone: chance(0.12) ? 1 : chance(0.03) ? null : 0,
      progress: pick([0, 0, 50, 100, null]),
      priority: chance(0.2) ? null : int(1, 8),
      duration_link_task_id: chance(0.2) ? (chance(0.1) ? id : chance(0.1) ? 999 : pick(ids)) : null,
      dates_locked: chance(0.12) ? 1 : chance(0.05) ? null : 0,
    };
  });
}

const clone = <T>(x: T): T => structuredClone(x);

/** Replays a mismatch with the seed in front of node's own diff. */
function same<T>(actual: T, expected: T, where: string) {
  try {
    assert.deepStrictEqual(actual, expected);
  } catch (e) {
    if (e instanceof Error) e.message = `${where}\n${e.message}`;
    throw e;
  }
}

function outcome<T>(fn: () => T): { ok: T } | { error: string } {
  try {
    return { ok: fn() };
  } catch (e) {
    return { error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
  }
}

// ---------- the old app's loops, driving the old module ----------

/** server.js cascadeSchedule: SELECT every row, decide row by row from that snapshot, UPDATE. */
function oldCascade(rows: SchedulerTaskRow[]) {
  const table = clone(rows);
  const updates: CascadeUpdate[] = [];
  let passes = 0;
  let settled = false;
  for (let iter = 0; iter < 50; iter++) {
    passes++;
    const all = clone(table);
    const byId = Object.fromEntries(all.map((t) => [t.id, t]));
    let changed = false;
    for (const t of all) {
      const u = old.cascadeUpdateFor(t, byId);
      if (!u) continue;
      Object.assign(table.find((r) => r.id === u.id)!, u);
      updates.push(u);
      changed = true;
    }
    if (!changed) {
      settled = true;
      break;
    }
  }
  return { tasks: table, updates, passes, settled };
}

/** routes/tasks.js cascadeDurationLinks: list the dependents, read each source fresh, UPDATE. */
function oldDurationLinks(rows: SchedulerTaskRow[]) {
  const table = clone(rows);
  const updates: DurationLinkUpdate[] = [];
  let passes = 0;
  let settled = false;
  for (let iter = 0; iter < 20; iter++) {
    passes++;
    const linked = clone(table).filter((t) => t.duration_link_task_id != null && Number(t.dates_locked ?? 0) === 0);
    let changed = false;
    for (const dep of linked) {
      const srcRow = table.find((r) => r.id === dep.duration_link_task_id);
      const u = old.durationLinkUpdateFor(dep, srcRow ? { duration_days: srcRow.duration_days } : null);
      if (!u) continue;
      Object.assign(table.find((r) => r.id === u.id)!, u);
      updates.push(u);
      changed = true;
    }
    if (!changed) {
      settled = true;
      break;
    }
  }
  return { tasks: table, updates, passes, settled };
}

// ---------- tests ----------

test("pass caps match the old loops", () => {
  assert.equal(MAX_CASCADE_PASSES, 50);
  assert.equal(MAX_DURATION_LINK_PASSES, 20);
});

test("parity: predecessor parsing", () => {
  const fixed = ["5", "5FS", "5 fs", "5SS+2", "5FF -5.5w", "5SF +0.5w", "5 - 0.5 W", "12FS+1.5d", "x", "", "  7ss  -  3  d  ", "5w", "5d", "#5", "5FS++1", "99999999999999999999", "5FS -0.5", "5FS +2.5", "5 -0"];
  for (const s of fixed) same(parsePredecessorRef(s), old.parsePredecessorRef(s), `token ${JSON.stringify(s)}`);
  for (let seed = 1; seed <= SEEDS; seed++) {
    const { pick, int, chance } = rng(seed);
    const s = chance(0.1) ? pick(JUNK) : `${int(0, 999)}${pick(TYPES)}${chance(0.5) ? " " : ""}${pick(LAGS)}`;
    same(parsePredecessorRef(s), old.parsePredecessorRef(s), `seed ${seed} token ${JSON.stringify(s)}`);
  }
});

test("parity: business days, both directions, weekend starts", () => {
  const { int } = rng(7);
  for (let i = 0; i < 5 * SEEDS; i++) {
    const a = iso(int(-400, 800));
    const b = iso(int(-400, 800));
    const n = int(-30, 30);
    same(addBusinessDaysISO(a, n), old.addBusinessDaysISO(a, n), `add ${a} ${n}`);
    same(businessDaysSpanInclusive(a, b), old.businessDaysSpanInclusive(a, b), `span ${a} ${b}`);
  }
  for (const d of [null, ""]) {
    same(addBusinessDaysISO(d, 3), old.addBusinessDaysISO(d, 3), `add ${d}`);
    same(businessDaysSpanInclusive(d, "2026-01-05"), old.businessDaysSpanInclusive(d, "2026-01-05"), `span ${d}`);
  }
});

test("parity: computeDatesFromPreds on every task of every generated table", () => {
  let compared = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rows = genTasks(seed);
    const byIdObj = Object.fromEntries(rows.map((t) => [t.id, t]));
    const byIdMap = new Map(rows.map((t) => [t.id, t]));
    for (const t of rows) {
      same(outcome(() => computeDatesFromPreds(t, byIdMap)), outcome(() => old.computeDatesFromPreds(t, byIdObj)), `seed ${seed} task ${t.id}`);
      compared++;
    }
  }
  assert.ok(compared > SEEDS * 5);
});

test("parity: full cascade (every pass, every write, final dates, the 50-pass cap)", () => {
  let capped = 0;
  let threw = 0;
  let writes = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rows = genTasks(seed);
    const mine = outcome(() => cascade(rows));
    const theirs = outcome(() => oldCascade(rows));
    same(mine, theirs, `seed ${seed}`);
    if ("error" in theirs) threw++;
    else {
      if (!theirs.ok.settled) capped++;
      writes += theirs.ok.updates.length;
    }
  }
  // The generator must actually reach the interesting cases.
  assert.ok(capped > 0, "no generated table hit the 50-pass cap");
  assert.ok(threw > 0, "no generated table had a malformed date");
  assert.ok(writes > SEEDS, "too few cascade writes to mean anything");
});

test("parity: duration links (chains, self links, missing sources, locks)", () => {
  let writes = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rows = genTasks(seed);
    const mine = outcome(() => durationLinks(rows));
    const theirs = outcome(() => oldDurationLinks(rows));
    same(mine, theirs, `seed ${seed}`);
    if ("ok" in theirs) writes += theirs.ok.updates.length;
  }
  assert.ok(writes > SEEDS / 2, "too few duration-link writes to mean anything");
});

test("parity: single passes (the whole-pass helpers the module's service uses)", () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const rows = genTasks(seed);
    same(outcome(() => cascadePass(rows)), outcome(() => old.cascadePass(clone(rows))), `seed ${seed} cascadePass`);
    same(outcome(() => durationLinkPass(rows)), outcome(() => old.durationLinkPass(clone(rows))), `seed ${seed} durationLinkPass`);
  }
});

test("parity: duration links then cascade, as a duration edit runs them", () => {
  for (let seed = 1; seed <= SEEDS; seed += 3) {
    const rows = genTasks(seed);
    const mine = outcome(() => cascade(durationLinks(rows).tasks));
    const theirs = outcome(() => oldCascade(oldDurationLinks(rows).tasks));
    same(mine, theirs, `seed ${seed}`);
  }
});

test("parity: priority compaction", () => {
  const PROGRESS = [0, 0, 0, 50, 99, 100, 120, null];
  for (let seed = 1; seed <= SEEDS; seed++) {
    const { int, chance, pick } = rng(seed);
    const used = new Set<number>();
    const rows: PriorityRow[] = [];
    for (let i = int(0, 12); i > 0; i--) {
      let id = int(1, 40);
      while (used.has(id)) id = int(1, 40);
      used.add(id);
      rows.push({
        id,
        priority: chance(0.25) ? null : int(1, 6),
        progress: pick(PROGRESS),
        is_milestone: chance(0.15) ? 1 : chance(0.05) ? null : chance(0.02) ? 2 : 0,
      });
    }
    const preferred = chance(0.3) ? undefined : chance(0.1) ? null : chance(0.1) ? 999 : rows.length ? pick(rows).id : undefined;
    same(compactPriorities(rows, preferred), old.compactPriorities(clone(rows), preferred), `seed ${seed}`);
  }
});
