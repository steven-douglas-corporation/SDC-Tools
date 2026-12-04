// ── Keeping Projects price figures out of the live change feed ──────────────
//
// The Projects grid's Sales Price / Change Quote / Total / Net Terms columns are
// shown only to a role holding `projects:pricing` (quoted/page.tsx). The live
// change feed (api/realtime/stream) used to send EVERY change to every signed-in
// browser, so a Sales Price edit reached people who cannot see the column, with
// the job number and the old and new dollar figures in it.
//
// A viewer without the permission has no such cell on screen, so there is nothing
// for them to update: these events are dropped for them, not blanked.
//
// Pure — no auth, no database — so the rule is covered by a test.

import type { ChangeEvent } from "@/lib/realtime-hub";

const PRICE_FIELDS = new Set(["salesPrice", "changeQuote", "totalPrice", "netTerms"]);
const PRICE_COLUMN_NAMES = new Set(["Sales Price", "Change Quote", "Total", "Net Terms"]);

export function isProjectsPricingEvent(e: Pick<ChangeEvent, "tab" | "columnName" | "cellKey">): boolean {
  if (e.tab !== "Projects") return false;
  const m = /^jobField__\d+__(\w+)$/.exec(e.cellKey ?? "");
  if (m) return PRICE_FIELDS.has(m[1]);
  return PRICE_COLUMN_NAMES.has(e.columnName);
}

/** The events this viewer may receive. Returns the same array when nothing is removed. */
export function eventsForViewer<T extends Pick<ChangeEvent, "tab" | "columnName" | "cellKey">>(events: T[], canSeePricing: boolean): T[] {
  if (canSeePricing) return events;
  const kept = events.filter((e) => !isProjectsPricingEvent(e));
  return kept.length === events.length ? events : kept;
}
