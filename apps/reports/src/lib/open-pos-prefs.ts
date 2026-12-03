// Open POs' filters and layout picks, kept per browser (2026-12-03, by request: so people
// don't have to flip them back every visit). Like the card size (open-pos-card-size.ts), it is
// this browser's own, never the URL's: a shared link still opens on the sender's view only.
//
// Kept: Basic's pick (both lists), n days, Has tracking, Exclude loose parts, Basic/Advanced
// and Advanced's ticks, Group by, the card and timeline orders, the Split by switches and the
// timeline's dot colours. Not kept: the search box, the open card or PO, Collapse all, and the
// view (the URL holds that).
//
// A saved value is restored only if it is still on offer (filter-choice.ts's lesson: a stale
// pick nobody can see empties the page). Anything else falls back to the page's default.

import { clampSoonDays, type AdvCategory } from "@/lib/open-pos-filters";

const KEY = "open-pos-filters";

/** What is saved, as plain JSON: Advanced's ticks as lists. */
export type OpenPosPrefs = {
  tile?: string;
  timelineTile?: string;
  soonDays?: number;
  trackedOnly?: boolean;
  excludeLoose?: boolean;
  filterMode?: string;
  adv?: Partial<Record<AdvCategory, string[]>>;
  groupBy?: string;
  sort?: string;
  timelineSort?: string;
  bySupplier?: boolean;
  byAssembly?: boolean;
  byProject?: boolean;
  dotsBy?: string;
};

/** What each pick may be right now. `sort` is the card orders of the grouping being restored. */
export type OpenPosPrefChoices = {
  tile: readonly string[];
  timelineTile: readonly string[];
  filterMode: readonly string[];
  groupBy: readonly string[];
  sort: (groupBy: string) => readonly string[];
  timelineSort: readonly string[];
  dotsBy: readonly string[];
  adv: Record<AdvCategory, readonly string[]>;
};

const oneOf = (v: unknown, allowed: readonly string[]): string | undefined => (typeof v === "string" && allowed.includes(v) ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);

/**
 * The saved picks that are still valid, and only those. `fallbackGroupBy` is the grouping the
 * page opens on when none is restored, which the card order is then checked against.
 */
export function parseOpenPosPrefs(raw: string | null, choices: OpenPosPrefChoices, fallbackGroupBy: string): OpenPosPrefs {
  if (!raw) return {};
  let s: unknown;
  try {
    s = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!s || typeof s !== "object" || Array.isArray(s)) return {};
  const o = s as Record<string, unknown>;
  const out: OpenPosPrefs = {};

  out.tile = oneOf(o.tile, choices.tile);
  out.timelineTile = oneOf(o.timelineTile, choices.timelineTile);
  if (typeof o.soonDays === "number" && Number.isFinite(o.soonDays)) out.soonDays = clampSoonDays(o.soonDays);
  out.trackedOnly = bool(o.trackedOnly);
  out.excludeLoose = bool(o.excludeLoose);
  out.filterMode = oneOf(o.filterMode, choices.filterMode);
  out.groupBy = oneOf(o.groupBy, choices.groupBy);
  out.sort = oneOf(o.sort, choices.sort(out.groupBy ?? fallbackGroupBy));
  out.timelineSort = oneOf(o.timelineSort, choices.timelineSort);
  out.bySupplier = bool(o.bySupplier);
  out.byAssembly = bool(o.byAssembly);
  out.byProject = bool(o.byProject);
  out.dotsBy = oneOf(o.dotsBy, choices.dotsBy);

  // Advanced: each group's ticks that still exist (a job status no loaded job has is dropped).
  if (o.adv && typeof o.adv === "object" && !Array.isArray(o.adv)) {
    const saved = o.adv as Record<string, unknown>;
    const adv: Partial<Record<AdvCategory, string[]>> = {};
    for (const cat of Object.keys(choices.adv) as AdvCategory[]) {
      const ids = saved[cat];
      if (!Array.isArray(ids)) continue;
      const kept = [...new Set(ids.filter((id): id is string => typeof id === "string" && choices.adv[cat].includes(id)))];
      if (kept.length) adv[cat] = kept;
    }
    out.adv = adv;
  }

  for (const k of Object.keys(out) as (keyof OpenPosPrefs)[]) if (out[k] === undefined) delete out[k];
  return out;
}

export function readOpenPosPrefs(choices: OpenPosPrefChoices, fallbackGroupBy: string): OpenPosPrefs {
  try {
    return parseOpenPosPrefs(window.localStorage.getItem(KEY), choices, fallbackGroupBy);
  } catch {
    return {};
  }
}

export function writeOpenPosPrefs(prefs: OpenPosPrefs): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Storage full or turned off: the picks just aren't kept.
  }
}
