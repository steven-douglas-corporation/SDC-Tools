"use client";

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { card, TOOLBAR_BTN_ACTIVE, TOOLBAR_BTN_COMPACT, TOOLBAR_BTN_NEUTRAL } from "@/components/ui/classnames";
import { usd, usdExact } from "@/components/ui/format";
import { fmtDate } from "@/lib/po-detail";
import { assemblyReadiness, incomingByItem, type ReadinessBase } from "@/lib/open-pos-assemblies";
import { addDays, daysBetween, fitWeeks, TIMELINE_ZOOMS, isChargeLine, lineState, mondayOf, stackLines, timelinePoOrder, timelineSlot, vsRequired, type OpenPoLine, type OpenPoMoney, type OpenPoRow, type PoDates, type TimelineSlot } from "@/lib/open-pos-rules";

// ── Open POs timeline: when each PO is expected, against when the BOM needs it ─────────────
//
// Laid out like the Scheduler's timelines: a month and week header, a dashed Today line,
// calendar weeks. It opens fitted to the POs shown (fitWeeks, 2026-11-30: the smallest zoom
// that holds their expected and required dates, up to 26 weeks; "Fit" does it again), so late
// POs sit at their real dates. "Today" puts today a third of the way in. Anything before the
// first week sits in the Earlier column, anything after the last in Later. Each PO row also says, beside its number, how late
// it is (or how soon it is due) and the value still to arrive. The key starts open; "Key" hides it.
//
// One group per project (or supplier), expanded by default into one row per PO. A PO row is
// two points: a dot at the date it is expected (its next line still to arrive) and a diamond
// at the date the BOM needs that same line's part, joined by a line, green when it arrives on
// or before that day and red when after. Collapsed, a group is one row of dots, as before.
//
// The dots are coloured by status (late, partly received, on schedule) or, with the toggle,
// the same green / red as their line. Both are offered so the two can be tried side by side.

export const TIMELINE_WEEKS = 12;

export type TimelinePo = {
  row: OpenPoRow;
  money: OpenPoMoney;
  dates: PoDates;
  /** Shown beside the PO number and in the hover text: the supplier on project rows, the job on supplier rows. */
  other: string;
  /** Project rows: the row's job, so a click opens that job's view of the PO. */
  jobId?: string;
  /** With `subgroups`: the heading this PO sits under inside its group (its supplier). */
  group?: string;
  /** When something on it last arrived (lastReceived), drawn as a green tick on the line; null when nothing has. */
  received?: string | null;
};

export type TimelineRow = { key: string; label: ReactNode; sublabel: string; title: string; pos: TimelinePo[] };

/** What the dots' colour says. */
export type DotsBy = "status" | "required";
/** Whether the BOM's required dates have arrived (they are read when the timeline opens). */
export type RequiredState = "loading" | "ok" | "failed";

const LINE = 15; // px between stacked dots in a collapsed group
const GAP_PCT = 1.6; // dots closer than this (% of the track) stack on the next line
const SIDE_PER_LINE = 4; // dots per line in the Late / Later columns
const SIDE = 72; // px, the Late and Later columns
const PO_ROW = 24; // px, one PO row
const MIN_FILL = 360; // px, the shortest the timeline gets when filling the window
const FILL_MARGIN = 10; // screen px left between the timeline's bottom edge and the window's

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const md = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`;
const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

function statusClass(p: TimelinePo, today: string): string {
  if (!p.dates.expected) return "border border-sdc-gray-400 bg-white";
  if (p.dates.expected < today) return "bg-sdc-red";
  if (p.row.partiallyReceived) return "bg-sdc-yellow";
  return "bg-sdc-blue";
}

function dotClass(p: TimelinePo, today: string, by: DotsBy): string {
  if (by === "status") return statusClass(p, today);
  if (!p.dates.expected) return "border border-sdc-gray-400 bg-white";
  const v = vsRequired(p.dates.expected, p.dates.required);
  return v == null ? "bg-sdc-gray-400" : v.onTime ? "bg-green-600" : "bg-red-600";
}

function requiredText(p: TimelinePo, state: RequiredState): string {
  if (state === "loading") return "Required date: loading from the BOM";
  if (state === "failed") return "Required date: couldn't be read from the BOM";
  const { expected, required } = p.dates;
  if (!required) return "Not on the job's BOM, so there is no required date";
  const v = vsRequired(expected, required);
  if (!v) return `Required by the BOM ${fmtDate(required)}`;
  return `Required by the BOM ${fmtDate(required)}: ${v.days === 0 ? "arrives the day it's required" : v.onTime ? `arrives ${days(v.days)} before it's required` : `arrives ${days(v.days)} after it's required`}`;
}

function tip(p: TimelinePo, today: string, state: RequiredState): string {
  const { expected, original, revised } = p.dates;
  const when = !expected
    ? "No expected date in Total ETO"
    : expected < today
      ? `Late: expected ${fmtDate(expected)}, ${days(daysBetween(expected, today))} ago`
      : `Expected ${fmtDate(expected)}`;
  const slip = revised && original && original !== expected ? ` (re-promised; the PO first asked for ${fmtDate(original)})` : "";
  const got = p.received ? `\nLast received ${fmtDate(p.received)} (part of the order is here)` : "";
  return `PO ${p.row.poNumber} · ${p.other}\n${when}${slip}\n${requiredText(p, state)}${got}\n${usdExact(p.money.notReceived)} not yet received. Click to open`;
}

function Dot({
  p,
  today,
  by,
  state,
  onOpen,
  style,
}: {
  p: TimelinePo;
  today: string;
  by: DotsBy;
  state: RequiredState;
  onOpen: (r: OpenPoRow, jobId?: string) => void;
  style?: CSSProperties;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(p.row, p.jobId)}
      title={tip(p, today, state)}
      aria-label={`PO ${p.row.poNumber}, ${p.dates.expected ? `expected ${md(p.dates.expected)}` : "no date"}`}
      className={`z-[2] h-2.5 w-2.5 rounded-full ring-2 ring-white motion-timeline-move hover:ring-sdc-navy ${dotClass(p, today, by)}`}
      style={style}
    />
  );
}

/**
 * Where a date sits across the Late column, the track and the Later column, as a CSS left
 * offset inside a box spanning all three. `f` places it inside a side column (0 to 1).
 */
function xOf(slot: TimelineSlot, f = 0.5): string {
  if (slot.lane === "late") return `${f * SIDE}px`;
  if (slot.lane === "track") return `calc(${SIDE}px + (100% - ${2 * SIDE}px) * ${slot.pct / 100})`;
  return `calc(100% - ${SIDE}px + ${f * SIDE}px)`;
}

export function PoTimeline({
  rows,
  asOf,
  onOpenPo,
  emptyText,
  dotsBy,
  requiredState,
  controls,
  subgroups,
  requiredByLine,
  receivedByLine,
  focus = null,
  notice,
  poOrder = "expected",
  assemblyTree,
  foldDefault,
}: {
  /**
   * The page's Collapse all / Expand all (2026-12-04, moved from the timeline's bar to the left
   * column, by request): a new `reset` folds every group to its row of dots (`collapsed`), or opens
   * every group and every heading of its assembly tree.
   */
  foldDefault?: { collapsed: boolean; reset: number };
  /**
   * Split by assembly on the project timeline (2026-12-04, by request): each job's BOM tree, its
   * POs under their section and assembly headings (see AssemblyTreeSource).
   */
  assemblyTree?: AssemblyTreeSource;
  /** The POs inside each group: soonest required first ("needed"), or soonest expected. */
  poOrder?: "needed" | "expected";
  /**
   * Where to land (2026-11-30): a group by its row key, and a PO in it. Landed once per `seq`
   * (and again each time the timeline is drawn, i.e. each switch to the tab): the group is
   * expanded and scrolled into view, the weeks move so the PO's dates are on the track, and
   * both are lit for a moment.
   */
  focus?: { key: string; po?: string; seq: number } | null;
  /** One line in the bar, e.g. why the pick widened to show the landing. */
  notice?: string;
  /** The BOM's required date per line (`pod:<id>`), for the part rows of an opened PO. */
  requiredByLine: ReadonlyMap<string, string>;
  /** When each line last had something received (the receiver log), for the part rows' ticks. */
  receivedByLine: ReadonlyMap<string, string>;
  rows: TimelineRow[];
  asOf: string;
  onOpenPo: (r: OpenPoRow, jobId?: string) => void;
  emptyText: string;
  dotsBy: DotsBy;
  requiredState: RequiredState;
  /** The page's own controls for this view (group order, dot colour), shown in the timeline's bar. */
  controls?: ReactNode;
  /**
   * Expanded groups list their POs under a heading per `TimelinePo.group` (the supplier, inside
   * a project), the same split as the project cards' "Split by supplier". Headings come in the
   * order of their first PO, soonest expected first.
   */
  subgroups?: boolean;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  // The assembly tree (2026-12-04): every heading folded to start (each project opens on its
  // sections, as the cards do); Expand all opens them all. Heading keys: `group::path`.
  const [treeAll, setTreeAll] = useState(false);
  const [treeToggled, setTreeToggled] = useState<ReadonlySet<string>>(new Set());
  // A new Collapse all / Expand all: adjusted while rendering, React's pattern for a change of input.
  const [seenReset, setSeenReset] = useState(foldDefault?.reset);
  if (foldDefault && foldDefault.reset !== seenReset) {
    setSeenReset(foldDefault.reset);
    // Reset 0 is "never pressed" (Split by assembly just turned on), as on the cards (ListCard):
    // the tree back to its start, folded, and the groups left as they are.
    if (foldDefault.reset > 0) setCollapsed(foldDefault.collapsed ? new Set(rows.map((r) => r.key)) : new Set());
    setTreeAll(foldDefault.reset > 0 && !foldDefault.collapsed);
    setTreeToggled(new Set());
  }
  const toggleTree = (k: string) =>
    setTreeToggled((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  // Zoom (weeks shown) and pan (weeks from this Monday). Calendar weeks either way.
  // "Today" starts a third of the weeks shown in the past (2026-11-16): most open POs are
  // late, and starting at this Monday put every one of them in the narrow Earlier column with
  // no date. Now the recent past is on the track, each late PO at its real date.
  const [weeks, setWeeks] = useState<number>(TIMELINE_WEEKS);
  const [offset, setOffset] = useState(-pastWeeks(TIMELINE_WEEKS));
  // The key starts open (2026-11-30, by request): the timeline is only drawn while its tab
  // is showing, so it opens again each time the Timeline tab is picked. Closed, it stays
  // closed until then.
  const [showKey, setShowKey] = useState(true);
  // The PO under the pointer: it stands out wherever it appears (a PO split across jobs is
  // on several rows), and the rest dims.
  const [hoverPo, setHoverPo] = useState<string | null>(null);
  // POs opened into their part rows, by group and PO (a PO split across jobs is in several groups).
  const [openPos, setOpenPos] = useState<ReadonlySet<string>>(new Set());
  const togglePo = (key: string) =>
    setOpenPos((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  const thisMonday = mondayOf(asOf);

  // ── Landing (see `focus`) ──────────────────────────────────────────────────────────
  // Once the group is among the rows (they can arrive late: the required dates load after
  // the page), adjusted while rendering, once per landing: expand the group, and move the
  // weeks so the PO's expected and required dates are on the track. The scroll and the
  // light are DOM work after paint (the layout effect below), with no state.
  //
  // Before it, the weeks fit the POs (fitWeeks, 2026-11-30): the first time there are rows,
  // which is each switch to the tab, or once the required dates are in. "Fit" does it again.
  const [fitted, setFitted] = useState(false);
  const [landed, setLanded] = useState(0);
  const target = focus ? rows.find((r) => r.key === focus.key) : undefined;
  let win = { weeks, offset };
  let moved = false;
  if (!fitted && rows.length) {
    setFitted(true);
    win = fitWeeks(allDates(rows), asOf);
    moved = true;
  }
  if (focus && target && landed !== focus.seq) {
    setLanded(focus.seq);
    if (collapsed.has(focus.key)) {
      const next = new Set(collapsed);
      next.delete(focus.key);
      setCollapsed(next);
    }
    const p = focus.po ? target.pos.find((x) => x.row.poNumber === focus.po) : undefined;
    const ds = p ? [p.dates.expected, p.dates.required].filter((d): d is string => !!d).sort() : [];
    if (ds.length) {
      const first = addDays(thisMonday, win.offset * 7);
      const last = addDays(first, win.weeks * 7 - 1);
      // Off the track: start a week before the earlier of the two.
      if (ds[0] < first || ds[ds.length - 1] > last) {
        win = { ...win, offset: Math.round(daysBetween(thisMonday, mondayOf(ds[0])) / 7) - 1 };
        moved = true;
      }
    }
  }
  if (moved) {
    setWeeks(win.weeks);
    setOffset(win.offset);
  }
  const scrollRef = useRef<HTMLDivElement>(null);
  // Each project's assembly tree (Split by assembly), worked out once per change of rows or
  // readiness, not on every render; with the job's readiness now and once its POs arrive.
  const treeByKey = useMemo(() => {
    if (!assemblyTree) return null;
    const out = new Map<string, { nodes: AsmNode[]; now: number | null; reach: number | null }>();
    for (const r of rows) {
      const jobId = r.pos[0]?.jobId ?? r.key;
      const tree = assemblyTree.treeFor(jobId);
      if (!tree) continue;
      const unit = assemblyTree.unitFor(jobId);
      const job = unit
        ? assemblyReadiness(
            unit,
            incomingByItem(
              r.pos.map((p) => p.row),
              jobId,
            ),
          )
        : null;
      out.set(r.key, { nodes: timelineTree(r.pos, jobId, tree), now: job?.now ?? null, reach: job?.after ?? null });
    }
    return out;
  }, [assemblyTree, rows]);
  // Landing on a PO under Split by assembly: open the headings on its path, or its row is not
  // drawn and the landing falls back to the group. Once per landing; a PO listed under more than
  // one assembly opens the first, which is the row the landing finds.
  const [treeLanded, setTreeLanded] = useState(0);
  const landTree = focus?.po && landed === focus.seq && treeLanded !== focus.seq ? treeByKey?.get(focus.key) : undefined;
  if (focus?.po && landTree) {
    setTreeLanded(focus.seq);
    const pathTo = (nodes: AsmNode[]): string[] | null => {
      for (const n of nodes) {
        const fk = `${focus.key}::${n.path.join("\u0000")}`;
        if (n.pos.some((p) => p.row.poNumber === focus.po)) return [fk];
        const below = pathTo(n.kids);
        if (below) return [fk, ...below];
      }
      return null;
    };
    const open = pathTo(landTree.nodes);
    if (open) {
      // Open whichever way the tree stands: a toggled heading is open when the tree starts folded,
      // shut after an Expand all.
      const next = new Set(treeToggled);
      for (const fk of open) {
        if (treeAll) next.delete(fk);
        else next.add(fk);
      }
      setTreeToggled(next);
    }
  }

  const start = addDays(thisMonday, offset * 7);
  const end = addDays(start, weeks * 7 - 1);
  const slot = (day: string | null) => timelineSlot(day, start, weeks);
  // The header's labels reach a full span either side of the weeks shown, clipped until a drag
  // slides them in (the drag below moves the drawing, not the weeks, until it lets go).
  const labelStarts = Array.from({ length: weeks * 3 }, (_, i) => addDays(start, (i - weeks) * 7));
  const todaySlot = slot(asOf);
  const todayPct = todaySlot.pct;
  const todayShown = todaySlot.lane === "track";
  // Every week's start date while there is room for it; every other one when zoomed out.
  const labelEvery = weeks > 16 ? 2 : 1;
  // Room in the label column for the PO's lateness and value beside its number.
  const grid = `minmax(240px, 300px) ${SIDE}px minmax(0, 1fr) ${SIDE}px`;
  // A faint line at each week boundary, drawn as the track's background. It tiles, a whole number
  // of weeks per tile, so sliding it (data-tl-bg, by the drag) keeps a line every week; the cell
  // clips whatever the drag slides past its edges.
  const weekLines: CSSProperties = {
    backgroundImage: `repeating-linear-gradient(to right, transparent 0, transparent calc(100% / ${weeks} - 1px), rgb(226 232 240) calc(100% / ${weeks} - 1px), rgb(226 232 240) calc(100% / ${weeks}))`,
    overflow: "hidden",
  };
  const todayAt = (slides: boolean) =>
    todayShown ? (
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 z-[1] border-l border-dashed border-sdc-navy motion-timeline-move"
        style={{ left: `${todayPct}%` }}
        data-tl-pan={slides ? "" : undefined}
      />
    ) : null;
  const todayLine = todayAt(true);
  // The "Today" tag sits centred on the line, but never past the track's edge (it was cut to
  // "day" when today fell at the very start of the weeks).
  const todayTagShift = todayPct < 5 ? "0%" : todayPct > 95 ? "-100%" : "-50%";
  // Zoom keeps "today" a third of the way in when it was already there.
  const zoomTo = (n: number) => {
    if (offset === -pastWeeks(weeks)) setOffset(-pastWeeks(n));
    setWeeks(n);
  };

  // ── Drag to pan ─────────────────────────────────────────────────────────────────
  // Press anywhere on the timeline and drag: the weeks and rows follow the pointer (below). A
  // press that doesn't move is still a click (a dot, a PO, an arrow); one that did move swallows
  // the click that follows, so letting go over a dot doesn't also open it. No wheel / trackpad panning: wheel handling belongs to
  // ScrollHandoff alone (tests/scroll-handoff.test.ts), and drag plus ◂ ▸ cover it.
  // Up and down as well (2026-12-04, by request): the drag scrolls the rows with the pointer.
  // The glide (2026-12-04, by request, in place of a week's jump at a time): on letting go, the
  // weeks ease (220ms) to the nearest whole week and, after a drag that moved up or down, the
  // rows to the nearest row's top. Reduced motion: no easing, straight there.
  //
  // Smooth, and still true (2026-12-04): a pointer move only notes where the pointer is. Once a
  // frame, the drawing slides by the part of a week the drag is into: each layer marked
  // data-tl-pan (the marks, Today lines, header labels) and each week-line background
  // (data-tl-bg), moved one by one (a CSS variable on the section restyled every element inside
  // it, ~60ms a frame). Each time the drag passes half a week, the weeks themselves move by one,
  // a single re-render, and the slide takes a week off in that same paint, so nothing jumps and a
  // PO coming into view lands at its real date then (by request: sliding alone left POs in
  // Earlier and Later until letting go). The same re-renders as the old week-at-a-time drag.
  const trackRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    x: number;
    y: number;
    top: number;
    dx: number;
    dy: number;
    moved: boolean;
    vertical: boolean;
    /** The weeks shown when it started, and the slide then (a press mid-glide). */
    startOffset: number;
    startPan: number;
    /** Whole weeks moved so far in this drag: rendered once their re-render is in. */
    weeks: number;
  } | null>(null);
  const frame = useRef<number | null>(null);
  const pan = useRef(0);
  // Run in the paint the weeks move (the layout effect below): the slide to match them.
  const afterMove = useRef<(() => void) | null>(null);
  const swallowClick = useRef(false);
  // Dragging or gliding: an attribute on the section (the grabbing cursor, and no CSS easing on
  // the marks meanwhile), set on the element itself so neither re-renders the timeline.
  const setPanning = (on: boolean) => sectionRef.current?.toggleAttribute("data-timeline-panning", on);
  const weekPx = () => (trackRef.current?.clientWidth ?? 600) / weeks;
  const layers = useRef<{ pan: HTMLElement[]; bg: HTMLElement[] }>({ pan: [], bg: [] });
  const collectLayers = () => {
    const sec = sectionRef.current;
    layers.current = sec
      ? { pan: [...sec.querySelectorAll<HTMLElement>("[data-tl-pan]")], bg: [...sec.querySelectorAll<HTMLElement>("[data-tl-bg]")] }
      : { pan: [], bg: [] };
  };
  const setPan = (px: number) => {
    pan.current = px;
    const t = px ? `${px}px 0` : "";
    for (const el of layers.current.pan) el.style.translate = t;
    for (const el of layers.current.bg) el.style.backgroundPosition = t;
  };
  const stopFrame = () => {
    if (frame.current != null) cancelAnimationFrame(frame.current);
    frame.current = null;
  };
  useEffect(() => () => stopFrame(), []);
  useLayoutEffect(() => {
    const run = afterMove.current;
    if (!run) return;
    afterMove.current = null;
    run();
  }, [offset]);
  // Move the weeks to `weeksMoved` from where the drag started; `then` in that same paint.
  const moveWeeks = (d: NonNullable<typeof drag.current>, weeksMoved: number, then: () => void) => {
    afterMove.current = () => {
      d.weeks = weeksMoved;
      collectLayers();
      then();
    };
    setOffset(d.startOffset - weeksMoved);
  };
  // Where the drawing is, in px from where it started, and the slide that shows it now.
  const rawPx = (d: NonNullable<typeof drag.current>) => d.startPan + d.dx;
  const showDrag = (d: NonNullable<typeof drag.current>) => {
    setPan(rawPx(d) - d.weeks * weekPx());
    if (scrollRef.current) scrollRef.current.scrollTop = d.top - d.dy;
  };
  const glideOut = (d: NonNullable<typeof drag.current>) => {
    const raw = rawPx(d);
    const final = Math.round(raw / weekPx());
    const fromPx = raw - d.weeks * weekPx();
    const toPx = (final - d.weeks) * weekPx();
    const box = scrollRef.current;
    const top0 = box?.scrollTop ?? 0;
    const top1 = d.vertical && box ? nearestRowTop(box) : top0;
    const finish = () => {
      if (box) box.scrollTop = top1;
      if (final !== d.weeks)
        moveWeeks(d, final, () => {
          setPan(0);
          // A frame on, the marks' CSS easing back (it would otherwise ease this very move).
          requestAnimationFrame(() => setPanning(false));
        });
      else {
        setPan(0);
        setPanning(false);
      }
    };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPan(toPx);
      finish();
      return;
    }
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.max(0, Math.min(1, (t - t0) / 220));
      const e = 1 - Math.pow(1 - k, 3);
      setPan(fromPx + (toPx - fromPx) * e);
      if (box) box.scrollTop = top0 + (top1 - top0) * e;
      if (k < 1) frame.current = requestAnimationFrame(step);
      else {
        frame.current = null;
        finish();
      }
    };
    frame.current = requestAnimationFrame(step);
  };
  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("[data-no-pan]")) return;
    // A press mid-glide picks the drawing up where it is.
    stopFrame();
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      top: scrollRef.current?.scrollTop ?? 0,
      dx: 0,
      dy: 0,
      moved: false,
      vertical: false,
      startOffset: offset,
      startPan: pan.current,
      weeks: 0,
    };
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    d.dx = e.clientX - d.x;
    d.dy = e.clientY - d.y;
    if (!d.moved && Math.abs(d.dx) < 5 && Math.abs(d.dy) < 5) return;
    if (!d.moved) {
      d.moved = true;
      collectLayers();
      setPanning(true);
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (Math.abs(d.dy) >= 5) d.vertical = true;
    if (frame.current != null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (drag.current !== d) return;
      // Past half a week: the weeks move (one re-render), the slide catching up in that paint.
      const k = Math.round(rawPx(d) / weekPx());
      if (k !== d.weeks && !afterMove.current) moveWeeks(d, k, () => showDrag(d));
      showDrag(d);
    });
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    stopFrame();
    if (!d) return;
    if (!d.moved) {
      // A press that stopped a glide part-way and let go without moving: finish the glide from
      // there, or the drawing is left between weeks and hover stays off. The click goes through.
      if (d.startPan) glideOut(d);
      return;
    }
    swallowClick.current = true;
    showDrag(d);
    // A move of the weeks still on its way: glide once it's in.
    if (afterMove.current) {
      const pending = afterMove.current;
      afterMove.current = () => {
        pending();
        glideOut(d);
      };
    } else glideOut(d);
  };
  // Hover picks a PO out by re-rendering the timeline: not while it is dragged or gliding, when
  // rows pass under the pointer every frame (each re-render stalled the glide, 2026-12-04).
  const hoverOn = (po: string | null) => {
    if (drag.current?.moved || frame.current != null || pan.current || afterMove.current) return;
    setHoverPo(po);
  };
  const onClickCapture = (e: MouseEvent<HTMLElement>) => {
    if (!swallowClick.current) return;
    swallowClick.current = false;
    e.stopPropagation();
    e.preventDefault();
  };

  const sideCell = "border-x border-sdc-border-soft bg-slate-50/60";
  const toggle = (key: string) =>
    setCollapsed((s) => {
      const next = new Set(s);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const poInOrder = (a: TimelinePo, b: TimelinePo) => timelinePoOrder(poOrder, a.dates, b.dates);

  // ── Reach the bottom of the window ──────────────────────────────────────────────
  // The timeline takes the height from where it starts down to the bottom of the window
  // (with the page scrolled to the top), less a small margin, and its rows scroll inside
  // under a sticky week header. Whatever follows it on the page (the Scheduler note, the
  // Experimental badge, the page's bottom padding) sits below, a short scroll away: taking
  // that off as well left the timeline too short to be useful (2026-11-13, by request).
  // Measured in screen px and converted to the section's own CSS px, because the app's
  // zoom makes the two differ. Never under MIN_FILL px.
  const sectionRef = useRef<HTMLElement>(null);
  // Down to the window's bottom less the page's own padding, so the page does not scroll
  // (2026-11-16: nothing sits under the timeline any more, the note and badge moved up).
  const fillHeight = useFillHeight(sectionRef, true, true);

  // The landing's scroll and light, once per landing. Not before the height above is in: until
  // then the rows' box is as tall as the rows and can't scroll, so a scroll would be lost.
  // The light is the app's "here it is" yellow blink (.motion-locate, globals.css; was the
  // thin .motion-flash outline until 2026-11-30, too easy to miss), on the landing's own row
  // (the PO when there is one, else the group, not both: the tint would double), put on the
  // element itself and taken off when it has played: no render.
  const scrolledFor = useRef(0);
  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box || !focus || landed !== focus.seq || scrolledFor.current === focus.seq || fillHeight == null) return;
    const group = box.querySelector(`[data-timeline-group="${CSS.escape(focus.key)}"]`);
    const po = focus.po ? box.querySelector(`[data-timeline-po="${CSS.escape(`${focus.key}::${focus.po}`)}"]`) : null;
    const el = po ?? group;
    if (!el) return;
    scrolledFor.current = focus.seq;
    // A third of the way down the box (under the sticky week header), not the page.
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
    box.scrollTop += top - box.clientHeight / 3;
    // An attribute, not a class: a hover re-renders the row's className (see globals.css).
    el.setAttribute("data-motion-locate", "");
    el.addEventListener("animationend", () => el.removeAttribute("data-motion-locate"), { once: true });
  }, [focus, landed, fillHeight]);

  const atToday = offset === -pastWeeks(weeks);
  const fit = fitWeeks(allDates(rows), asOf);
  const atFit = fit.weeks === weeks && fit.offset === offset;
  const stillToArrive = rows.reduce((s, r) => s + r.pos.reduce((a, p) => a + p.money.notReceived, 0), 0);
  const ctl = `${TOOLBAR_BTN_COMPACT} !h-7 !px-2`;

  return (
    <section
      ref={sectionRef}
      className={card("flex flex-col p-0 overflow-hidden select-none cursor-grab data-[timeline-panning]:cursor-grabbing")}
      style={{ height: fillHeight ?? undefined }}
      aria-label="Timeline"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClickCapture={onClickCapture}
      onMouseLeave={() => setHoverPo(null)}
    >
      {/* Controls: rows on the left, zoom and pan on the right. Not a drag handle. */}
      <div data-no-pan className="flex cursor-default flex-wrap items-center gap-2 border-b border-sdc-border bg-white px-3 py-2 text-note text-sdc-gray-600">
        <span className="font-semibold" title="One group per project (or supplier), one row per PO still to arrive">
          {rows.length} {rows.length === 1 ? "group" : "groups"} · {rows.reduce((n, r) => n + r.pos.length, 0)} POs
        </span>
        <span className="tabular-nums" title="Value not yet received on the POs shown, at PO price">
          · <span className="font-semibold text-sdc-navy">{usd(stillToArrive)}</span> still to arrive
        </span>
        {controls && (
          <>
            <span aria-hidden className="hidden h-6 w-px bg-sdc-border sm:block" />
            <span className="flex flex-wrap items-center gap-x-4 gap-y-2">{controls}</span>
          </>
        )}
        {notice && (
          <span role="status" className="basis-full text-note text-sdc-gray-600 xl:basis-auto">
            {notice}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1" role="group" aria-label="Move the weeks shown">
          <button type="button" onClick={() => setOffset((o) => o - Math.max(1, Math.floor(weeks / 4)))} title="Earlier weeks (or drag the timeline to the right)" aria-label="Earlier weeks" className={`${ctl} ${TOOLBAR_BTN_NEUTRAL}`}>
            ◂
          </button>
          <button
            type="button"
            onClick={() => setOffset(-pastWeeks(weeks))}
            disabled={atToday}
            title={atToday ? "Already showing today, with the recent past on the left" : "Back to today, with the recent past on the left"}
            className={`${ctl} ${TOOLBAR_BTN_NEUTRAL} disabled:opacity-50`}
          >
            Today
          </button>
          <button type="button" onClick={() => setOffset((o) => o + Math.max(1, Math.floor(weeks / 4)))} title="Later weeks (or drag the timeline to the left)" aria-label="Later weeks" className={`${ctl} ${TOOLBAR_BTN_NEUTRAL}`}>
            ▸
          </button>
          <button
            type="button"
            onClick={() => {
              setWeeks(fit.weeks);
              setOffset(fit.offset);
            }}
            disabled={atFit}
            title={
              atFit
                ? "Already showing every PO shown at its dates (as far as 26 weeks reach)"
                : "Fit the weeks to the POs shown: from the earliest expected or required date to the latest, today included, up to 26 weeks"
            }
            className={`${ctl} ${TOOLBAR_BTN_NEUTRAL} disabled:opacity-50`}
          >
            Fit
          </button>
          <span className="ml-1 tabular-nums text-sdc-gray-400" title="The weeks shown">
            {md(start)} – {md(end)}
          </span>
        </span>
        <span className="flex items-center gap-1" role="group" aria-label="Weeks shown">
          {TIMELINE_ZOOMS.map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={weeks === n}
              onClick={() => zoomTo(n)}
              title={`Show ${n} weeks`}
              className={`${ctl} ${weeks === n ? TOOLBAR_BTN_ACTIVE : TOOLBAR_BTN_NEUTRAL}`}
            >
              {n}w
            </button>
          ))}
        </span>
        <button
          type="button"
          aria-pressed={showKey}
          onClick={() => setShowKey((v) => !v)}
          title="What the circles (expected date), diamonds (required date) and lines mean, and how to move around"
          className={`${ctl} ${showKey ? TOOLBAR_BTN_ACTIVE : TOOLBAR_BTN_NEUTRAL}`}
        >
          Key
        </button>
      </div>

      {/* Below the controls: the weeks and rows (scrolling under a sticky header), then the key. */}
      <div className="relative flex min-h-0 flex-1">
        <div ref={scrollRef} className="min-w-0 flex-1 overflow-y-auto styled-scrollbar">
      {/* Header: months, then the week each column starts. */}
      <div className="sticky top-0 z-[5] grid border-b border-sdc-border bg-slate-100 text-note text-sdc-gray-600" style={{ gridTemplateColumns: grid }}>
        <span className="self-center px-3 text-label text-sdc-gray-400" title="Drag the timeline sideways to move through the weeks">
          Weeks of
        </span>
        <span
          className={`self-center text-center font-bold ${start <= asOf ? "text-red-700" : "text-sdc-gray-600"}`}
          title={`Expected before ${md(start)}${start <= asOf ? ", so late, and still not here. Drag right or press ◂ to see their dates" : ""}`}
        >
          Earlier
        </span>
        {/* Three tiers so nothing overlaps: month, the day each week starts, Today. The labels and
            Today ride a layer that slides with a drag (data-tl-pan); they reach a span either side. */}
        <div ref={trackRef} className="relative h-[3.25rem] overflow-hidden" data-tl-bg="" style={weekLines}>
          <div className="absolute inset-0" data-tl-pan="">
            {labelStarts.map((w, j) => {
              const i = j - weeks;
              return i === 0 || w.slice(8, 10) <= "07" ? (
                <span key={`m${w}`} className="absolute top-1 whitespace-nowrap font-semibold text-sdc-navy" style={{ left: `calc(${(i / weeks) * 100}% + 4px)` }}>
                  {MONTHS[Number(w.slice(5, 7)) - 1]}
                  {w.slice(5, 7) === "01" || i === 0 ? ` '${w.slice(2, 4)}` : ""}
                </span>
              ) : null;
            })}
            {labelStarts.map((w, j) => {
              const i = j - weeks;
              return ((i % labelEvery) + labelEvery) % labelEvery === 0 ? (
                <span
                  key={w}
                  className="absolute top-[1.15rem] text-label text-sdc-gray-400"
                  style={{ left: `calc(${(i / weeks) * 100}% + 4px)` }}
                  title={`Week of ${md(w)} to ${md(addDays(w, 6))}`}
                >
                  {Number(w.slice(8, 10))}
                </span>
              ) : null;
            })}
            {todayAt(false)}
            {todayShown && (
              <span
                className="absolute bottom-0.5 z-[1] rounded bg-sdc-navy px-1 text-micro font-bold text-white"
                style={{ left: `${todayPct}%`, transform: `translateX(${todayTagShift})` }}
                title={`Today, ${md(asOf)}`}
              >
                Today
              </span>
            )}
          </div>
        </div>
        <span className="self-center text-center font-semibold" title={`Expected after ${md(end)}, or no date (hollow)`}>
          Later
        </span>
      </div>

      {rows.length === 0 && <p className="px-4 py-8 text-center text-sm text-sdc-gray-400">{emptyText}</p>}
      {rows.map((r) => {
        const open = !collapsed.has(r.key);
        const groupLabel = (
          <button
            type="button"
            onClick={() => toggle(r.key)}
            aria-expanded={open}
            title={`${r.title}. Click the arrow to ${open ? "collapse to one row of dots" : "show each PO's row"}`}
            className="flex min-w-0 items-start gap-1.5 px-3 py-1.5 text-left leading-tight"
          >
            <span aria-hidden className="mt-0.5 w-3 shrink-0 text-sdc-gray-400">{open ? "▾" : "▸"}</span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-bold text-sdc-navy">{r.label}</span>
              <span className="truncate text-label text-sdc-gray-400">{r.sublabel}</span>
            </span>
          </button>
        );

        // Split by assembly (2026-12-04): the project's POs in its BOM tree, the group heading
        // saying where the job is and where these POs take it.
        const tg = open ? treeByKey?.get(r.key) : undefined;
        if (tg) {
          const { nodes, now, reach } = tg;
          const drawNode = (n: AsmNode, depth: number): ReactNode => {
            const fk = `${r.key}::${n.path.join("\u0000")}`;
            const nodeOpen = treeAll !== treeToggled.has(fk);
            return (
              <Fragment key={fk}>
                <TreeHead
                  node={n}
                  depth={depth}
                  open={nodeOpen}
                  onToggle={() => toggleTree(fk)}
                  slot={slot}
                  grid={grid}
                  weekLines={weekLines}
                  todayLine={todayLine}
                  sideCell={sideCell}
                  onHover={hoverOn}
                />
                {nodeOpen &&
                  [...n.pos].sort(poInOrder).map((p) => {
                    const poKey = `${r.key}::${p.row.poNumber}`;
                    const poOpen = openPos.has(poKey);
                    const hover = hoverPo == null ? null : hoverPo === p.row.poNumber;
                    return (
                      <Fragment key={`po:${p.row.poNumber}`}>
                        <PoRow
                          mark={poKey}
                          p={p}
                          asOf={asOf}
                          slot={slot}
                          grid={grid}
                          weekLines={weekLines}
                          todayLine={todayLine}
                          sideCell={sideCell}
                          dotsBy={dotsBy}
                          requiredState={requiredState}
                          onOpenPo={onOpenPo}
                          hover={hover}
                          onHover={hoverOn}
                          depth={depth + 1}
                          open={poOpen}
                          onToggle={() => togglePo(poKey)}
                        />
                        {poOpen &&
                          partsOf(p, asOf).map((l) => (
                            <PartRow
                              key={l.lineId}
                              l={l}
                              asOf={asOf}
                              slot={slot}
                              grid={grid}
                              weekLines={weekLines}
                              todayLine={todayLine}
                              sideCell={sideCell}
                              dotsBy={dotsBy}
                              required={requiredByLine.get(l.lineId) ?? null}
                              received={receivedByLine.get(l.lineId) ?? null}
                              hover={hover}
                              onHover={hoverOn}
                              poNumber={p.row.poNumber}
                              depth={depth + 1}
                            />
                          ))}
                      </Fragment>
                    );
                  })}
                {nodeOpen && n.kids.map((k) => drawNode(k, depth + 1))}
              </Fragment>
            );
          };
          return (
            <div key={r.key} data-timeline-group={r.key} className="border-b border-sdc-border last:border-b-0">
              <div className="grid bg-slate-50" style={{ gridTemplateColumns: grid }} onMouseEnter={() => hoverOn(null)}>
                {groupLabel}
                <div className={sideCell} />
                <div className="relative" data-tl-bg="" style={weekLines}>
                  {todayLine}
                  {now != null && (
                    <span
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded bg-white/85 px-1 text-label tabular-nums text-sdc-gray-600"
                      title="The job's readiness now, and once the POs below have arrived."
                    >
                      Ready <span className="font-semibold text-sdc-navy">{now}%</span>
                      {reach != null && reach > now && (
                        <>
                          {" → "}
                          <span className="font-semibold text-sdc-navy">{reach}%</span>
                        </>
                      )}
                    </span>
                  )}
                </div>
                <div className={sideCell} />
              </div>
              {nodes.map((n) => drawNode(n, 0))}
            </div>
          );
        }

        if (open) {
          return (
            <div key={r.key} data-timeline-group={r.key} className="border-b border-sdc-border last:border-b-0">
              <div className="grid bg-slate-50" style={{ gridTemplateColumns: grid }} onMouseEnter={() => hoverOn(null)}>
                {groupLabel}
                <div className={sideCell} />
                <div className="relative" data-tl-bg="" style={weekLines}>
                  {todayLine}
                </div>
                <div className={sideCell} />
              </div>
              {subgroupsOf([...r.pos].sort(poInOrder), subgroups).map((g) => (
                <Fragment key={`g:${g.key}`}>
                  {g.key != null && (
                    <div className="grid border-t border-sdc-border-soft/60 bg-white" style={{ gridTemplateColumns: grid }} onMouseEnter={() => hoverOn(null)}>
                      <span className="truncate py-1 pl-7 pr-2 text-label font-semibold text-sdc-gray-600" title={`${g.key}: ${g.pos.length} ${g.pos.length === 1 ? "PO" : "POs"} still to arrive`}>
                        {g.key}
                        <span className="font-normal text-sdc-gray-400"> · {g.pos.length} {g.pos.length === 1 ? "PO" : "POs"}</span>
                      </span>
                      <div className={sideCell} />
                      <div className="relative" data-tl-bg="" style={weekLines}>
                        {todayLine}
                      </div>
                      <div className={sideCell} />
                    </div>
                  )}
                  {g.pos.map((p) => {
                    const poKey = `${r.key}::${p.row.poNumber}`;
                    const poOpen = openPos.has(poKey);
                    const hover = hoverPo == null ? null : hoverPo === p.row.poNumber;
                    return (
                      <Fragment key={p.row.poNumber}>
                        <PoRow
                          mark={poKey}
                          p={p}
                          asOf={asOf}
                          slot={slot}
                          grid={grid}
                          weekLines={weekLines}
                          todayLine={todayLine}
                          sideCell={sideCell}
                          dotsBy={dotsBy}
                          requiredState={requiredState}
                          onOpenPo={onOpenPo}
                          hover={hover}
                          onHover={hoverOn}
                          indent={g.key != null}
                          open={poOpen}
                          onToggle={() => togglePo(poKey)}
                        />
                        {poOpen &&
                          partsOf(p, asOf).map((l) => (
                            <PartRow
                              key={l.lineId}
                              l={l}
                              asOf={asOf}
                              slot={slot}
                              grid={grid}
                              weekLines={weekLines}
                              todayLine={todayLine}
                              sideCell={sideCell}
                              dotsBy={dotsBy}
                              required={requiredByLine.get(l.lineId) ?? null}
                              received={receivedByLine.get(l.lineId) ?? null}
                              hover={hover}
                              onHover={hoverOn}
                              poNumber={p.row.poNumber}
                              indent={g.key != null}
                            />
                          ))}
                      </Fragment>
                    );
                  })}
                </Fragment>
              ))}
            </div>
          );
        }

        // Collapsed: one row of dots, stacked where they would overlap, as before.
        const late = r.pos.filter((p) => slot(p.dates.expected).lane === "late");
        const later = r.pos.filter((p) => ["later", "none"].includes(slot(p.dates.expected).lane));
        const onTrack = r.pos.filter((p) => slot(p.dates.expected).lane === "track");
        const slots = onTrack.map((p) => slot(p.dates.expected).pct);
        const lines = stackLines(slots, GAP_PCT);
        const trackLines = onTrack.length ? Math.max(...lines) + 1 : 1;
        const sideLines = Math.ceil(Math.max(late.length, later.length) / SIDE_PER_LINE) || 1;
        const height = Math.max(trackLines, sideLines) * LINE + 12;
        const side = (pos: TimelinePo[]) => (
          <div className={`flex flex-wrap content-start justify-center gap-[5px] px-1 py-[5px] ${sideCell}`}>
            {pos.map((p) => (
              <Dot key={p.row.poNumber} p={p} today={asOf} by={dotsBy} state={requiredState} onOpen={onOpenPo} />
            ))}
          </div>
        );
        return (
          <div
            key={r.key}
            data-timeline-group={r.key}
            className="grid border-b border-sdc-border last:border-b-0"
            style={{ gridTemplateColumns: grid }}
            onMouseEnter={() => hoverOn(null)}
          >
            {groupLabel}
            {side(late)}
            <div className="relative" data-tl-bg="" style={{ ...weekLines, height }}>
              {todayLine}
              <div className="absolute inset-0" data-tl-pan="">
              {onTrack.map((p, i) => (
                <Dot
                  key={p.row.poNumber}
                  p={p}
                  today={asOf}
                  by={dotsBy}
                  state={requiredState}
                  onOpen={onOpenPo}
                  style={{ position: "absolute", left: `${slots[i]}%`, top: 6 + lines[i] * LINE, transform: "translateX(-50%)" }}
                />
              ))}
              </div>
            </div>
            {side(later)}
          </div>
        );
      })}

        </div>

        {/* The key, over the right of the rows while "Key" is on (it took 190px of the
            weeks' width all the time); on when the tab opens. Not a drag handle. */}
        {showKey && (
        <aside
          data-no-pan
          aria-label="Key"
          className="absolute inset-y-0 right-0 z-[6] flex w-52 cursor-default flex-col gap-4 overflow-y-auto border-l border-sdc-border bg-white px-3 py-3 text-note text-sdc-gray-600 shadow-lg"
        >
          {/* The two shapes first, labelled where they sit on a row (2026-11-20, by request:
              the key listed colours, and which shape was which date was easy to miss). */}
          <KeyGroup title="Each PO row" tip="A PO row runs from the date it is expected (circle) to the date the BOM requires it (diamond)">
            {/* Drawn as on a real row: this one is red, so it is expected after it's required
                and the diamond is the left end. */}
            <div className="flex flex-col gap-1" title="Diamond: required date. Circle: expected date. This one arrives after it's required, so the line is red">
              <span aria-hidden className="mx-1 flex h-3 items-center">
                <span className="h-2 w-2 shrink-0 rotate-45 border-2 border-red-600 bg-white" />
                <span className="h-0.5 flex-1 bg-red-600" />
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-sdc-blue" />
              </span>
              <span className="flex justify-between gap-2 font-semibold text-sdc-navy">
                <span>Required date</span>
                <span className="text-right">Expected date</span>
              </span>
            </div>
            <span className="inline-flex items-center gap-1.5" title="When Total ETO expects the PO's next part still to arrive">
              <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-sdc-blue" />
              Circle: expected date
            </span>
            <span className="inline-flex items-center gap-1.5" title="When the job's BOM requires that same part">
              <span aria-hidden className="ml-px mr-px inline-block h-2 w-2 shrink-0 rotate-45 border-2 border-sdc-gray-600 bg-white" />
              Diamond: required date
            </span>
            <span className="text-sdc-gray-400">Diamond left of the circle: it arrives after it&apos;s required</span>
          </KeyGroup>
          <KeyGroup title="Circle colour" tip={dotsBy === "status" ? "Coloured by where the PO stands" : "Coloured like the line: does it arrive by the BOM's required date?"}>
            {dotsBy === "status" ? (
              <>
                <Legend cls="bg-sdc-red" label="Late" tip="Expected before today and not here" />
                <Legend cls="bg-sdc-yellow" label="Partly received" tip="Some of the order has arrived" />
                <Legend cls="bg-sdc-blue" label="On schedule" tip="Nothing here yet, and not late" />
              </>
            ) : (
              <>
                <Legend cls="bg-green-600" label="Arrives in time" tip="Expected on or before the BOM's required date" />
                <Legend cls="bg-red-600" label="Arrives after it's required" tip="Expected after the BOM's required date" />
                <Legend cls="bg-sdc-gray-400" label="No required date" tip="Not on the job's BOM" />
              </>
            )}
            <Legend cls="border border-sdc-gray-400 bg-white" label="No expected date" tip="Total ETO has no expected date for it (in Later)" />
          </KeyGroup>
          <KeyGroup title="Lines" tip="Each PO row runs from when it's expected (the circle) to the BOM's required date (the diamond)">
            <span className="inline-flex items-center gap-1.5" title="Expected on or before the BOM's required date">
              <span aria-hidden className="inline-block h-0.5 w-4 shrink-0 bg-green-600" />
              Arrives in time
            </span>
            <span className="inline-flex items-center gap-1.5" title="Expected after the BOM's required date">
              <span aria-hidden className="inline-block h-0.5 w-4 shrink-0 bg-red-600" />
              Arrives after it&apos;s required
            </span>
            <span className="inline-flex items-center gap-1.5" title="A late PO: from when it was expected to today, and still not here">
              <span aria-hidden className="inline-block h-0 w-4 shrink-0 border-t-2 border-dashed border-red-600/70" />
              Late, still not received
            </span>
            <span className="inline-flex items-center gap-1.5" title="When part of the order last arrived, from Total ETO's receiver log">
              <span aria-hidden className="ml-1.5 mr-1.5 inline-block h-3.5 w-[3px] shrink-0 rounded-sm bg-sdc-green" />
              Last received
            </span>
            {requiredState !== "ok" && (
              <span className={requiredState === "failed" ? "text-sdc-red-text" : "text-sdc-gray-400"}>
                {requiredState === "loading" ? "Loading required dates…" : "Required dates couldn't be read from Total ETO"}
              </span>
            )}
          </KeyGroup>
          {assemblyTree && (
            <KeyGroup title="Section and assembly rows" tip="With Split by assembly on.">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden className="inline-block h-1 w-6 shrink-0 rounded-full bg-sdc-navy/35" />
                Folded: the dates of the POs below it
              </span>
            </KeyGroup>
          )}
          <KeyGroup title="Using it" tip="How to move around the timeline">
            <span>Drag to move through the weeks and up or down the rows</span>
            <span>Fit shows every PO at its dates again</span>
            <span>Hover a PO to pick it out</span>
            <span>Click a PO&apos;s row to show its parts, one row each</span>
            <span>Click a circle or PO number to open the PO</span>
          </KeyGroup>
        </aside>
        )}
      </div>
    </section>
  );
}

/**
 * The scroll position that puts the row nearest the current one at the top, under the sticky week
 * header (the vertical glide, 2026-12-04): a group's heading, an assembly tree's heading or a PO
 * row. Measured on screen and
 * scaled to CSS px (the app's zoom makes them differ), clamped to what the box can scroll.
 */
function nearestRowTop(box: HTMLElement): number {
  const scale = box.getBoundingClientRect().height / (box.offsetHeight || 1) || 1;
  const header = box.querySelector<HTMLElement>(":scope > .sticky");
  const headerH = header ? header.offsetHeight : 0;
  const boxTop = box.getBoundingClientRect().top;
  let best = box.scrollTop;
  let bestGap = Infinity;
  for (const el of box.querySelectorAll<HTMLElement>("[data-timeline-group], [data-timeline-head], [data-timeline-po]")) {
    const top = (el.getBoundingClientRect().top - boxTop) / scale + box.scrollTop - headerH;
    const gap = Math.abs(top - box.scrollTop);
    if (gap < bestGap) {
      best = top;
      bestGap = gap;
    }
  }
  return Math.max(0, Math.min(box.scrollHeight - box.clientHeight, best));
}

// Where a row's marks go across Earlier, the track and Later: the dot (expected), the diamond
// (required), the green tick (received), the expected-to-required line and a late row's wait.
// Shared by PO rows and their part rows. The Earlier and Later columns squeeze any number of
// weeks into one, so marks sharing one are spread across it in the order of their real dates,
// earliest on the left. No expected date sorts last.
type Placed = {
  xE: string | null;
  xQ: string | null;
  xR: string | null;
  v: { onTime: boolean; days: number } | null;
  left: string | null;
  right: string | null;
  waitFrom: string | null;
  waitTo: string | null;
};
function placeMarks(
  d: { expected: string | null; required: string | null; received: string | null; outstanding: boolean },
  slot: (day: string | null) => TimelineSlot,
  asOf: string,
): Placed {
  const e = d.outstanding ? slot(d.expected) : null;
  const q = d.outstanding && d.required ? slot(d.required) : null;
  const r = d.received ? slot(d.received) : null;
  const eSlot: TimelineSlot | null = e ? (e.lane === "none" ? { lane: "later", pct: 0 } : e) : null;
  const marks = [
    ...(eSlot ? [{ k: "e", s: eSlot, d: d.expected ?? "9999-12-31" }] : []),
    ...(q && d.required ? [{ k: "q", s: q, d: d.required }] : []),
    ...(r && d.received ? [{ k: "r", s: r, d: d.received }] : []),
  ];
  const frac: Record<string, number> = {};
  for (const lane of ["late", "later"]) {
    const inLane = marks.filter((m) => m.s.lane === lane).sort((a, b) => a.d.localeCompare(b.d));
    inLane.forEach((m, i) => (frac[m.k] = (i + 1) / (inLane.length + 1)));
  }
  const xE = eSlot ? xOf(eSlot, frac.e ?? 0.5) : null;
  const xQ = q ? xOf(q, frac.q ?? 0.5) : null;
  const xR = r ? xOf(r, frac.r ?? 0.5) : null;
  const v = d.outstanding ? vsRequired(d.expected, d.required) : null;
  const [left, right] = v && xE && xQ ? (v.onTime ? [xE, xQ] : [xQ, xE]) : [null, null];
  // A late row's wait: from its expected date to today (today's own spot, wherever the weeks are).
  const late = d.outstanding && !!d.expected && d.expected < asOf;
  return { xE, xQ, xR, v, left, right, waitFrom: late ? xE : null, waitTo: late ? xOf(slot(asOf), 0.5) : null };
}

// The marks on one row, minus the dot (PO rows and part rows draw their own).
function RowMarks({ m, expected, asOf, received, receivedTip, requiredTip, hover }: {
  m: Placed;
  expected: string | null;
  asOf: string;
  received: string | null;
  receivedTip: string;
  requiredTip: string;
  hover: boolean | null;
}) {
  const lineColor = m.v ? (m.v.onTime ? "bg-green-600/70" : "bg-red-600/70") : "";
  const mark = m.v ? (m.v.onTime ? "border-green-600" : "border-red-600") : "border-sdc-gray-600";
  return (
    <>
      {/* Still not received: a dashed red line from when it was expected to today, just under
          the row's middle so it doesn't sit on the expected-to-required line. */}
      {m.waitFrom && (
        <span
          title={`Expected ${fmtDate(expected)} and still not received: ${days(daysBetween(expected as string, asOf))} so far`}
          className="pointer-events-auto absolute top-[calc(50%+4px)] h-0 border-t-2 border-dashed border-red-600/70 motion-timeline-move"
          style={{ left: m.waitFrom, width: `calc((${m.waitTo}) - (${m.waitFrom}))` }}
        />
      )}
      {m.xR && (
        <span
          title={`${receivedTip} ${fmtDate(received)}`}
          className="pointer-events-auto absolute top-1/2 z-[3] h-[18px] w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-sm bg-sdc-green motion-timeline-move"
          style={{ left: m.xR }}
        />
      )}
      {m.v && m.left && m.right && (
        <span aria-hidden className={`absolute top-1/2 -translate-y-1/2 motion-timeline-move ${hover ? "h-1" : "h-0.5"} ${lineColor}`} style={{ left: m.left, width: `calc((${m.right}) - (${m.left}))` }} />
      )}
      {m.xQ && (
        <span
          title={requiredTip}
          className={`pointer-events-auto absolute top-1/2 z-[2] h-2 w-2 -translate-x-1/2 -translate-y-1/2 rotate-45 border-2 bg-white motion-timeline-move ${mark}`}
          style={{ left: m.xQ }}
        />
      )}
    </>
  );
}

// One PO: its label, then a box across Earlier, the track and Later holding its marks. A click
// on the row (or its ▸) opens it into one row per part line (PartRow); the PO number opens the
// PO panel, as on the cards.
function PoRow({
  mark,
  p,
  asOf,
  slot,
  grid,
  weekLines,
  todayLine,
  sideCell,
  dotsBy,
  requiredState,
  onOpenPo,
  hover,
  onHover,
  indent,
  depth,
  open,
  onToggle,
}: {
  /** `group::po`, so a landing can find (and light) this row. */
  mark: string;
  /** Under a supplier heading: one step further in. */
  indent?: boolean;
  /** Levels under the assembly tree's headings, in place of `indent`. */
  depth?: number;
  p: TimelinePo;
  asOf: string;
  slot: (day: string | null) => TimelineSlot;
  grid: string;
  weekLines: CSSProperties;
  todayLine: ReactNode;
  sideCell: string;
  dotsBy: DotsBy;
  requiredState: RequiredState;
  onOpenPo: (r: OpenPoRow, jobId?: string) => void;
  /** True: this PO is under the pointer (on this row or another). False: another PO is. Null: none. */
  hover: boolean | null;
  onHover: (po: string | null) => void;
  /** Its part rows are showing. */
  open: boolean;
  onToggle: () => void;
}) {
  const { expected, required } = p.dates;
  const m = placeMarks({ expected, required, received: p.received ?? null, outstanding: true }, slot, asOf);
  // The question the timeline is for, beside the PO (2026-11-30): when it arrives after the
  // BOM needs it, by how many days, as its red line says. Otherwise how late it is, or how soon.
  const after = requiredState === "ok" ? vsRequired(expected, required) : null;
  const due =
    after && !after.onTime && after.days > 0 ? { text: `${after.days}d past needed`, cls: "font-semibold text-red-700" } : dueText(expected, asOf);
  return (
    <div
      data-timeline-po={mark}
      className={`grid border-t border-sdc-border-soft/60 motion-timeline-move ${hover ? "bg-sdc-blue-light/60" : hover === false ? "opacity-35" : ""}`}
      style={{ gridTemplateColumns: grid, height: PO_ROW }}
      onMouseEnter={() => onHover(p.row.poNumber)}
    >
      {/* A div, not a button: it holds two (the ▸ and the PO number). */}
      <div
        onClick={onToggle}
        title={`${tip(p, asOf, requiredState)}\nClick the row to ${open ? "hide" : "show"} its parts; the PO number opens the PO`}
        className={`flex min-w-0 cursor-pointer items-center gap-2 pr-2 text-left ${depth != null ? "" : indent ? "pl-7" : "pl-4"}`}
        style={{ gridRow: 1, gridColumn: 1, paddingLeft: depth != null ? 16 + depth * TREE_STEP : undefined }}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? `Hide PO ${p.row.poNumber}'s parts` : `Show PO ${p.row.poNumber}'s parts`}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
          className="w-3 shrink-0 text-left text-sdc-gray-400 hover:text-sdc-navy"
        >
          {open ? "▾" : "▸"}
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenPo(p.row, p.jobId);
          }}
          title={`Open PO ${p.row.poNumber}`}
          className="shrink-0 font-mono text-note font-semibold text-sdc-blue underline decoration-dotted underline-offset-2 hover:text-sdc-navy"
        >
          {p.row.poNumber}
        </button>
        {/* Under a supplier heading the supplier is already said; elsewhere it (or the job) is shown. */}
        {!indent && <span className="min-w-0 truncate text-label text-sdc-gray-600">{p.other}</span>}
        {/* What the row is worth reading without a hover: how late (or how soon), and the value
            still to arrive. The hover keeps the full story. */}
        <span className="ml-auto flex shrink-0 items-baseline gap-1.5 text-label tabular-nums">
          <span className={due.cls}>{due.text}</span>
          <span className="text-sdc-gray-400">{usd(p.money.notReceived)}</span>
        </span>
      </div>
      <div className={sideCell} style={{ gridRow: 1, gridColumn: 2 }} />
      <div className="relative" data-tl-bg="" style={{ ...weekLines, gridRow: 1, gridColumn: 3 }}>
        {todayLine}
      </div>
      <div className={sideCell} style={{ gridRow: 1, gridColumn: 4 }} />
      <div className="pointer-events-none relative overflow-hidden" style={{ gridRow: 1, gridColumn: "2 / 5" }}>
        <div className="absolute inset-0" data-tl-pan="">
        <RowMarks
          m={m}
          expected={expected}
          asOf={asOf}
          received={p.received ?? null}
          receivedTip="Last received on this PO:"
          requiredTip={requiredText(p, requiredState)}
          hover={hover}
        />
        {m.xE && (
          <Dot
            p={p}
            today={asOf}
            by={dotsBy}
            state={requiredState}
            onOpen={onOpenPo}
            style={{ position: "absolute", left: m.xE, top: "50%", transform: "translate(-50%, -50%)", pointerEvents: "auto" }}
          />
        )}
        </div>
      </div>
    </div>
  );
}

// ── The timeline by assembly (2026-12-04, by request: the cards' Split by assembly) ─────────
// With the switch on, a project's POs sit in its BOM tree (section, assembly, sub-assembly), as on
// the cards: each heading with its POs and its readiness now → once they arrive, folded to the
// sections to start; a folded heading draws a bar over its POs' dates. The PO rows are the
// timeline's own (expected circle, required diamond), each from its own dates. (A Gantt chaining
// each PO's bar from the one before was tried the same day and taken back, by request: POs are
// too independent to read as a chronology.)

/** One job's tree as the page knows it (OpenPosClient): where each PO goes, and each heading. */
export type AssemblyTree = {
  keysOf: (row: OpenPoRow) => string[];
  pathOf: (key: string) => string[];
  nameOf: (key: string) => string;
  order: (key: string) => number;
  baseOf: (key: string) => ReadinessBase | null;
};
/** What the timeline reads with Split by assembly on: a job's readiness, and its tree. */
export type AssemblyTreeSource = { unitFor: (jobId: string) => ReadinessBase | null; treeFor: (jobId: string) => AssemblyTree | null };

type AsmNode = {
  key: string;
  path: string[];
  name: string;
  /** Its own POs. */
  pos: TimelinePo[];
  kids: AsmNode[];
  /** POs under it, each once. */
  count: number;
  now: number | null;
  after: number | null;
  /** A folded heading's bar: the earliest expected or required date under it to the latest. */
  start: string | null;
  end: string | null;
};

function timelineTree(pos: readonly TimelinePo[], jobId: string, tree: AssemblyTree): AsmNode[] {
  type Raw = { key: string; path: string[]; own: TimelinePo[]; kids: Map<string, Raw> };
  const root: Raw = { key: "", path: [], own: [], kids: new Map() };
  for (const p of pos)
    for (const leaf of tree.keysOf(p.row)) {
      let at = root;
      for (const key of tree.pathOf(leaf)) {
        let next = at.kids.get(key);
        if (!next) at.kids.set(key, (next = { key, path: [...at.path, key], own: [], kids: new Map() }));
        at = next;
      }
      if (!at.own.includes(p)) at.own.push(p);
    }
  const done = (n: Raw): { node: AsmNode; all: TimelinePo[] } => {
    const kids = [...n.kids.values()].sort((a, b) => tree.order(a.key) - tree.order(b.key)).map(done);
    const all = [...new Set([...n.own, ...kids.flatMap((k) => k.all)])];
    const base = tree.baseOf(n.key);
    const r = base ? assemblyReadiness(base, incomingByItem(all.map((p) => p.row), jobId)) : null;
    let start: string | null = null;
    let end: string | null = null;
    for (const p of all)
      for (const day of [p.dates.expected, p.dates.required]) {
        if (!day) continue;
        if (!start || day < start) start = day;
        if (!end || day > end) end = day;
      }
    return { node: { key: n.key, path: n.path, name: tree.nameOf(n.key), pos: n.own, kids: kids.map((k) => k.node), count: all.length, now: r?.now ?? null, after: r?.after ?? null, start, end }, all };
  };
  return [...root.kids.values()].sort((a, b) => tree.order(a.key) - tree.order(b.key)).map((n) => done(n).node);
}

// A heading of the tree: its name, POs and readiness in the label column; folded, a bar over its
// POs' dates on the weeks. A click folds it.
function TreeHead({
  node,
  depth,
  open,
  onToggle,
  slot,
  grid,
  weekLines,
  todayLine,
  sideCell,
  onHover,
}: {
  node: AsmNode;
  depth: number;
  open: boolean;
  onToggle: () => void;
  slot: (day: string | null) => TimelineSlot;
  grid: string;
  weekLines: CSSProperties;
  todayLine: ReactNode;
  sideCell: string;
  onHover: (po: string | null) => void;
}) {
  const xs = !open && node.start ? xOf(slot(node.start), 0.15) : null;
  const xe = !open && node.end ? xOf(slot(node.end), 0.85) : null;
  const { now, after } = node;
  return (
    <div
      data-timeline-head=""
      className="grid border-t border-sdc-border-soft/60 bg-slate-50/50"
      style={{ gridTemplateColumns: grid, height: PO_ROW }}
      onMouseEnter={() => onHover(null)}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        title={now != null ? `${now}% of everything under it in hand now${after != null && after > now ? `, ${after}% once these POs arrive` : ""}.` : undefined}
        className="flex min-w-0 items-center gap-1.5 pr-2 text-left text-label font-semibold text-sdc-gray-600 hover:bg-slate-100"
        style={{ gridRow: 1, gridColumn: 1, paddingLeft: 12 + depth * TREE_STEP }}
      >
        <span aria-hidden className="w-2.5 shrink-0 text-sdc-gray-400">
          {open ? "▾" : "▸"}
        </span>
        <span className="min-w-0 flex-1 truncate">{node.name}</span>
        <span className="shrink-0 font-normal tabular-nums text-sdc-gray-400">
          {node.count} {node.count === 1 ? "PO" : "POs"}
        </span>
        {now != null && (
          <span className="shrink-0 font-normal tabular-nums">
            {now}%{after != null && after > now ? <> → <span className="font-semibold text-sdc-navy">{after}%</span></> : null}
          </span>
        )}
      </button>
      <div className={sideCell} style={{ gridRow: 1, gridColumn: 2 }} />
      <div className="relative" data-tl-bg="" style={{ ...weekLines, gridRow: 1, gridColumn: 3 }}>
        {todayLine}
      </div>
      <div className={sideCell} style={{ gridRow: 1, gridColumn: 4 }} />
      <div className="pointer-events-none relative overflow-hidden" style={{ gridRow: 1, gridColumn: "2 / 5" }}>
        <div className="absolute inset-0" data-tl-pan="">
          {xs && xe && <span aria-hidden className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-sdc-navy/35" style={{ left: xs, width: `max(2px, calc(${xe} - ${xs}))` }} />}
        </div>
      </div>
    </div>
  );
}

const TREE_STEP = 14; // px, one level of the tree

const PART_ROW = 20; // px, one part line under an opened PO

// One part line of an opened PO, with its own marks: its expected dot while any of it is still
// to come, its BOM required diamond, a green tick when it last had something received, and the
// wait line when it is late. A fully received part shows only its tick.
function PartRow({
  l,
  asOf,
  slot,
  grid,
  weekLines,
  todayLine,
  sideCell,
  dotsBy,
  required,
  received,
  hover,
  onHover,
  poNumber,
  indent,
  depth,
}: {
  l: OpenPoLine;
  asOf: string;
  slot: (day: string | null) => TimelineSlot;
  grid: string;
  weekLines: CSSProperties;
  todayLine: ReactNode;
  sideCell: string;
  dotsBy: DotsBy;
  /** The BOM's required date for this line, if loaded and on the BOM. */
  required: string | null;
  /** When this line last had something received, from the receiver log. */
  received: string | null;
  hover: boolean | null;
  onHover: (po: string | null) => void;
  poNumber: string;
  indent?: boolean;
  /** Levels under the assembly tree's headings (its PO's), in place of `indent`. */
  depth?: number;
}) {
  const got = Math.min(l.receivedQty ?? 0, l.quantity);
  const here = l.receivedQty != null && l.receivedQty >= l.quantity;
  const outstanding = !here && l.receivedQty != null;
  const m = placeMarks({ expected: l.expected, required, received: got > 0 ? received : null, outstanding }, slot, asOf);
  const due = here ? { text: "Here", cls: "font-semibold text-green-700" } : dueText(l.expected, asOf);
  const v = m.v;
  const dotCls =
    dotsBy === "required"
      ? !l.expected
        ? "border border-sdc-gray-400 bg-white"
        : v == null
          ? "bg-sdc-gray-400"
          : v.onTime
            ? "bg-green-600"
            : "bg-red-600"
      : !l.expected
        ? "border border-sdc-gray-400 bg-white"
        : l.expected < asOf
          ? "bg-sdc-red"
          : got > 0
            ? "bg-sdc-yellow"
            : "bg-sdc-blue";
  const requiredTip = !required
    ? "Not on the job's BOM, so there is no required date"
    : v
      ? `Required by the BOM ${fmtDate(required)}: ${v.days === 0 ? "arrives the day it's required" : `arrives ${days(v.days)} ${v.onTime ? "before" : "after"} it's required`}`
      : `Required by the BOM ${fmtDate(required)}`;
  return (
    <div
      className={`grid bg-slate-50/70 motion-timeline-move ${hover ? "bg-sdc-blue-light/40" : hover === false ? "opacity-35" : ""}`}
      style={{ gridTemplateColumns: grid, height: PART_ROW }}
      onMouseEnter={() => onHover(poNumber)}
    >
      <div
        className={`flex min-w-0 items-center gap-2 pr-2 text-label ${depth != null ? "" : indent ? "pl-14" : "pl-11"}`}
        style={{ gridRow: 1, gridColumn: 1, paddingLeft: depth != null ? 44 + depth * TREE_STEP : undefined }}
        title={`${l.partNumber ?? "No part number"}${l.description ? `: ${l.description}` : ""}\n${got} of ${l.quantity} received`}
      >
        <span className="min-w-0 truncate font-mono text-sdc-navy">{l.partNumber ?? "–"}</span>
        <span className="shrink-0 tabular-nums text-sdc-gray-400">
          {l.receivedQty == null ? "?" : got}/{l.quantity}
        </span>
        <span className={`ml-auto shrink-0 tabular-nums ${due.cls}`}>{due.text}</span>
      </div>
      <div className={sideCell} style={{ gridRow: 1, gridColumn: 2 }} />
      <div className="relative" data-tl-bg="" style={{ ...weekLines, gridRow: 1, gridColumn: 3 }}>
        {todayLine}
      </div>
      <div className={sideCell} style={{ gridRow: 1, gridColumn: 4 }} />
      <div className="pointer-events-none relative overflow-hidden" style={{ gridRow: 1, gridColumn: "2 / 5" }}>
        <div className="absolute inset-0" data-tl-pan="">
        <RowMarks
          m={m}
          expected={l.expected}
          asOf={asOf}
          received={received}
          receivedTip={here ? "All here. Last received" : `${got} of ${l.quantity} here. Last received`}
          requiredTip={requiredTip}
          hover={hover}
        />
        {m.xE && (
          <span
            title={!l.expected ? "No expected date in Total ETO" : `${l.expected < asOf ? "Late: expected" : "Expected"} ${fmtDate(l.expected)}`}
            className={`pointer-events-auto absolute top-1/2 z-[2] h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-white motion-timeline-move ${dotCls}`}
            style={{ left: m.xE }}
          />
        )}
        </div>
      </div>
    </div>
  );
}

/**
 * An opened PO's part lines: the row's own job's on a project row, parts only (credits and
 * shipping / fee / tariff charges have nothing to arrive), most urgent first: outstanding,
 * still coming, then here, each by expected date.
 */
function partsOf(p: TimelinePo, today: string): OpenPoLine[] {
  const rank = (l: OpenPoLine) => ({ outstanding: 0, coming: 1, here: 2 })[lineState(l, today) ?? "here"] ?? 3;
  return p.row.items
    .filter((l) => (p.jobId == null || l.jobId === p.jobId) && l.quantity > 0 && !isChargeLine(l))
    .sort((a, b) => rank(a) - rank(b) || (a.expected ?? "9").localeCompare(b.expected ?? "9"));
}

/** A PO row's short "when": days late in red, due today, or days to go. */
function dueText(expected: string | null, today: string): { text: string; cls: string } {
  if (!expected) return { text: "No date", cls: "text-sdc-gray-400" };
  const d = daysBetween(today, expected);
  if (d < 0) return { text: `${-d}d late`, cls: "font-semibold text-red-700" };
  if (d === 0) return { text: "Due today", cls: "font-semibold text-sdc-navy" };
  return { text: `in ${d}d`, cls: "text-sdc-gray-600" };
}

/** Every expected and required date on the rows: what Fit fits (fitWeeks). */
function allDates(rows: TimelineRow[]): (string | null)[] {
  return rows.flatMap((r) => r.pos.flatMap((p) => [p.dates.expected, p.dates.required]));
}

/** Weeks before this one that "Today" shows: a third of the weeks on screen, at least one. */
function pastWeeks(weeks: number): number {
  return Math.max(1, Math.round(weeks / 3));
}

/** A group's POs (already in order) under their `group` heading, headings in order of first PO; one unnamed run when off. */
function subgroupsOf(pos: TimelinePo[], on?: boolean): { key: string | null; pos: TimelinePo[] }[] {
  if (!on) return [{ key: null, pos }];
  const out: { key: string; pos: TimelinePo[] }[] = [];
  const at = new Map<string, number>();
  for (const p of pos) {
    const k = p.group ?? "No supplier";
    if (!at.has(k)) at.set(k, out.push({ key: k, pos: [] }) - 1);
    out[at.get(k)!].pos.push(p);
  }
  return out;
}

/**
 * A height that takes `ref` from where it starts down to the bottom of the window (with the
 * page scrolled to the top), less a small margin, never under MIN_FILL px. Re-measured when
 * the window or anything beside it changes size. Measured in screen px and converted to the
 * element's own CSS px, because the app's zoom makes the two differ. Null until measured,
 * and always null when `on` is false.
 */
// `fitPage`: also leave room for whatever the page has below the element (its bottom padding,
// a footer line), so the page itself does not scroll at all. Without it the element reaches
// the window's bottom and anything after it is a short scroll away (the full-width Timeline's
// way, by request 2026-11-13).
export function useFillHeight(ref: RefObject<HTMLElement | null>, on = true, fitPage = false): number | null {
  const [fillHeight, setFillHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (!on || !el || !parent) return;
    const scroller = scrollParent(el);
    const isDoc = scroller === document.scrollingElement;
    const measure = () => {
      const r = el.getBoundingClientRect();
      const sEl = el.offsetHeight ? r.height / el.offsetHeight : 1;
      const sr = scroller.getBoundingClientRect();
      const sSc = isDoc || !scroller.offsetHeight ? 1 : sr.height / scroller.offsetHeight;
      const viewTop = isDoc ? 0 : sr.top;
      const view = scroller.clientHeight * sSc;
      const topInContent = r.top - viewTop + scroller.scrollTop * sSc;
      const below = fitPage ? spaceBelow(el, scroller) : FILL_MARGIN;
      setFillHeight(Math.max(MIN_FILL, Math.floor((view - topInContent - below) / sEl) - (fitPage ? 1 : 0)));
    };
    measure();
    // The window, and anything above it changing height (the View bar wrapping onto another
    // line), move where it starts.
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    for (const sib of Array.from(parent.children)) if (sib !== el) ro.observe(sib);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [ref, on, fitPage]);
  return on ? fillHeight : null;
}

/**
 * Screen px the page has under `el`, up to the bottom of `scroller`'s content: at each level
 * up, whatever sits below it (not beside it, as in a grid row) and its parent's bottom padding
 * and border. Never `el`'s own height, nor anything beside it, so two panes sized from it side
 * by side cannot push each other around. Fixed and absolute things (the Flag button, panels)
 * take no room and are skipped.
 */
function spaceBelow(el: HTMLElement, scroller: HTMLElement): number {
  let below = 0;
  for (let n: HTMLElement = el; n.parentElement; n = n.parentElement) {
    const nr = n.getBoundingClientRect();
    let lowest = nr.bottom;
    for (let s = n.nextElementSibling; s; s = s.nextElementSibling) {
      const pos = getComputedStyle(s).position;
      if (pos === "fixed" || pos === "absolute") continue;
      const sr = s.getBoundingClientRect();
      if (sr.height > 0 && sr.top >= nr.bottom - 1) lowest = Math.max(lowest, sr.bottom);
    }
    below += lowest - nr.bottom;
    const p = n.parentElement;
    const ps = getComputedStyle(p);
    const scale = p.offsetHeight ? p.getBoundingClientRect().height / p.offsetHeight : 1;
    below += (parseFloat(ps.paddingBottom) + parseFloat(ps.borderBottomWidth)) * scale;
    if (p === scroller) break;
  }
  return below;
}

/** The element whose scrolling moves `el`: the nearest ancestor that scrolls vertically, else the page. */
function scrollParent(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.clientHeight > 0) return p;
  }
  return (document.scrollingElement as HTMLElement) ?? document.documentElement;
}

function KeyGroup({ title, tip, children }: { title: string; tip: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-micro font-bold uppercase tracking-wider text-sdc-gray-400" title={tip}>
        {title}
      </span>
      {children}
    </div>
  );
}

function Legend({ cls, label, tip }: { cls: string; label: string; tip: string }) {
  return (
    <span className="inline-flex items-center gap-1.5" title={tip}>
      <span className={`inline-block h-2.5 w-2.5 rounded-full ${cls}`} />
      {label}
    </span>
  );
}
