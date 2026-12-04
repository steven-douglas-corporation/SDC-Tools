"use client";

import { Children, Fragment, isValidElement, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { sortRows, type SortDir } from "@/lib/data-table";
import { splitInOrder } from "@/lib/column-flow";

// A card that heads a short list: who it is, one status badge, one progress bar, then a
// scrollable mini-table of its items. First built for Job Details' Parts card view (one card
// per vendor, its POs underneath) and shared so other pages that group POs or parts get the
// same card instead of drawing their own.
//
// Deliberately small. The header holds a title, a subtitle, an optional avatar, figure and badge; the
// body is one bar; the list takes columns like DataTable does. Anything more belongs on the
// page the card links to, not on the card.

export type ListCardColumn<T> = {
  id: string;
  header: ReactNode;
  /** Hover text for the column header. */
  headerTitle?: string;
  align?: "right";
  /** CSS grid track. Default: the first column takes the room ("1fr"), the rest fit ("auto"). */
  width?: string;
  render: (row: T) => ReactNode;
  /**
   * What the column sorts by. With it, and the card's `onSort`, the header becomes a sort
   * button. Same rules as DataTable (lib/data-table.ts sortRows): numbers as numbers, text
   * naturally, blanks last either way.
   */
  sortValue?: (row: T) => string | number | null | undefined;
};

export type ListCardSort = { id: string; dir: SortDir };

export type ListCardGroupBy<T> = { key: (row: T) => string; label: (key: string, rows: T[]) => ReactNode; title?: (key: string, rows: T[]) => string };

/** Rows split by `key`, groups in the order their first row comes. */
function groupRows<T>(rows: readonly T[], key: (row: T) => string): { key: string; rows: T[] }[] {
  const groups: { key: string; rows: T[] }[] = [];
  const at = new Map<string, number>();
  for (const row of rows) {
    const k = key(row);
    if (!at.has(k)) at.set(k, groups.push({ key: k, rows: [] }) - 1);
    groups[at.get(k)!].rows.push(row);
  }
  return groups;
}

export type ListCardProps<T> = {
  title: ReactNode;
  /** Hover text for the title, usually the full name when it is cut off. */
  titleTip?: string;
  subtitle?: ReactNode;
  avatar?: ReactNode;
  badge?: { text: string; className: string; title?: string };
  /** A figure at the header's right, before the badge: e.g. the amount the cards are ordered by, with what it is under it. */
  figure?: { value: ReactNode; label?: ReactNode; title?: string };
  /**
   * One bar under the header. `pct` is clamped to 0–100 for drawing; `label` sits to its right.
   * `then`: a second, lighter segment from `pct` up to `then.pct` (e.g. readiness once these POs
   * arrive), drawn after the first, never over it.
   */
  progress?: { pct: number; barClassName: string; label: ReactNode; labelClassName?: string; title?: string; then?: { pct: number; barClassName: string } };
  columns: ListCardColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Makes each row a button. Rows then get a chevron, like a link to more detail. */
  onRowClick?: (row: T) => void;
  rowTitle?: (row: T) => string | undefined;
  emptyText?: ReactNode;
  footer?: ReactNode;
  /**
   * Sorting by a column header, controlled by the page so several cards can share one order.
   * `sort` null keeps `rows` in the order given.
   */
  sort?: ListCardSort | null;
  onSort?: (columnId: string) => void;
  /**
   * Splits the list under collapsible group headers (e.g. one per supplier). Groups appear in
   * the order their first row does, after sorting; every group starts open. `sub` splits each
   * group again under its own, indented headers (e.g. assembly, then supplier).
   */
  groupBy?: ListCardGroupBy<T> & { sub?: ListCardGroupBy<T> };
  /**
   * In place of `groupBy`: headings nested to any depth (2026-12-04, Open POs' assembly tree).
   * Each row sits at the end of its `path`, the heading keys from the top down ([] for no
   * heading); a heading's rows are everything under it. Headings start folded, every level, so
   * the list opens on its top level and each click goes one level down; foldDefault's Expand all
   * opens them all. At a heading its own rows come first, then the headings under it, in
   * `order` (smallest first; by their first row when absent). `leaf` splits a heading's own rows
   * under one more level of headings (e.g. supplier), which start open.
   */
  groupTree?: {
    path: (row: T) => string[];
    label: (path: string[], rows: T[]) => ReactNode;
    title?: (path: string[], rows: T[]) => string;
    order?: (path: string[]) => number;
    leaf?: ListCardGroupBy<T>;
  };
  /**
   * How the group headings start, set by the page for every card at once (Collapse all /
   * Expand all): `collapsed` folds the top-level headings (sub-headings start open). A heading
   * clicked open or shut keeps that until `reset` changes, which puts every heading back.
   */
  foldDefault?: { collapsed: boolean; reset: number };
  /**
   * Shows every row: the card grows to its list instead of scrolling it inside a fixed
   * height. For pages that lay cards out in columns (ListCardGrid `flow="columns"`), where a
   * tall card costs nothing and a scroll box inside a scrolling page is one more thing to aim at.
   */
  fullHeight?: boolean;
  /**
   * Every card the same height: the list gets a fixed height and scrolls inside, however few
   * or many rows it has. For a plain grid (ListCardGrid `flow="rows"`) whose rows line up.
   */
  fixedHeight?: boolean;
  /** With `fixedHeight`: the list's height in CSS px. Default 288 (Tailwind h-72). */
  listHeight?: number;
  /**
   * Makes the whole card a way into more detail: a click anywhere on it that is not a row,
   * link or other control calls this, and a "Details" button in the header does the same
   * from the keyboard. `detailsTitle` is that button's hover text.
   */
  onCardClick?: () => void;
  detailsTitle?: string;
  /**
   * Rows that open in place: a click on the row (or its ▸) shows `render(row)` under it, and
   * another click hides it. Each card remembers its own open rows. Use instead of `onRowClick`;
   * a control inside a cell (a link, a button) keeps its own click.
   */
  expand?: { render: (row: T) => ReactNode; title?: (row: T, open: boolean) => string };
};

// One level of groupTree's indent, in px: a heading's chevron, and the rows under it.
const TREE_STEP = 14;

// A group's heading: a button that folds its rows. `nested`: a heading inside a group, indented
// under it on a lighter band. `depth` (groupTree): indented one step per level instead.
function GroupHeader({
  open,
  onToggle,
  title,
  nested,
  depth,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  title?: string;
  nested?: boolean;
  depth?: number;
  children: ReactNode;
}) {
  const lighter = depth != null ? depth > 0 : nested;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      title={title ?? `${open ? "Hide" : "Show"} these`}
      style={depth != null ? { paddingLeft: 12 + depth * TREE_STEP } : undefined}
      className={`col-span-full flex items-center gap-1.5 border-b border-sdc-border-soft/60 py-1 pr-3 text-left text-label font-semibold text-sdc-gray-600 ${
        lighter ? "bg-slate-50/50 hover:bg-slate-100/70" : "bg-slate-50 hover:bg-slate-100"
      } ${depth != null ? "" : nested ? "pl-6" : "pl-3"}`}
    >
      <span className="w-2.5 text-sdc-gray-400" aria-hidden>
        {open ? "▾" : "▸"}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  );
}

const Chevron = () => (
  <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" className="text-sdc-gray-400" aria-hidden>
    <path d="M6 3.5 L10.5 8 L6 12.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function ListCard<T>({
  title,
  titleTip,
  subtitle,
  avatar,
  badge,
  figure,
  progress,
  columns,
  rows,
  rowKey,
  onRowClick,
  rowTitle,
  emptyText,
  footer,
  sort,
  onSort,
  groupBy,
  groupTree,
  fullHeight,
  fixedHeight,
  listHeight,
  onCardClick,
  detailsTitle,
  foldDefault,
  expand,
}: ListCardProps<T>) {
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggleRow = (k: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  // Expanding rows lead with a ▸ column; clickable rows end with a chevron.
  // min-content, not auto: when every column is "auto" the grid shares out the spare width
  // among them, and the ▸ and chevron should stay tight rather than take a share.
  const tracks = [...(expand ? ["min-content"] : []), ...columns.map((c, i) => c.width ?? (i === 0 ? "1fr" : "auto")), ...(onRowClick && !expand ? ["min-content"] : [])].join(" ");
  // ONE grid for the header and every row (each a subgrid of it), so an "auto" column is
  // sized once, to its widest cell. Each row used to be its own grid, sizing its auto
  // columns to its own content: a date with ↻, a wider amount or the row-only chevron
  // moved that row's columns off the header's. The header sits inside the scroll box
  // (sticky) for the same reason: outside it, a scrollbar narrowed the rows but not it.
  const grid: CSSProperties = { gridTemplateColumns: tracks };
  const rowCls = "col-span-full grid grid-cols-subgrid items-center border-b border-sdc-border-soft/60 px-3 py-1.5 text-left last:border-b-0";
  // `indent` (groupTree, 2026-12-04): the row's level under its headings. Its first cell steps in
  // under its heading's chevron behind a thin guide line, so the row reads as that heading's child.
  const cells = (row: T, indent = 0) =>
    columns.map((c, i) => (
      <span
        key={c.id}
        style={i === 0 && indent > 0 ? { marginLeft: (indent - 1) * TREE_STEP + 4 } : undefined}
        className={`min-w-0 ${c.align === "right" ? "text-right" : ""} ${i === 0 && indent > 0 ? "border-l-2 border-slate-300 pl-2" : ""}`}
      >
        {c.render(row)}
      </span>
    ));

  const sortable = columns.filter((c) => c.sortValue).map((c) => ({ id: c.id, value: c.sortValue! }));
  const ordered = sort ? sortRows(rows, sortable, sort) : rows;
  const groups = groupBy ? groupRows(ordered, groupBy.key) : [];
  // A heading is open unless folded. `foldDefault.collapsed` starts the top-level headings
  // folded instead (sub-headings always start open); `toggled` holds the headings clicked away
  // from their start, and a new `foldDefault.reset` clears them (the page's Collapse all /
  // Expand all). Adjusting state while rendering: React's pattern for a change of input.
  const [seenReset, setSeenReset] = useState(foldDefault?.reset);
  if (foldDefault && foldDefault.reset !== seenReset) {
    setSeenReset(foldDefault.reset);
    setToggled(new Set());
  }
  const isOpen = (k: string, nested: boolean) => (!nested && foldDefault?.collapsed ? toggled.has(k) : !toggled.has(k));
  // groupTree's headings start folded at every level, until the page's Expand all (a reset with
  // `collapsed` off) opens them all; Collapse all folds them again.
  const treeOpen = (k: string) => (foldDefault && foldDefault.reset > 0 && !foldDefault.collapsed ? !toggled.has(k) : toggled.has(k));
  const toggle = (k: string) =>
    setToggled((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  const renderRow = (row: T, indent = 0) => {
    if (expand) {
      const k = rowKey(row);
      const open = expanded.has(k);
      return (
        <Fragment key={k}>
          {/* A div, not a button: a cell can hold its own button (e.g. a link to the full record). */}
          <div
            data-row
            onClick={() => toggleRow(k)}
            title={expand.title?.(row, open)}
            className={`${rowCls} cursor-pointer hover:bg-sdc-blue-light/30 ${open ? "bg-sdc-blue-light/20" : ""}`}
          >
            <button
              type="button"
              aria-expanded={open}
              aria-label={open ? "Hide the parts" : "Show the parts"}
              onClick={(e) => {
                e.stopPropagation();
                toggleRow(k);
              }}
              className="w-3 text-left text-sdc-gray-400 hover:text-sdc-navy"
            >
              {open ? "▾" : "▸"}
            </button>
            {cells(row, indent)}
          </div>
          {open && <div className="col-span-full border-b border-sdc-border-soft/60 bg-slate-50 px-3 py-1.5">{expand.render(row)}</div>}
        </Fragment>
      );
    }
    // A clickable row is a div acting as a button, not a <button> (2026-12-03): a cell can hold
    // its own link or button (e.g. a tracking number), which a <button> may not contain. Those
    // keep their own click; Enter or Space on the focused row opens it.
    return onRowClick ? (
      <div
        key={rowKey(row)}
        data-row
        role="button"
        tabIndex={0}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("a, button, input, select, label")) return;
          onRowClick(row);
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          onRowClick(row);
        }}
        title={rowTitle?.(row)}
        className={`${rowCls} cursor-pointer hover:bg-sdc-blue-light/30 focus-visible:bg-sdc-blue-light/30 focus-visible:outline-none`}
      >
        {cells(row, indent)}
        <Chevron />
      </div>
    ) : (
      <div key={rowKey(row)} title={rowTitle?.(row)} className={rowCls}>
        {cells(row, indent)}
      </div>
    );
  };

  return (
    <article
      className={`flex flex-col overflow-hidden rounded-lg border border-sdc-border bg-white shadow-sm ${onCardClick ? "cursor-pointer motion-interactive hover:border-sdc-gray-400 hover:shadow-md" : ""}`}
      onClick={
        onCardClick
          ? (e) => {
              // Rows, links, sort headers and group toggles keep their own click.
              if ((e.target as HTMLElement).closest("button, a, input, select, label, [data-row]")) return;
              onCardClick();
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-2 border-b border-sdc-border-soft p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {avatar}
            <div className="min-w-0">
              <div className="truncate text-sm font-bold text-sdc-navy" title={titleTip}>
                {title}
              </div>
              {subtitle != null && <div className="truncate text-label text-sdc-gray-400">{subtitle}</div>}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {figure && (
              <span title={figure.title} className="mr-1 flex flex-col items-end leading-tight">
                <span className="text-sm font-bold tabular-nums text-sdc-navy">{figure.value}</span>
                {figure.label != null && <span className="text-micro text-sdc-gray-400">{figure.label}</span>}
              </span>
            )}
            {badge && (
              <span title={badge.title} className={`shrink-0 rounded px-1.5 py-0.5 text-micro font-bold tracking-wide ${badge.className}`}>
                {badge.text}
              </span>
            )}
            {onCardClick && (
              <button
                type="button"
                onClick={onCardClick}
                title={detailsTitle ?? "Open the details. Clicking anywhere on the card does the same"}
                className="rounded px-1.5 py-0.5 text-micro font-bold tracking-wide text-sdc-blue hover:bg-sdc-blue-light/50"
              >
                DETAILS ›
              </button>
            )}
          </div>
        </div>
        {progress && (
          <div className="flex items-center gap-2" title={progress.title}>
            <div className="flex h-1.5 flex-1 overflow-hidden rounded-full bg-sdc-gray-100">
              {(() => {
                const now = Math.max(0, Math.min(100, progress.pct));
                const then = progress.then ? Math.max(now, Math.min(100, progress.then.pct)) : now;
                return (
                  <>
                    <div className={`h-full ${then > now ? "" : "rounded-full"} ${progress.barClassName}`} style={{ width: `${now}%` }} />
                    {then > now && <div className={`h-full ${progress.then!.barClassName}`} style={{ width: `${then - now}%` }} />}
                  </>
                );
              })()}
            </div>
            <span className={`shrink-0 text-right text-note font-semibold tabular-nums ${progress.labelClassName ?? ""}`}>{progress.label}</span>
          </div>
        )}
      </div>

      <div
        className={`grid content-start gap-x-2 ${fullHeight ? "" : fixedHeight ? `${listHeight ? "" : "h-72"} overflow-y-auto styled-scrollbar` : "max-h-56 overflow-y-auto styled-scrollbar"}`}
        style={!fullHeight && fixedHeight && listHeight ? { ...grid, height: `${listHeight}px` } : grid}
      >
        <div className="sticky top-0 z-[1] col-span-full grid grid-cols-subgrid items-center bg-sdc-gray-100 px-3 py-1.5 text-micro font-bold uppercase tracking-wider text-sdc-gray-400">
          {expand && <span />}
          {columns.map((c) => {
            const right = c.align === "right";
            if (!onSort || !c.sortValue)
              return (
                <span key={c.id} title={c.headerTitle} className={right ? "text-right" : ""}>
                  {c.header}
                </span>
              );
            const active = sort?.id === c.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onSort(c.id)}
                title={`${c.headerTitle ? `${c.headerTitle}. ` : ""}Click to sort; click again to reverse`}
                aria-label={`Sort by ${typeof c.header === "string" ? c.header : c.id}${active ? `, now ${sort!.dir === "asc" ? "ascending" : "descending"}` : ""}`}
                className={`group -mx-1 flex cursor-pointer items-center gap-0.5 rounded px-1 font-bold uppercase tracking-wider hover:bg-white hover:text-sdc-navy ${right ? "justify-end" : ""} ${active ? "text-sdc-navy" : ""}`}
              >
                {c.header}
                {/* Every sortable header shows a faint ↕ so it reads as clickable before any
                    hover; the sorted one shows its direction (2026-11-16, as DataTable does). */}
                <span aria-hidden className={active ? "" : "opacity-40 group-hover:opacity-100"}>
                  {active ? (sort!.dir === "asc" ? "▲" : "▼") : "↕"}
                </span>
              </button>
            );
          })}
          {onRowClick && !expand && <span />}
        </div>
        {rows.length === 0 && emptyText != null && <p className="col-span-full px-3 py-3 text-center text-label text-sdc-gray-400">{emptyText}</p>}
        {groupTree
          ? renderTree(ordered, groupTree, {
              renderRow,
              open: treeOpen,
              leafOpen: (k) => !toggled.has(k),
              toggle,
            })
          : groupBy
          ? groups.map((g) => {
              const open = isOpen(g.key, false);
              const sub = groupBy.sub;
              return (
                <Fragment key={`group:${g.key}`}>
                  <GroupHeader open={open} onToggle={() => toggle(g.key)} title={groupBy.title?.(g.key, g.rows)}>
                    {groupBy.label(g.key, g.rows)}
                  </GroupHeader>
                  {open &&
                    (sub
                      ? groupRows(g.rows, sub.key).map((s) => {
                          // Its own fold, per group: "\u0000" cannot be in a key typed by anyone.
                          const k = `${g.key}\u0000${s.key}`;
                          const subOpen = isOpen(k, true);
                          return (
                            <Fragment key={`sub:${k}`}>
                              <GroupHeader open={subOpen} onToggle={() => toggle(k)} title={sub.title?.(s.key, s.rows)} nested>
                                {sub.label(s.key, s.rows)}
                              </GroupHeader>
                              {subOpen && s.rows.map((r) => renderRow(r))}
                            </Fragment>
                          );
                        })
                      : g.rows.map((r) => renderRow(r)))}
                </Fragment>
              );
            })
          : ordered.map((r) => renderRow(r))}
      </div>
      {footer && <div className="mt-auto flex flex-wrap gap-2 border-t border-sdc-border-soft p-2.5">{footer}</div>}
    </article>
  );
}

// ── groupTree's rendering (2026-12-04) ─────────────────────────────────────────────────────
// Rows into a tree by their paths, then drawn top-down: a heading, and when open its own rows
// (under `leaf` headings if given), then the headings under it. Fold keys are whole paths, so
// the same key at two places (an assembly under two jobs on a supplier card) folds apart.

type TreeAt<T> = { path: string[]; rows: T[]; own: T[]; kids: Map<string, TreeAt<T>>; first: number };

function renderTree<T>(
  rows: readonly T[],
  tree: NonNullable<ListCardProps<T>["groupTree"]>,
  ui: { renderRow: (row: T, indent: number) => ReactNode; open: (k: string) => boolean; leafOpen: (k: string) => boolean; toggle: (k: string) => void },
): ReactNode {
  const root: TreeAt<T> = { path: [], rows: [], own: [], kids: new Map(), first: 0 };
  rows.forEach((row, i) => {
    let at = root;
    at.rows.push(row);
    for (const key of tree.path(row)) {
      let next = at.kids.get(key);
      if (!next) at.kids.set(key, (next = { path: [...at.path, key], rows: [], own: [], kids: new Map(), first: i }));
      next.rows.push(row);
      at = next;
    }
    at.own.push(row);
  });
  const fold = (path: string[]) => `tree\u0000${path.join("\u0000")}`;
  const kidsOf = (at: TreeAt<T>) => [...at.kids.values()].sort((a, b) => (tree.order ? tree.order(a.path) - tree.order(b.path) : 0) || a.first - b.first);
  const ownRows = (at: TreeAt<T>, depth: number): ReactNode => {
    if (!tree.leaf || at.own.length === 0) return at.own.map((r) => ui.renderRow(r, depth));
    const leaf = tree.leaf;
    return groupRows(at.own, leaf.key).map((g) => {
      const k = `${fold(at.path)}\u0001${g.key}`;
      const open = ui.leafOpen(k);
      return (
        <Fragment key={`leaf:${k}`}>
          <GroupHeader open={open} onToggle={() => ui.toggle(k)} title={leaf.title?.(g.key, g.rows)} depth={depth}>
            {leaf.label(g.key, g.rows)}
          </GroupHeader>
          {open && g.rows.map((r) => ui.renderRow(r, depth + 1))}
        </Fragment>
      );
    });
  };
  const draw = (at: TreeAt<T>, depth: number): ReactNode => {
    const k = fold(at.path);
    const open = ui.open(k);
    return (
      <Fragment key={`node:${k}`}>
        <GroupHeader open={open} onToggle={() => ui.toggle(k)} title={tree.title?.(at.path, at.rows)} depth={depth}>
          {tree.label(at.path, at.rows)}
        </GroupHeader>
        {open && (
          <>
            {ownRows(at, depth + 1)}
            {kidsOf(at).map((c) => draw(c, depth + 1))}
          </>
        )}
      </Fragment>
    );
  };
  return (
    <>
      {ownRows(root, 0)}
      {kidsOf(root).map((c) => draw(c, 0))}
    </>
  );
}

const FLOW_GAP = 12; // px between cards, both ways (Tailwind gap-3)

// Cards down columns. The number of columns comes from the container's own width (as many as
// fit at `min`), measured before paint and again on resize; until then, and on the server,
// CSS columns stand in, which give the same order. Every column is drawn, an empty one
// included, so two cards on a wide screen stay card-width instead of stretching to half each.
//
// ── Which way the cards read, and the way back up (`guides`) ────────────────────────────
// Down a column and on to the top of the next is not the order a grid of cards usually
// reads in, and the next card after the last one in a column is a screen or more back up.
// So each column is headed "Column 2 of 4", and ends with a button that says where the
// order goes next ("Continues at the top of column 3") and takes you there: it scrolls back
// to the top of the cards and flashes the card that comes next. The last column's button is
// the plain way back to the top.
function ColumnFlow({
  children,
  min,
  className,
  weights,
  guides,
  scrollMargin,
}: {
  children: ReactNode;
  min: number;
  className: string;
  weights?: readonly number[];
  guides: boolean;
  scrollMargin: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setColumns(Math.max(1, Math.floor((el.clientWidth + FLOW_GAP) / (min + FLOW_GAP))));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [min]);

  // The column whose first card is flashing, after its "continues" button was used.
  const [flash, setFlash] = useState<number | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(flashTimer.current), []);
  const toTop = (thenFlash: number | null) => {
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    ref.current?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
    window.clearTimeout(flashTimer.current);
    setFlash(thenFlash);
    if (thenFlash != null) flashTimer.current = window.setTimeout(() => setFlash(null), 2000);
  };

  // One outer element for both states, so the width being watched is never unmounted.
  if (columns == null) {
    return (
      <div ref={ref} className={className}>
        <div className="[&>*]:mb-3 [&>*]:break-inside-avoid" style={{ columnWidth: min, columnGap: FLOW_GAP }}>
          {children}
        </div>
      </div>
    );
  }
  const items = Children.toArray(children);
  const sizes = splitInOrder(
    items.map((_, i) => weights?.[i] ?? 1),
    columns,
  );
  const starts = sizes.map((_, c) => sizes.slice(0, c).reduce((s, n) => s + n, 0));
  const used = sizes.filter((n) => n > 0).length;
  const guideBtn =
    "w-full rounded-md border border-dashed border-sdc-border bg-white/60 px-3 py-1.5 text-center text-label font-medium text-sdc-gray-600 motion-interactive hover:border-sdc-blue hover:text-sdc-blue-dark";
  return (
    <div ref={ref} className={className} style={{ scrollMarginTop: scrollMargin }}>
      <div className="flex items-start gap-3">
        {sizes.map((n, c) => (
          <div key={c} className="flex min-w-0 flex-1 flex-col gap-3">
            {guides && used > 1 && n > 0 && (
              <p className="-mb-1.5 px-1 text-label text-sdc-gray-400" title="Cards read down this column, then continue at the top of the next one">
                <span aria-hidden>↓ </span>
                Column {c + 1} of {used}
              </p>
            )}
            {items.slice(starts[c], starts[c] + n).map((child, k) => (
              // A wrapper per card, always there, so the flash is a class on it and never
              // remounts the card (which would close whatever was open inside it).
              <div key={isValidElement(child) && child.key != null ? child.key : k} className={`rounded-lg ${k === 0 && flash === c ? "motion-flash" : ""}`}>
                {child}
              </div>
            ))}
            {guides && n > 0 && c < used - 1 && (
              <button type="button" onClick={() => toTop(c + 1)} title={`The next card is at the top of column ${c + 2}. Click to go back up to it`} className={guideBtn}>
                <span aria-hidden>↑ </span>
                Continues at the top of column {c + 2}
              </button>
            )}
            {guides && n > 0 && c === used - 1 && items.length > 2 && (
              <button type="button" onClick={() => toTop(null)} title="This is the last card. Click to go back to the top of the cards" className={guideBtn}>
                <span aria-hidden>↑ </span>
                Last card · Back to the top
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * What ListCards sit in: as many columns as fit, each at least `min` wide.
 *
 * `flow="rows"` (default) is a grid: cards read left to right, and each row is as tall as its
 * tallest card, which suits cards of one height (a scrolling list inside).
 *
 * `flow="columns"` is for cards of different heights (ListCard `fullHeight`): they stack down
 * the first column, then continue at the top of the next, so a short card leaves no gap
 * beside a tall one. The order therefore reads DOWN each column, not across. `weights` is
 * each card's height (or anything proportional, e.g. its row count plus a constant for the
 * header), in the children's order; it decides where the columns are cut so they come out
 * about level (lib/column-flow.ts). Without it every card counts the same. `guides` (on by
 * default) heads each column and ends it with a button back to the top of the next;
 * `scrollMargin` is the room, in px, to leave above the cards when one of those buttons
 * scrolls back up (e.g. for a toolbar that belongs to them).
 */
export function ListCardGrid({
  children,
  min = 300,
  className = "",
  flow = "rows",
  weights,
  guides = true,
  scrollMargin = 12,
}: {
  children: ReactNode;
  min?: number;
  className?: string;
  flow?: "rows" | "columns";
  weights?: readonly number[];
  guides?: boolean;
  scrollMargin?: number;
}) {
  if (flow === "columns") {
    return (
      <ColumnFlow min={min} className={className} weights={weights} guides={guides} scrollMargin={scrollMargin}>
        {children}
      </ColumnFlow>
    );
  }
  return (
    <div className={`grid gap-3 ${className}`} style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))` }}>
      {children}
    </div>
  );
}
