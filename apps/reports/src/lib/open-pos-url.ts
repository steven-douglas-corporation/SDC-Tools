// Open POs' URL (2026-11-30): which view is showing, and what to land on.
//
//   view       cards (the default, written as nothing) | timeline | table
//   job        land on this project's group (timeline) or card
//   supplier   land on this supplier's group or card
//   po         land on this PO (inside the job's group when `job` is given, else the
//              PO's first job)
//
// The view is written back as it changes (replaceState: no navigation, no server
// render), so a reload or a shared link comes back to the same view. `job` /
// `supplier` / `po` are a one-time landing: they are dropped once the view is
// changed. Links in from Job Details and Build Readiness use openPosHref.

export type OpenPosView = "cards" | "timeline" | "table";
export const OPEN_POS_VIEWS: readonly OpenPosView[] = ["cards", "timeline", "table"];

/** What the page lands on: a project or supplier group, or a PO (in its group). */
export type OpenPosFocus =
  | { kind: "projects" | "suppliers"; key: string; po?: string }
  | { kind: "po"; po: string };

/** The params as the route (or a split pane) hands them over. */
export type OpenPosParams = { view?: string; job?: string; supplier?: string; po?: string };

const clean = (s: string | undefined) => {
  const t = s?.trim();
  return t ? t : undefined;
};

export function readOpenPosParams(p: OpenPosParams | undefined): { view: OpenPosView; focus: OpenPosFocus | null } {
  const v = clean(p?.view)?.toLowerCase();
  const view = (OPEN_POS_VIEWS as readonly string[]).includes(v ?? "") ? (v as OpenPosView) : "cards";
  const job = clean(p?.job);
  const supplier = clean(p?.supplier);
  const po = clean(p?.po);
  const focus: OpenPosFocus | null = job
    ? { kind: "projects", key: job, ...(po ? { po } : {}) }
    : supplier
      ? { kind: "suppliers", key: supplier, ...(po ? { po } : {}) }
      : po
        ? { kind: "po", po }
        : null;
  return { view, focus };
}

/** The params for a view: cards is the default and writes nothing. */
export function openPosViewParams(view: OpenPosView): Record<string, string> {
  return view === "cards" ? {} : { view };
}

/** A link into Open POs, e.g. openPosHref({ view: "timeline", job: "1118" }). */
export function openPosHref(to: { view?: OpenPosView; job?: string; supplier?: string; po?: string }): string {
  const q = new URLSearchParams();
  if (to.view && to.view !== "cards") q.set("view", to.view);
  if (to.job) q.set("job", to.job);
  if (to.supplier) q.set("supplier", to.supplier);
  if (to.po) q.set("po", to.po);
  const s = q.toString();
  return s ? `/open-pos?${s}` : "/open-pos";
}
