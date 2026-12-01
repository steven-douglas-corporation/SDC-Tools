/**
 * The `tasks.predecessors` text: comma-separated refs `<task id><FS|SS|FF|SF> ±N[d|w]`, for
 * example `"12, 14SS +1w, 15FF -2d"`. FS is the default type; a lag without a unit is days; a
 * week is 5 business days, half weeks allowed, rounded to whole days with Math.round (so
 * `+0.5w` is +3 days but `-0.5w` is -2: JavaScript rounds halves up).
 *
 * Refs are task ids, not line numbers; the old client converts on display. Unparseable pieces
 * are ignored by the cascade but kept in the text.
 */

export type PredecessorType = "FS" | "SS" | "FF" | "SF";

export interface PredecessorRef {
  id: number;
  type: PredecessorType;
  /** Lag in business days, already rounded. */
  lagDays: number;
}

/** One ref, or null when it does not match. Port of server.js parsePredecessorRef. */
export function parsePredecessorRef(s: string | null | undefined): PredecessorRef | null {
  const m = String(s || "")
    .trim()
    .match(/^(\d+)\s*(FS|SS|FF|SF)?\s*([+-]\s*\d+(?:\.\d+)?)?\s*([wd])?$/i);
  if (!m) return null;
  const id = Number(m[1]);
  const type = (m[2] || "FS").toUpperCase() as PredecessorType;
  let lagDays = 0;
  if (m[3]) {
    const n = Number(m[3].replace(/\s+/g, ""));
    lagDays = Math.round((m[4] || "d").toLowerCase() === "w" ? n * 5 : n);
  }
  return { id, type, lagDays };
}

/** Every ref the cascade would use, in order; unparseable pieces dropped. */
export function parsePredecessors(text: string | null | undefined): PredecessorRef[] {
  if (!text) return [];
  return String(text)
    .split(",")
    .map((s) => parsePredecessorRef(s.trim()))
    .filter((p): p is PredecessorRef => p !== null);
}

/**
 * Text for a list of refs, in the form the old app stores: `"12"` for a plain finish-to-start,
 * otherwise `"12SS +1w"`. Whole weeks are written in weeks, anything else in days, so
 * parsePredecessors(serialisePredecessors(refs)) gives the refs back.
 */
export function serialisePredecessors(refs: readonly PredecessorRef[]): string {
  return refs
    .map((r) => {
      if (r.type === "FS" && r.lagDays === 0) return String(r.id);
      if (r.lagDays === 0) return `${r.id}${r.type}`;
      const sign = r.lagDays > 0 ? "+" : "-";
      const abs = Math.abs(r.lagDays);
      const lag = abs % 5 === 0 ? `${abs / 5}w` : `${abs}d`;
      return `${r.id}${r.type} ${sign}${lag}`;
    })
    .join(", ");
}

/**
 * The text with every ref to `deletedId` removed. Port of the DELETE handler's `stripRef` in
 * routes/tasks.js: pieces are trimmed, empty pieces dropped, and the rest rejoined with ", ",
 * so the spacing is normalised even when nothing is removed. Pieces that are not refs are kept.
 * `marker` is the financial-milestone form, where a task ref is written `#<id>`.
 */
export function stripPredecessorRef(
  predStr: string | null | undefined,
  deletedId: number,
  marker = false,
): string | null | undefined {
  if (!predStr) return predStr;
  const kept = String(predStr)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((seg) => {
      const m = seg.match(marker ? /^#(\d+)/ : /^(\d+)/);
      return !(m && Number(m[1]) === deletedId);
    });
  return kept.join(", ");
}

/**
 * What a task's `predecessors` becomes when task `deletedId` is deleted: `undefined` to leave
 * the row alone, otherwise the value to write (NULL when nothing is left). Matches the old
 * handler, which only rewrites rows whose text contains the id's digits anywhere
 * (`LIKE '%<id>%'`), so deleting task 1 also re-spaces a row that reads `"12,3"`.
 */
export function predecessorsAfterDelete(predecessors: string | null, deletedId: number): string | null | undefined {
  if (predecessors == null || !predecessors.includes(String(deletedId))) return undefined;
  const np = stripPredecessorRef(predecessors, deletedId);
  if (np === predecessors) return undefined;
  return np || null;
}
