"use client";

import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { readOpenPosPrefs, writeOpenPosPrefs } from "@/lib/open-pos-prefs";
import { OpenPoCardPanel, type CardNavGroup, type CardOverview } from "@/components/open-pos/OpenPoCardPanel";
import { SupplierAvatar } from "@/components/procurement/PoDetailPanel";
import { ListCard, ListCardGrid, type ListCardColumn, type ListCardGroupBy, type ListCardSort } from "@/components/ui/ListCard";
import { Segmented } from "@/components/ui/Segmented";
import { searchRows, type SortDir, type TableColumnLogic } from "@/lib/data-table";
import { OpenPoPanel } from "@/components/open-pos/OpenPoPanel";
import { READY_NOW_BAR, READY_THEN_BAR } from "@/components/open-pos/ReadinessBar";
import { TrackingCell } from "@/components/open-pos/TrackingCell";
import { PoTimeline, type AssemblyTreeSource, useFillHeight, type DotsBy, type RequiredState, type TimelinePo, type TimelineRow } from "@/components/open-pos/PoTimeline";
import { loadOpenPoAssemblies, loadOpenPoReceivedDates, loadOpenPoRequiredDates, loadOpenPoTracking } from "@/lib/open-pos-actions";
import {
  assemblyIndex,
  assemblyKeysOf,
  assemblyReadiness,
  assemblyStatusOf,
  dueByItem,
  incomingByItem,
  isLooseKey,
  NO_ASSEMBLY,
  readinessOrder,
  readinessSteps,
  readyBy,
  treePath,
  type ReadyBy,
  supplierDependence,
  type SupplierDependence,
  type CardReadiness,
  type JobAssemblies,
} from "@/lib/open-pos-assemblies";
import { card, TOOLBAR_BTN_COMPACT, TOOLBAR_BTN_ACTIVE, TOOLBAR_BTN_NEUTRAL } from "@/components/ui/classnames";
import { usd, usdExact } from "@/components/ui/format";
import { fmtDate } from "@/lib/po-detail";
import { hasInvoiceBalance } from "@/lib/left-to-invoice";
import {
  addCounts,
  deliveryMix,
  earliestDay,
  stateCounts,
  timelineGroupOrder,
  type TimelineGroupSort,
  lastReceived,
  lineCounts,
  poDates,
  vsRequired,
  type LineCounts,
  type PoDates,
  type OpenPoMoney,
  type OpenPoRow,
  type OpenPosResult,
} from "@/lib/open-pos-rules";
import { DataTable, type DataTableColumn } from "@/components/ui/DataTable";
import { usePaneUrl } from "@/components/PaneUrlProvider";
import { openPosViewParams, type OpenPosFocus, type OpenPosView } from "@/lib/open-pos-url";
import {
  ADV_OPTIONS,
  advActive,
  advCounts,
  advMatch,
  arrivesAfterRequired,
  clampSoonDays,
  datesArriveAfter,
  expectedWithin,
  NO_ADV_FILTERS,
  readinessLines,
  shareMeetsPick,
  SOON_DAYS_DEFAULT,
  SOON_DAYS_MAX,
  soonRange,
  expectedOptions,
  type AdvCategory,
  type AdvContext,
  type AdvFilters,
} from "@/lib/open-pos-filters";
import type { PoTrackingNumbers } from "@/lib/tracking-numbers";

// For managers first (the Scheduler's Vendor POs page is the buyers' worklist).
//
// Three tiles, one question each. "All open" is the "show all" state: a PO is open while it
// owes a delivery or an invoice (open-pos-rules.ts). "Not yet received" is the default
// (DEFAULT_TILE). Then the delivery side
// (Late, Not yet received). Each tile but All open shows the money behind it and lists the POs
// that carry that money; All open shows its PO count, and its cards are ordered by Left to
// invoice. All client-side: the server sent every open PO.
// (2026-11-18, by request: the invoice tiles, Invoiced not received / Received not invoiced /
// Not yet invoiced, left Basic. Advanced's Invoiced checkboxes still filter by invoice.)
// (2026-11-20, by request: the Timeline has its own Basic list, TIMELINE_PICKS, starting on
// "Arrives after it's required" (DEFAULT_TIMELINE_TILE): Here and All open place nothing new on
// it. Cards and Table share the list above. Each keeps its own pick.)

/** The money measures a tile can be about (keys of OpenPoMoney). `received` is the Here list's. */
type MetricId = "late" | "notReceived" | "invoicedNotReceived" | "receivedNotInvoiced" | "leftToInvoice" | "received";
type TileId = "all" | "after" | "soon" | MetricId;
// Four separate choices, each with its own control, so no button does two jobs:
//   Show     WHAT the page is about: what is still open, or what is here (received).
//   Filter   WHICH POs: the tiles (one at a time), Deliveries (coming / outstanding)
//            and "Only partially received". Open only.
//   View     HOW they are drawn: cards, the timeline (Open only), or one table.
//   Group by WHAT a card or timeline group is: a project or a supplier. Not for the table,
//            which is one flat list of POs.
// Sorting belongs to the view it sorts and sits in that view's own bar.
type Mode = "open" | "here";
type FilterMode = "basic" | "advanced";
type View = OpenPosView;
type GroupBy = "projects" | "suppliers";
type CardSort = "next" | "amount" | "name" | "soonest" | "least" | "needed" | "depends";

/** What the Timeline lands on: the group by either grouping, and a PO in it. See OpenPosClient. */
type Focus = { job?: string; supplier?: string; po?: string; seq: number };
/** A PO's supplier group's key, as the supplier cards and timeline groups name it. */
const supplierKey = (row: OpenPoRow) => row.suppliers.join(", ") || "No supplier";

// The URL's landing (lib/open-pos-url.ts) as a Focus. A PO names its supplier (and, alone,
// its first job) from the PO itself; a PO that isn't on the page lands on nothing but its job.
function focusFromUrl(f: OpenPosFocus | null, rows: OpenPoRow[]): Focus | null {
  if (!f) return null;
  const row = f.po ? rows.find((r) => r.poNumber === f.po) : undefined;
  if (f.kind === "po") return row ? { job: row.jobIds[0], supplier: supplierKey(row), po: row.poNumber, seq: 1 } : null;
  if (f.kind === "suppliers") return { supplier: f.key, po: row?.poNumber, seq: 1 };
  return { job: f.key, supplier: row ? supplierKey(row) : undefined, po: row?.poNumber, seq: 1 };
}

const NO_COUNTS: LineCounts ={ lines: 0, received: 0, pieces: 0, piecesReceived: 0 };
const countsText = (c: LineCounts) => `${c.received} of ${c.lines} ${c.lines === 1 ? "line" : "lines"} received`;
const countsTip = (c: LineCounts) =>
  `${c.received} of ${c.lines} PO lines fully received (${c.piecesReceived} of ${c.pieces} pieces). A line counts once all of it has arrived`;

const METRIC_IDS: MetricId[] = ["late", "notReceived", "invoicedNotReceived", "receivedNotInvoiced", "leftToInvoice", "received"];

/** `metric`: the money a tile's cards show and sort by. All open has none of its own. */
const TILES: { id: TileId; metric: MetricId; label: string; short: string; hint: string }[] = [
  { id: "all", metric: "leftToInvoice", label: "All open", short: "Left to invoice", hint: "Every PO still owing a delivery or an invoice" },
  { id: "late", metric: "late", label: "Late", short: "Late", hint: "Not yet received, on lines past their expected date" },
  { id: "notReceived", metric: "notReceived", label: "Not yet received", short: "Not yet received", hint: "Ordered quantity not yet received, at PO price" },
  // The Timeline's own (TIMELINE_PICKS); its amount is the value still to arrive.
  { id: "after", metric: "notReceived", label: "Arrives after it's required", short: "Not yet received", hint: "The next part to arrive is expected after the BOM's required date for it" },
  // Basic's pick for what is about to arrive (2026-12-03, by request: one "Expected in n days",
  // n typed beside it, in place of Expected this week / next week). Its label and hint carry n:
  // see soonTile. Amount: value still to arrive. (Has tracking left the list the same day: it
  // is a box that narrows any pick, BASIC_TRACKING_TIP.)
  { id: "soon", metric: "notReceived", label: "Expected soon", short: "Not yet received", hint: "The next part to arrive is expected soon" },
];

/** A tile with "Expected in n days" worded for the n picked, from `today`. Other tiles as they are. */
function soonTile<T extends { id: TileId; label: string; hint: string }>(t: T, days: number, today: string): T {
  if (t.id !== "soon") return t;
  return {
    ...t,
    label: `Expected in ${days} ${days === 1 ? "day" : "days"}`,
    hint: `The next part to arrive is expected from today through ${days} ${days === 1 ? "day" : "days"} from now (${soonRange(today, days)}). Late and not dated yet aren't in it`,
  };
}

const BASIC_TRACKING_TIP =
  "Only POs with a tracking number, on top of the pick below: typed on the PO in Total ETO, or in the Scheduler's Vendor POs when Total ETO has none";

/** Show: Here. Not a tile: it stands in for one, so the cards and the status line read the same way. */
const HERE_TILE = { id: "received" as TileId, metric: "received" as MetricId, label: "Here", short: "Received", hint: "POs with parts that have arrived, open or closed" };

// Basic's starting pick, and where Clear filters goes back to (2026-11-18, by request: the page
// is about parts still to arrive, so a PO that is all here but not yet invoiced is not listed
// until All open or Here is picked).
const DEFAULT_TILE: TileId = "notReceived";
// The Timeline's Basic list and starting pick (2026-11-20, by request): the timeline is where
// expected meets required, so it opens on the POs that arrive too late.
const TIMELINE_PICKS: TileId[] = ["after", "late", "notReceived"];
const DEFAULT_TIMELINE_TILE: TileId = "after";
// The cards' size (2026-12-04, by request): fixed at what was the Card size slider's largest
// step, a card at least 560px wide with a 480px PO list. Smaller cards were too cluttered once
// they carried assembly headings and readiness, so the slider (2026-11-17) is gone.
const CARD_DIMS = { min: 560, list: 480 };
// "Dec 20", or "Jan 13 '27" in another year than `year` (the page's as-of): "100% by" in a heading.
const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (day: string, year: string) =>
  `${MONTH_ABBR[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}${day.slice(0, 4) === year ? "" : ` '${day.slice(2, 4)}`}`;

// `ctx`: Advanced's context (today, the BOM's required dates). `soonDays`: the n of Expected in n days.
const inTile = (r: OpenPoRow, id: TileId, ctx: AdvContext, soonDays: number) =>
  id === "all"
    ? true
    : id === "after"
      ? arrivesAfterRequired(r, ctx.requiredByLine)
      : id === "soon"
        ? expectedWithin(r, ctx.today, soonDays)
        : id === "leftToInvoice"
          ? hasInvoiceBalance(r.leftToInvoice)
          : r.money[id] > 0;
// The jobs a PO is listed under on Project cards: under a Basic pick, only those whose own
// lines meet it (shareMeetsPick), so a job whose share has all arrived isn't pulled in by
// another job's late lines. `pick` null (Here, Advanced): every job the PO charges.
const jobsFor = (r: OpenPoRow, pick: TileId | null, today: string, requiredByLine: ReadonlyMap<string, string>, soonDays: number) =>
  pick == null ? r.jobIds : r.jobIds.filter((j) => shareMeetsPick(r, j, pick, today, requiredByLine, soonDays));
// The pick a job's share must meet (jobsFor): the Basic pick while showing what's open.
const sharePickOf = (mode: Mode, filterMode: FilterMode, basicTile: TileId | "here"): TileId | null =>
  mode === "open" && filterMode === "basic" && basicTile !== "here" ? basicTile : null;
const sumMoney = (ms: OpenPoMoney[], id: MetricId) => Math.round(ms.reduce((s, m) => s + m[id], 0) * 100) / 100;
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

// Hover text, one place for the words each column and control uses everywhere on the page.
const TIP = {
  po: "Purchase order number in Total ETO",
  supplier: "The vendor on the PO",
  job: "Opens the job in Job Details",
  jobCol: "Job number and name. Click a row to see its POs",
  pos: "Open POs charged to this job",
  received: "How much of the order has arrived, by value at PO price. The bar turns green when everything has arrived",
  expected: "Earliest date still expected on lines not yet received. ↻ means the vendor re-promised a new date",
  status: "Where the PO stands: late, partly received, received and waiting on an invoice, or on schedule",
  notReceived: "Value still to arrive, at PO price",
  lti: "PO value still to be invoiced. Same figure as Job Details' Left to Invoice",
  needed:
    "The BOM's required date for the next part still to arrive (the same line as Expected). Green: it arrives on or before that date. Red: after, by the days shown",
  revised: (original: string) => `Re-promised by the vendor. Originally due ${fmtDate(original)}`,
};

const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const expectedTip = (r: OpenPoRow, notReceived: number) =>
  r.revised && r.originalDue
    ? TIP.revised(r.originalDue)
    : r.nextDue
      ? `The earliest line not yet received is expected ${fmtDate(r.nextDue)}`
      : notReceived > 0
        ? "Total ETO has no date for the lines not yet received"
        : "Everything on this PO has arrived";
const poTip = (r: OpenPoRow) => `PO ${r.poNumber}, ordered ${fmtDate(r.purchaseDate)}. ${usdExact(r.money.ordered)} at PO price`;

function ReceivedBar({ received, ordered, late }: { received: number; ordered: number; late?: boolean }) {
  const p = pct(received, ordered);
  return (
    <span className="flex items-center gap-2" title={`${p}% of the PO's value has arrived: ${usdExact(received)} of ${usdExact(ordered)}, at PO price`}>
      <span role="img" aria-label={`${p}% of PO value received`} className="block h-1.5 w-20 shrink-0 overflow-hidden rounded bg-sdc-border">
        <span className={`block h-full ${p >= 100 ? "bg-green-600" : late ? "bg-sdc-navy" : "bg-sdc-blue"}`} style={{ width: `${p}%` }} />
      </span>
      <span className="whitespace-nowrap text-note text-sdc-gray-600">
        {p}% · {usd(received)} of {usd(ordered)}
      </span>
    </span>
  );
}

function statusChip(r: OpenPoRow): { text: string; cls: string; tip: string } {
  if (r.status === "closed") return { text: "Received and invoiced", cls: "bg-green-100 text-green-900", tip: "Everything has arrived and been invoiced: the PO is closed" };
  if (r.status === "over-invoiced")
    return { text: "Invoiced more than ordered", cls: "bg-amber-100 text-amber-900", tip: "Invoices posted add up to more than the PO's value, so Left to invoice is negative" };
  if (r.money.late > 0)
    return {
      text: `Late ${days(r.daysLate ?? 0)}`,
      cls: "bg-sdc-navy text-white",
      tip: `Lines past their expected date have not arrived. The oldest was expected ${fmtDate(r.lateSince)}`,
    };
  if (r.money.ordered > 0 && r.money.notReceived <= 0)
    return { text: "Received, not invoiced", cls: "bg-green-100 text-green-900", tip: "Everything has arrived; the vendor's invoice is not fully posted yet" };
  if (r.partiallyReceived) return { text: "Partly received", cls: "bg-sdc-blue-light text-sdc-blue-dark", tip: "Some of the order has arrived; the rest is still expected" };
  if (!r.receiptsKnown) return { text: "Open", cls: "bg-slate-100 text-slate-600", tip: "Total ETO has no receiving data for this PO, so delivery status is unknown" };
  return { text: "On schedule", cls: "bg-slate-100 text-slate-600", tip: "Nothing has arrived yet, and no line is past its expected date" };
}

function StatusChip({ row, small }: { row: OpenPoRow; small?: boolean }) {
  const chip = statusChip(row);
  return (
    <span title={chip.tip} className={`rounded-full px-2 py-0.5 font-semibold ${small ? "text-note" : ""} ${chip.cls}`}>
      {chip.text}
    </span>
  );
}

const jobHref = (jobId: string) => `/job-hours?jobs=${encodeURIComponent(jobId)}`;

function JobLinks({ jobIds }: { jobIds: string[] }) {
  return (
    <>
      {jobIds.map((j, i) => (
        <Fragment key={j}>
          {i > 0 && ", "}
          <a href={jobHref(j)} onClick={(e) => e.stopPropagation()} title={TIP.job} className="text-sdc-blue hover:underline">
            {j}
          </a>
        </Fragment>
      ))}
    </>
  );
}

// The table's Required column: when the BOM needs the PO's next part to arrive, the same line as
// the Expected column (poDates), so the two agree. Drawn by RequiredCell, like the cards.
function NeededCell({ dates, state }: { dates: PoDates; state: RequiredState }) {
  if (!dates.outstanding)
    return (
      <span className="font-mono text-label text-sdc-gray-400" title="Nothing still to arrive">
        –
      </span>
    );
  return <RequiredCell expected={dates.expected} required={dates.required} state={state} />;
}

// ── Expected against needed (2026-11-16; dates back on the cards 2026-11-18) ────────────
// On the cards and in their part lists the two dates once sat side by side and read as one
// blur, so the cards showed only this comparison: "4d early" (green), "on the day" (green),
// "12d late" (red). By request the cards show the required date again (RequiredCell). gapOf
// still supplies the hover text and the sort.
type Gap = { text: string; cls: string; tip: string; sort: number | null };
function gapOf(expected: string | null, required: string | null, state: RequiredState = "ok"): Gap {
  const muted = "text-sdc-gray-400";
  if (state === "loading") return { text: "…", cls: muted, tip: "Reading required dates from the BOM", sort: null };
  if (state === "failed") return { text: "?", cls: muted, tip: "Required dates couldn't be read from the BOM", sort: null };
  if (!required) return { text: "–", cls: muted, tip: "Not on the job's BOM, so there is no required date", sort: null };
  const v = vsRequired(expected, required);
  if (!v) return { text: "–", cls: muted, tip: `Required ${fmtDate(required)}. No expected date to compare it with`, sort: null };
  const needed = `Required ${fmtDate(required)}`;
  if (v.days === 0) return { text: "on the day", cls: "text-green-700", tip: `${needed}: arrives the day it's required`, sort: 0 };
  return v.onTime
    ? { text: `${v.days}d early`, cls: "text-green-700", tip: `${needed}: arrives ${days(v.days)} before it's required`, sort: -v.days }
    : { text: `${v.days}d late`, cls: "font-semibold text-red-700", tip: `${needed}: arrives ${days(v.days)} after it's required`, sort: v.days };
}

function GapCell({ gap }: { gap: Gap }) {
  return (
    <span className={`whitespace-nowrap font-mono text-label ${gap.cls}`} title={gap.tip}>
      {gap.text}
    </span>
  );
}

// The required date itself, on the cards, their part lists and the table (2026-11-18, by
// request: "show the required date"). Just the date, in gray. Tried 2026-11-18 and dropped the
// same day: colouring it (two red dates beside an overdue Expected read as one phrase) and a
// "+Nd" suffix (it shifted the right-aligned dates so the column no longer lined up). How it
// compares with Expected is on hover (gapOf) and in "Furthest past required first".
// Loading / failed / not on the BOM: gapOf's mark.
function RequiredCell({ expected, required, state = "ok" }: { expected: string | null; required: string | null; state?: RequiredState }) {
  const gap = gapOf(expected, required, state);
  if (!required || state !== "ok") return <GapCell gap={gap} />;
  return (
    <span className="whitespace-nowrap font-mono text-label text-sdc-gray-600" title={gap.tip}>
      {fmtDate(required)}
    </span>
  );
}

// The Tracking column's header hover, on the cards and in the Table.
const TRACKING_TIP =
  "Tracking numbers buyers type on the PO in Total ETO, or in the Scheduler's Vendor POs when Total ETO has none. Each opens the carrier's tracking page in a new tab; one with no carrier shown can't be told, so copy it";

// The Table view: every shown PO, whole-PO amounts. `needed` reads the BOM's required dates.
const listColumns = (
  needed: (r: OpenPoRow) => PoDates,
  state: RequiredState,
  tracking: { state: RequiredState; byPo: ReadonlyMap<string, PoTrackingNumbers> },
): DataTableColumn<OpenPoRow>[] => [
  { id: "po", header: "PO #", value: (r) => r.poNumber, width: "100px", className: "font-semibold", headerTitle: TIP.po, title: poTip },
  {
    id: "status",
    header: "Status",
    value: (r) => statusChip(r).text,
    width: "190px",
    headerTitle: TIP.status,
    title: (r) => statusChip(r).tip,
    render: (r) => <StatusChip row={r} />,
  },
  {
    id: "jobs",
    header: "Job",
    value: (r) => r.jobIds.join(", "),
    width: "110px",
    headerTitle: "Every job this PO charges",
    title: () => TIP.job,
    render: (r) => <JobLinks jobIds={r.jobIds} />,
  },
  { id: "supplier", header: "Supplier", value: (r) => r.suppliers.join(", "), headerTitle: TIP.supplier, title: (r) => r.suppliers.join(", ") },
  {
    id: "ordered",
    header: "Ordered",
    value: (r) => r.purchaseDate,
    width: "110px",
    render: (r) => fmtDate(r.purchaseDate),
    searchable: false,
    headerTitle: "The date the PO was placed",
    title: (r) => `PO placed ${fmtDate(r.purchaseDate)}`,
  },
  {
    id: "expected",
    header: "Expected",
    value: (r) => r.nextDue,
    width: "120px",
    searchable: false,
    headerTitle: TIP.expected,
    title: (r) => expectedTip(r, r.money.notReceived),
    render: (r) => (
      <>
        {r.nextDue ? fmtDate(r.nextDue) : r.money.notReceived > 0 ? "No date" : "Received"}
        {r.revised && <span className="text-sdc-blue"> ↻</span>}
      </>
    ),
  },
  {
    id: "needed",
    header: "Required",
    value: (r) => needed(r).required,
    width: "130px",
    searchable: false,
    headerTitle: TIP.needed,
    render: (r) => <NeededCell dates={needed(r)} state={state} />,
  },
  {
    id: "tracking",
    header: "Tracking",
    value: (r) => tracking.byPo.get(r.poNumber)?.numbers.map((t) => t.number).join(" ") ?? null,
    width: "190px",
    headerTitle: TRACKING_TIP,
    render: (r) => <TrackingCell tracking={tracking.byPo.get(r.poNumber)} state={tracking.state} />,
  },
  {
    id: "received",
    header: "Received (by value)",
    value: (r) => (r.money.ordered > 0 ? r.money.received / r.money.ordered : null),
    width: "250px",
    searchable: false,
    headerTitle: TIP.received,
    title: (r) => `${pct(r.money.received, r.money.ordered)}% of the PO's value has arrived: ${usdExact(r.money.received)} of ${usdExact(r.money.ordered)}, at PO price`,
    render: (r) => <ReceivedBar received={r.money.received} ordered={r.money.ordered} late={r.money.late > 0} />,
  },
  {
    id: "notReceived",
    header: "Not received",
    value: (r) => r.money.notReceived,
    align: "right",
    width: "120px",
    searchable: false,
    headerTitle: TIP.notReceived,
    title: (r) => usdExact(r.money.notReceived),
    render: (r) => usd(r.money.notReceived),
  },
  {
    id: "lti",
    header: "Left to invoice",
    value: (r) => r.money.leftToInvoice,
    align: "right",
    width: "130px",
    searchable: false,
    headerTitle: TIP.lti,
    title: (r) => usdExact(r.money.leftToInvoice),
    render: (r) => usd(r.money.leftToInvoice),
  },
];

/**
 * One PO on a card. `dates`: its next line to arrive, expected and required (poDates), cut to
 * the card's job on a project card.
 */
type CardPo = {
  row: OpenPoRow;
  money: OpenPoMoney;
  counts: LineCounts;
  dates: PoDates;
  jobId?: string;
  /** Split by assembly: the assembly this listing of the PO is under (a PO feeding several is listed under each). */
  assembly?: string;
};

/** A supplier card's Split by project: each project heading's words and hover text, by job number. */
type ProjectHeads = { label: (jobId: string, rows: CardPo[]) => ReactNode; title: (jobId: string, rows: CardPo[]) => string };

/**
 * A card's Split by assembly: which assemblies a PO is listed under, where each sits in the BOM's
 * tree (2026-12-04: `pathOf`, from the top heading down to it; `order`, the BOM's order), and each
 * heading's words and hover text. `jobId`: the job, on a supplier card (several jobs' trees).
 */
type AssemblyHeads = {
  keysOf: (c: CardPo) => string[];
  pathOf: (key: string, jobId?: string) => string[];
  order: (key: string, jobId?: string) => number;
  /** The heading's name as plain text (the card panel's list). */
  nameOf: (key: string, jobId?: string) => string;
  label: (key: string, rows: CardPo[]) => ReactNode;
  title: (key: string, rows: CardPo[]) => string;
};

// "Order cards by" (Cards) / "Order projects by" (Timeline) orders the cards or groups; the POs
// inside the cards have their own order ("Order POs by", or a click on a column header).
// Ties fall back to the selected tile's amount, biggest first.
// Three, each saying which way it runs (2026-11-16: down from five; "Most late" ran the same as
// the first whenever a card had a late line, and "Soonest expected" was that minus late lines).
// Labels and hover text depend on what the cards are and the Money pick: sortLabel / sortTip.
// "name" (Job number / Supplier A–Z) is first and the default (2026-11-18, by request).
// Project cards (2026-12-03, by request): build readiness instead of Biggest amount first,
// Soonest to 100% (2026-12-04, in place of Biggest readiness gain), Least ready first and Needed
// soonest (the Timeline's). Supplier cards keep the amount: readiness is a job's, not a supplier's.
const PROJECT_SORTS: CardSort[] = ["name", "soonest", "least", "needed", "next"];
const SUPPLIER_SORTS: CardSort[] = ["name", "depends", "next", "amount"];
// The Timeline's own (2026-11-30): Needed soonest first and its default, then the cards' three.
const TIMELINE_SORTS: TimelineGroupSort[] = ["needed", "name", "next", "amount"];
type CardOrderable = { totals: Record<MetricId, number>; next: string | null; needed: string | null; ready?: CardReadiness; dep?: number | null };
const byDay = (a: string | null, b: string | null) => (a ?? "9999").localeCompare(b ?? "9999");
const NO_READINESS: CardReadiness = { now: null, after: null };

function cardOrder(sort: CardSort, metric: MetricId, a: CardOrderable, b: CardOrderable, byName: () => number): number {
  const amount = b.totals[metric] - a.totals[metric];
  if (sort === "name") return byName();
  // The earliest date still to arrive: an overdue line's date is in the past, so the longest
  // overdue lead, then the soonest still to come; cards with everything here go last.
  if (sort === "next") return byDay(a.next, b.next) || amount;
  // The earliest BOM required date among the card's POs still to arrive; none last.
  if (sort === "needed") return byDay(a.needed, b.needed) || byName();
  if (sort === "soonest" || sort === "least") return readinessOrder(sort, a.ready ?? NO_READINESS, b.ready ?? NO_READINESS) || byName();
  // Supplier cards: the most depended on first (the biggest share of missing); none last.
  if (sort === "depends") return (b.dep ?? -1) - (a.dep ?? -1) || amount || byName();
  return amount;
}

// A card's figures from its POs (each PO's money and line counts already cut to the card).
// POs keep the selected tile's order (biggest first) until a column header is clicked.
function groupCard(pos: CardPo[], metric: MetricId) {
  const ms = pos.map((p) => p.money);
  const next = pos.map((p) => p.dates.expected).filter((d): d is string => !!d);
  return {
    next: next.length ? next.reduce((a, b) => (a <= b ? a : b)) : null,
    // Needed soonest: as the Timeline's, among the POs still to arrive.
    needed: earliestDay(pos.filter((p) => p.dates.outstanding).map((p) => p.dates.required)),
    pos: [...pos].sort((a, b) => b.money[metric] - a.money[metric]),
    ordered: ms.reduce((s, m) => s + m.ordered, 0),
    received: ms.reduce((s, m) => s + m.received, 0),
    totals: Object.fromEntries(METRIC_IDS.map((id) => [id, sumMoney(ms, id)])) as Record<MetricId, number>,
    oldestLate: Math.max(0, ...pos.filter((p) => p.money.late > 0).map((p) => p.row.daysLate ?? 0)),
    counts: pos.reduce((c, p) => addCounts(c, p.counts), NO_COUNTS),
  };
}

// The PO columns' sort. The first click sorts text and dates A→Z / soonest first, and
// amounts and counts biggest first; the second click reverses.
const PO_SORT_FIRST: Record<string, SortDir> = { po: "asc", supplier: "asc", lines: "desc", expected: "asc", needed: "desc", status: "asc", amount: "desc" };
function nextPoSort(cur: ListCardSort | null, id: string): ListCardSort {
  if (cur?.id === id) return { id, dir: cur.dir === "asc" ? "desc" : "asc" };
  return { id, dir: PO_SORT_FIRST[id] ?? "asc" };
}

// The order of the POs inside every card, in the left column: four, each saying which way it
// runs (2026-11-16: down from eight plus a reverse button). Each is a column sort in its first
// direction, so the column headers and these stay one state. "amount" sorts the Amount column,
// which the cards show only while sorted by it (2026-11-17: the order went by a figure no
// column showed). A header clicked to anything else selects none of them, and the column says
// so. A null sort is the cards' own order, which is also biggest amount first. Hover text: poSortTip.
// PO number is first and the default (2026-11-18, by request).
const PO_SORTS: { id: string; label: string }[] = [
  { id: "po", label: "PO number" },
  { id: "expected", label: "Most overdue first" },
  { id: "needed", label: "Furthest past required first" },
  { id: "amount", label: "Biggest amount first" },
];
const DEFAULT_PO_SORT: ListCardSort = { id: "po", dir: "asc" };

const CONTROL_LABEL ="text-xs font-semibold uppercase tracking-wide text-sdc-muted";

// Dot per PO. Red only for late, so "not here yet" is never painted as a problem.
const DOT_RANK = { late: 0, over: 1, partial: 2, open: 3, received: 4 } as const;
function poDot(r: OpenPoRow, m: OpenPoMoney): { cls: string; tip: string; rank: number } {
  const chip = statusChip(r);
  const [cls, rank] =
    m.late > 0
      ? ["bg-sdc-red", DOT_RANK.late]
      : r.status === "over-invoiced"
        ? ["bg-amber-500", DOT_RANK.over]
        : m.ordered > 0 && m.notReceived <= 0
          ? ["bg-sdc-green", DOT_RANK.received]
          : r.partiallyReceived
            ? ["bg-sdc-yellow", DOT_RANK.partial]
            : ["bg-sdc-blue", DOT_RANK.open];
  return { cls, rank, tip: `${chip.text}. ${chip.tip}` };
}

// The card header, the same as Job Details' parts cards (PartsCardView): badge, bar colour and
// "64%" all go by the share of PO lines received; past due wins over any progress.
function cardChip(late: number, oldestLate: number, linesPct: number): { text: string; cls: string; tip: string } {
  if (late > 0)
    return { text: "PAST DUE", cls: "bg-sdc-red-bg text-sdc-red-text", tip: `${usdExact(late)} not received on lines past their expected date. The oldest is ${days(oldestLate)} late` };
  if (linesPct >= 90) return { text: "RECEIVED", cls: "bg-sdc-green-bg text-sdc-green-text", tip: `${linesPct}% of the PO lines have arrived, and nothing is past due` };
  if (linesPct >= 60) return { text: "PARTIAL", cls: "bg-sdc-yellow-bg text-sdc-yellow-text", tip: `${linesPct}% of the PO lines have arrived, and nothing is past due` };
  return { text: "PENDING", cls: "bg-sdc-blue-light text-sdc-blue-dark", tip: `${linesPct}% of the PO lines have arrived, and nothing is past due` };
}
const linesBar = (p: number) => (p >= 90 ? "bg-sdc-green" : p >= 60 ? "bg-sdc-yellow" : "bg-sdc-blue");
const linesText = (p: number) => (p >= 90 ? "text-sdc-green-text" : p >= 60 ? "text-sdc-yellow-text" : "text-sdc-blue-dark");

/** The selected tile's figure, as the card subtitle says it: "$180,928 left to invoice". */
const METRIC_PHRASE: Record<MetricId, string> = {
  late: "late",
  notReceived: "not yet received",
  invoicedNotReceived: "invoiced, not received",
  receivedNotInvoiced: "received, not invoiced",
  leftToInvoice: "left to invoice",
  received: "here",
};

// One card per job or vendor, on the shared ListCard (the same card as Job Details' Parts
// card view), with the same header: who it is, one status badge, the share of PO lines
// received as a bar and "%", and the selected tile's figure in the subtitle (in bold at the
// header's right instead while the cards are ordered by it); then its POs: PO #, supplier
// (project cards), lines received, expected, vs required, the amount (only while the POs are
// ordered by it), status. Value received is on the bar's hover, not a column.
// The PO columns sort on click, one order shared by every card; project cards can group
// their POs under each supplier.
function OpenPoCard({
  title,
  titleTip,
  subtitle,
  avatar,
  metric,
  money,
  counts,
  oldestLate,
  pos,
  onOpenPo,
  poSort,
  onPoSort,
  bySupplier,
  byAssembly,
  byProject,
  supplierColumn,
  amountInHeader,
  listHeight,
  readiness,
  dependence,
  foldDefault,
  requiredState,
  tracking,
  onOpenCard,
}: {
  /** Tracking numbers by PO number, from Total ETO, for the Tracking column. */
  tracking: { state: RequiredState; byPo: ReadonlyMap<string, PoTrackingNumbers> };
  title: ReactNode;
  titleTip: string;
  /** What comes before "x/y items received", e.g. "8 POs" or "3 POs · 2 jobs". */
  subtitle: string;
  avatar?: ReactNode;
  /** The selected tile; its `metric` is the money the subtitle shows. */
  metric: (typeof TILES)[number] | typeof HERE_TILE;
  requiredState: RequiredState;
  /** A click anywhere on the card (not a row): the card's panel, its overview and every PO. */
  onOpenCard: () => void;
  money: Record<MetricId, number> & { ordered: number; received: number };
  counts: LineCounts;
  oldestLate: number;
  pos: CardPo[];
  onOpenPo: (row: OpenPoRow) => void;
  poSort: ListCardSort | null;
  onPoSort: (id: string) => void;
  bySupplier?: boolean;
  /** Project cards: POs under their assembly (each row's `assembly`), and under supplier inside it when `bySupplier`. */
  byAssembly?: AssemblyHeads;
  /** Supplier cards: POs under the project they charge (each row's `jobId`, one row per job), assemblies inside when `byAssembly`. */
  byProject?: ProjectHeads;
  /** Project cards, ungrouped: a Supplier column. Supplier cards are the supplier already. */
  supplierColumn?: boolean;
  /** The cards are ordered by amount: the amount moves from the subtitle to the header's right, in bold. */
  amountInHeader?: boolean;
  /** The PO list's height in CSS px (CARD_DIMS). */
  listHeight: number;
  /**
   * Project cards: the bar is the job's readiness now → once the card's POs arrive (percent,
   * null when there is none to show), with its hover text. Without it, lines received.
   * `ready`: when the job reaches 100% on all its open POs, in a few words, beside the figures
   * (2026-12-04, always shown).
   */
  readiness?: { now: number | null; after: number | null; title: string; ready?: string };
  /** Supplier cards: how much their POs' jobs depend on them (percent of missing; null: nothing to show), with hover text. */
  dependence?: { pct: number | null; title: string };
  /** Project cards: how their headings start, from the page's Collapse all / Expand all (ListCard's foldDefault). */
  foldDefault?: { collapsed: boolean; reset: number };
}) {
  const p = pct(counts.received, counts.lines);
  const valuePct = pct(money.received, money.ordered);
  const supplierOf = ({ row }: CardPo) => row.suppliers.join(", ") || "No supplier";
  // A heading per supplier: the card's split, or inside each assembly's when split by assembly too.
  const supplierGroups: ListCardGroupBy<CardPo> = {
    key: supplierOf,
    label: (name, rows) => {
      const c = rows.reduce((acc, r) => addCounts(acc, r.counts), NO_COUNTS);
      return (
        <HeadCols
          name={name}
          pos={`${rows.length} ${rows.length === 1 ? "PO" : "POs"}`}
          ready={`${c.received}/${c.lines} lines`}
          // Under the assembly tree, the date column kept blank so it lines up with the assemblies.
          when={byAssembly ? "" : null}
        />
      );
    },
    title: (name, rows) => `${name}: ${rows.length} ${rows.length === 1 ? "PO" : "POs"}${byAssembly ? " under this assembly" : " on this job"}. Click to show or hide them`,
  };
  // Split by assembly: each PO once per assembly its lines are for (byAssembly.keysOf).
  const listed = byAssembly ? pos.flatMap((c) => byAssembly.keysOf(c).map((assembly) => ({ ...c, assembly }))) : pos;
  const columns: ListCardColumn<CardPo>[] = [
    {
      id: "po",
      header: "PO #",
      headerTitle: TIP.po,
      // Fits its text. With a Supplier column, that column takes the leftover width; without
      // one, the leftover is shared evenly by PO #, Received, Required and Expected (all "auto"),
      // instead of all of it opening a gap after the PO number.
      width: "auto",
      sortValue: ({ row }) => row.poNumber,
      // The whole row opens the PO panel (2026-12-03, by request: no more parts unfolding in
      // the card; the panel shows the PO's lines and what they do for the build).
      render: ({ row }) => (
        <span className="block max-w-full truncate font-mono text-note font-semibold text-sdc-blue" title={poTip(row)}>
          {row.poNumber}
        </span>
      ),
    },
    ...(supplierColumn
      ? [
          {
            id: "supplier",
            header: "Supplier",
            headerTitle: TIP.supplier,
            width: "minmax(0, 1fr)",
            sortValue: supplierOf,
            render: (po: CardPo) => (
              <span className="block truncate text-label text-sdc-gray-600" title={supplierOf(po)}>
                {supplierOf(po)}
              </span>
            ),
          } satisfies ListCardColumn<CardPo>,
        ]
      : []),
    {
      id: "lines",
      header: "Received",
      headerTitle: "PO lines fully received, of the part lines on the PO. Shipping, fee and tariff charges are not counted, as on Job Details",
      align: "right",
      sortValue: ({ counts: c }) => (c.lines ? c.received / c.lines : null),
      render: ({ counts: c }) => (
        <span className="text-label tabular-nums text-sdc-gray-600" title={countsTip(c)}>
          {c.lines ? `${c.received}/${c.lines} rcvd` : "–"}
        </span>
      ),
    },
    // Required before Expected (2026-11-30, by request): when the BOM needs it, then when it's
    // coming, read left to right.
    {
      id: "needed",
      header: "Required",
      headerTitle:
        "The BOM's required date for the part in the Expected column. Hover a date to see how Expected compares with it. Sorts most late against it first",
      align: "right",
      // Days late (negative when early), so the latest against the BOM can lead.
      sortValue: ({ dates }) => (dates.outstanding ? gapOf(dates.expected, dates.required).sort : null),
      render: ({ dates }) =>
        dates.outstanding ? <RequiredCell expected={dates.expected} required={dates.required} state={requiredState} /> : <span className="text-sdc-gray-400">–</span>,
    },
    {
      id: "expected",
      header: "Expected",
      headerTitle: TIP.expected,
      align: "right",
      // The card's own lines (poDates): on a project card, this job's share of a split PO.
      sortValue: ({ dates }) => (dates.outstanding ? dates.expected : null),
      // Red when overdue; green when it arrives on or before the Required date (2026-11-18, by
      // request); gray otherwise, or while the required dates are still loading.
      render: ({ row, money: m, dates }) => (
        <span
          className={`whitespace-nowrap font-mono text-label ${
            m.late > 0
              ? "text-sdc-red-text"
              : dates.outstanding && requiredState === "ok" && vsRequired(dates.expected, dates.required)?.onTime
                ? "text-sdc-green-text"
                : "text-sdc-gray-600"
          }`}
          title={dates.revised && dates.original ? TIP.revised(dates.original) : expectedTip(row, m.notReceived)}
        >
          {dates.expected ? fmtDate(dates.expected) : dates.outstanding ? "No date" : "Here"}
          {dates.revised && <span className="text-sdc-blue"> ↻</span>}
        </span>
      ),
    },
    {
      id: "tracking",
      header: "Tracking",
      headerTitle: TRACKING_TIP,
      align: "right",
      // POs with tracking together, by carrier and number.
      sortValue: ({ row }) => {
        const t = tracking.byPo.get(row.poNumber)?.numbers[0];
        return t ? `${t.carrier ?? "~"} ${t.number}` : null;
      },
      render: ({ row }) => <TrackingCell tracking={tracking.byPo.get(row.poNumber)} state={tracking.state} short />,
    },
    // The amount the POs are ordered by, shown only while they are (by the left column's
    // "Biggest amount first", this header, or the cards' own order when nothing is picked).
    ...(poSort == null || poSort.id === "amount"
      ? [
          {
            id: "amount",
            header: "Amount",
            headerTitle: `${METRIC_PHRASE[metric.metric]} on each PO, for the selected tile (${metric.label}); on a project card, this job's share`,
            align: "right",
            sortValue: ({ money: m }) => m[metric.metric],
            render: ({ money: m }) => (
              <span className="text-label tabular-nums text-sdc-navy" title={`${usdExact(m[metric.metric])} ${METRIC_PHRASE[metric.metric]}`}>
                {usd(m[metric.metric])}
              </span>
            ),
          } satisfies ListCardColumn<CardPo>,
        ]
      : []),
    {
      id: "status",
      header: "",
      width: "min-content",
      headerTitle: "Status: red late, yellow partly received, blue on schedule, green all received",
      // Not sortable: it has no header text, so a bare ↕ there would not say what it sorts.
      render: ({ row, money: m }) => {
        const dot = poDot(row, m);
        return <span title={dot.tip} className={`inline-block h-2 w-2 rounded-full ${dot.cls}`} />;
      },
    },
  ];
  const chip = cardChip(money.late, oldestLate, p);
  const amountTip = `${METRIC_PHRASE[metric.metric]}: ${usdExact(money[metric.metric])}, for the selected tile (${metric.label})`;
  return (
    <ListCard
      fixedHeight
      listHeight={listHeight}
      onCardClick={onOpenCard}
      detailsTitle="This card's POs and readiness (clicking anywhere on the card does the same)."
      title={title}
      titleTip={titleTip}
      subtitle={
        <span title={`${countsTip(counts)}${amountInHeader ? "" : `. ${amountTip}`}`}>
          {/* Received x/y: the card's POs' line counts added up, the same figure as its % bar (2026-11-18, by request). */}
          {subtitle} · {counts.received}/{counts.lines} {counts.lines === 1 ? "item" : "items"} received
          {!amountInHeader && ` · ${usd(money[metric.metric])} ${METRIC_PHRASE[metric.metric]}`}
        </span>
      }
      figure={amountInHeader ? { value: usd(money[metric.metric]), label: METRIC_PHRASE[metric.metric], title: `${amountTip}. The cards are ordered by this, biggest first` } : undefined}
      avatar={avatar}
      badge={{ text: chip.text, className: chip.cls, title: chip.tip }}
      progress={
        dependence
          ? // Supplier cards (2026-12-03, by request): the share of what their jobs still miss
            // that this supplier's POs bring. One colour, as the readiness bar.
            {
              pct: dependence.pct ?? 0,
              barClassName: READY_NOW_BAR,
              label:
                dependence.pct == null ? (
                  "–"
                ) : (
                  <>
                    {dependence.pct}% <span className="font-normal text-sdc-gray-400">of missing</span>
                  </>
                ),
              labelClassName: `whitespace-nowrap ${dependence.pct == null ? "text-sdc-gray-400" : "text-sdc-navy"}`,
              title: dependence.title,
            }
          : readiness
          ? // Project cards (2026-12-03, by request): job readiness in one colour, and a lighter
            // segment on from it for what the POs on the card add once they arrive.
            {
              pct: readiness.now ?? 0,
              barClassName: READY_NOW_BAR,
              then: readiness.after != null ? { pct: readiness.after, barClassName: READY_THEN_BAR } : undefined,
              label:
                readiness.now == null ? (
                  "–"
                ) : (
                  <>
                    {readiness.after != null && readiness.after > readiness.now ? (
                      <>
                        {readiness.now}% <span className="font-normal text-sdc-gray-400">→</span> {readiness.after}%
                      </>
                    ) : (
                      `${readiness.now}%`
                    )}
                    {readiness.ready && <span className="font-normal text-sdc-gray-400"> · {readiness.ready}</span>}
                  </>
                ),
              labelClassName: `whitespace-nowrap ${readiness.now == null ? "text-sdc-gray-400" : "text-sdc-navy"}`,
              title: readiness.title,
            }
          : {
              pct: p,
              barClassName: linesBar(p),
              label: `${p}%`,
              labelClassName: `w-9 ${linesText(p)}`,
              title: `${p}% received: ${countsText(counts)}. By value, ${valuePct}% has arrived (${usdExact(money.received)} of ${usdExact(money.ordered)})`,
            }
      }
      columns={columns}
      rows={listed}
      // A PO under two assemblies is two rows: keyed by both, so each opens on its own.
      rowKey={({ row, assembly, jobId }) => (assembly == null && !byProject ? row.poNumber : `${row.poNumber}\u0000${byProject ? (jobId ?? "") : ""}\u0000${assembly ?? ""}`)}
      onRowClick={(po) => onOpenPo(po.row)}
      rowTitle={({ row }) => `Open PO ${row.poNumber}: its lines, and what they do for the build`}
      sort={poSort}
      onSort={onPoSort}
      // Split by assembly (2026-12-04, by request): the BOM's tree, section down to sub-assembly,
      // the POs at the bottom (by supplier there when Split by supplier is on too). On supplier
      // cards the job's heading is on top: an assembly is one job's.
      groupTree={
        byAssembly
          ? {
              path: (c) => (byProject ? [c.jobId ?? "", ...byAssembly.pathOf(c.assembly ?? "", c.jobId)] : byAssembly.pathOf(c.assembly ?? "")),
              label: (path, rows) => (byProject && path.length === 1 ? byProject.label(path[0], rows) : byAssembly.label(path[path.length - 1], rows)),
              title: (path, rows) => (byProject && path.length === 1 ? byProject.title(path[0], rows) : byAssembly.title(path[path.length - 1], rows)),
              order: (path) => (byProject && path.length === 1 ? 0 : byAssembly.order(path[path.length - 1], byProject ? path[0] : undefined)),
              leaf: !byProject && bySupplier ? supplierGroups : undefined,
            }
          : undefined
      }
      groupBy={
        // Supplier cards split by project (2026-12-03, by request): a heading per job.
        byProject ? { key: (c) => c.jobId ?? "", label: byProject.label, title: byProject.title } : bySupplier ? supplierGroups : undefined
      }
      foldDefault={foldDefault}
    />
  );
}

// ── A card heading's figures in columns (2026-12-04, by request) ──────────────────────────
// The name takes what's left; the POs, the readiness and "100% by" each have a set width at
// the right, so they line up down a card whatever a heading's indent or name. `when` null: no
// date column (a heading with no tree under it); empty: the column kept, blank, to stay aligned.
function HeadCols({ name, pos, ready, when, whenTip }: { name: ReactNode; pos: ReactNode; ready?: ReactNode; when?: ReactNode | null; whenTip?: string }) {
  return (
    <span className="flex w-full items-center gap-3">
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="w-12 shrink-0 text-right font-normal tabular-nums text-sdc-gray-400">{pos}</span>
      <span className="w-[8.5rem] shrink-0 text-right font-normal tabular-nums text-sdc-gray-400">{ready}</span>
      {when !== null && (
        <span className="w-[9.5rem] shrink-0 truncate font-normal text-sdc-gray-400" title={whenTip}>
          {when}
        </span>
      )}
    </span>
  );
}

// ── The left column's pieces ─────────────────────────────────────────────────────────────
// A titled block, and a vertical list of choices (one at a time) with a figure on the right:
// the six totals and Deliveries, which no longer fit across a row beside the cards.
function SideGroup({ title, tip, children }: { title: string; tip: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className={CONTROL_LABEL} title={tip}>
        {title}
      </h2>
      {children}
    </section>
  );
}

function OptionList<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: ReactNode; detail?: ReactNode; tone?: "danger"; title?: string; days?: DaysInput }[];
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-0.5">
      {options.map((o) => {
        const on = o.value === value;
        const cls = `flex items-baseline justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-xs motion-interactive ${
          on ? "border-sdc-navy bg-sdc-blue-light/50 font-semibold text-sdc-navy" : "border-transparent text-sdc-gray-600 hover:border-sdc-border hover:bg-white"
        }`;
        // A pick with a number typed in it (Expected in [n] days): a button can't hold an input,
        // so the row is a box and the button stretches over it (after:inset-0) with the input
        // above. Typing in the box picks it too.
        if (o.days)
          return (
            <div key={o.value} title={o.title} className={`relative ${cls}`}>
              <span className="flex min-w-0 items-baseline gap-1">
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => onChange(o.value)}
                  className="shrink-0 text-left after:absolute after:inset-0 after:rounded-md after:content-['']"
                >
                  {o.days.before}
                </button>
                <DaysField days={o.days} onFocus={() => onChange(o.value)} />
                <span className="shrink-0">{o.days.after}</span>
              </span>
              {o.detail != null && <span className="shrink-0 tabular-nums">{o.detail}</span>}
            </div>
          );
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            title={o.title}
            className={cls}
          >
            <span className="min-w-0 truncate">{o.label}</span>
            {o.detail != null && <span className={`shrink-0 tabular-nums ${o.tone === "danger" ? "font-semibold text-red-700" : ""}`}>{o.detail}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** The number typed in an OptionList pick: "Expected in [7] days". */
type DaysInput = { before: string; after: string; value: number; onChange: (n: number) => void; max: number; label: string };

// The typed n. What's typed shows as typed; a whole number from 1 to `max` applies at once,
// anything else goes back to the last good one on leaving the box. The arrow keys step it.
function DaysField({ days, onFocus }: { days: DaysInput; onFocus?: () => void }) {
  const [draft, setDraft] = useState(String(days.value));
  // n changed from outside (restored from this browser, or typed in the other box: Basic and
  // Advanced share it): show it. A valid number typed here is the same n, so nothing jumps.
  const [shown, setShown] = useState(days.value);
  if (days.value !== shown) {
    setShown(days.value);
    setDraft(String(days.value));
  }
  return (
    <input
      type="number"
      inputMode="numeric"
      min={1}
      max={days.max}
      step={1}
      aria-label={days.label}
      value={draft}
      onFocus={onFocus}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() !== "" && Number.isInteger(n) && n >= 1 && n <= days.max) days.onChange(n);
      }}
      onBlur={() => setDraft(String(days.value))}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      className="relative z-10 w-9 rounded border border-sdc-border bg-white px-1 py-0 text-center text-xs font-semibold tabular-nums text-sdc-navy [appearance:textfield] focus:border-sdc-navy focus:outline-none [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
    />
  );
}

// Advanced's checkboxes: any number ticked, each with the POs it would leave and hover text.
// (Basic's Has tracking box too, where a count is "with the pick below": `countOf`.)
function CheckList({
  label,
  options,
  selected,
  onToggle,
  countOf = "with the other ticks",
}: {
  label: string;
  options: { id: string; label: string; count: number | undefined; tip: string }[];
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  countOf?: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-0.5">
      {options.map((o) => {
        const on = selected.has(o.id);
        const title = `${o.tip}. ${o.count ?? 0} ${o.count === 1 ? "PO" : "POs"} ${countOf}. Click to ${on ? "untick" : "tick"}`;
        const cls = `flex items-baseline gap-2 rounded-md border px-2 py-1 text-left text-xs motion-interactive ${
          on ? "border-sdc-navy bg-sdc-blue-light/50 font-semibold text-sdc-navy" : "border-transparent text-sdc-gray-600 hover:border-sdc-border hover:bg-white"
        }`;
        const count = <span className={`shrink-0 tabular-nums ${o.count ? "" : "text-sdc-gray-400"}`}>{o.count ?? 0}</span>;
        return (
          <button key={o.id} type="button" aria-pressed={on} onClick={() => onToggle(o.id)} title={title} className={cls}>
            <span aria-hidden className="w-3 shrink-0">
              {on ? "☑" : "☐"}
            </span>
            <span className="min-w-0 flex-1 truncate">{o.label}</span>
            {count}
          </button>
        );
      })}
    </div>
  );
}

export function OpenPosClient({
  data,
  schedulerVendorPosUrl,
  initial,
}: {
  data: OpenPosResult;
  schedulerVendorPosUrl?: string;
  /** From the URL (lib/open-pos-url.ts): the view to open on, and what to land on. */
  initial?: { view: View; focus: OpenPosFocus | null };
}) {
  // Basic: one pick, by what the POs still owe or "Here" (POs with parts that have arrived,
  // closed ones included: parts on the shelf whether or not the PO is done). Advanced: checkboxes
  // by category (open-pos-filters.ts), over open POs only, as the page's name says. Each keeps its own picks; only the one showing applies. (2026-11-16: Open /
  // Here was a separate Show switch above them; it is a filter like the rest.)
  const [tile, setTile] = useState<TileId | "here">(DEFAULT_TILE);
  // The Timeline's own Basic pick (TIMELINE_PICKS).
  const [timelineTile, setTimelineTile] = useState<TileId>(DEFAULT_TIMELINE_TILE);
  // Basic's n of "Expected in n days" (kept by Clear filters: it's how far ahead, not a filter
  // on its own), and its Has tracking box, on top of either list's pick (2026-12-03).
  const [soonDays, setSoonDays] = useState(SOON_DAYS_DEFAULT);
  const [trackedOnly, setTrackedOnly] = useState(false);
  const [filterMode, setFilterMode] = useState<FilterMode>("basic");
  const [advState, setAdv] = useState<AdvFilters>(NO_ADV_FILTERS);
  // Every group present: state kept from before a group was added (a page open across an
  // update) has none for it, which is nothing ticked.
  const adv = useMemo(() => ({ ...NO_ADV_FILTERS, ...advState }), [advState]);
  const [view, setViewState] = useState<View>(initial?.view ?? "cards");
  // The view goes into the URL as it changes (no navigation), so a reload or a shared link
  // comes back to it. Writing only `view` drops a landing's job / supplier / po: they were a
  // one-time jump.
  const url = usePaneUrl();
  const setView = (v: View) => {
    setViewState(v);
    url.replaceState(openPosViewParams(v));
  };
  // The Basic pick that applies: the Timeline's on the timeline, else Cards' and Table's.
  const basicTile: TileId | "here" = view === "timeline" ? timelineTile : tile;
  // "here": Basic's Here pick, which lists the Here POs (Cards and Table only; amounts are value received).
  const mode: Mode = filterMode === "basic" && basicTile === "here" ? "here" : "open";
  const toggleAdv = (cat: AdvCategory, id: string) =>
    setAdv((a) => {
      const n = new Set(a[cat]);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return { ...a, [cat]: n };
    });
  const [query, setQuery] = useState("");
  // What the Timeline lands on (2026-11-30): the last card or PO opened elsewhere, a "See on
  // timeline" click, or the URL's job / supplier / po. Held by both its keys, so it lands
  // whichever way the groups are: by project (`job`) or by supplier (`supplier`). `seq` makes
  // each new landing a new one, even on the same group.
  const [focus, setFocus] = useState<Focus | null>(() => focusFromUrl(initial?.focus ?? null, data.rows));
  const focusOn = (f: Omit<Focus, "seq">) => setFocus((cur) => ({ ...f, seq: (cur?.seq ?? 0) + 1 }));
  const [groupBy, setGroupBy] = useState<GroupBy>(initial?.focus?.kind === "suppliers" ? "suppliers" : "projects");
  // The PO open in the panel, and which of its jobs' BOM the panel shows (the card's job on a
  // project card or timeline row, otherwise the PO's first job). Opened from Cards or the
  // Table, it is also where the Timeline lands next (not from the Timeline itself: it is there).
  const [openPo, setOpenPo] = useState<{ row: OpenPoRow; jobId: string } | null>(null);
  const openRow = (row: OpenPoRow, jobId?: string) => {
    const job = jobId ?? row.jobIds[0];
    setOpenPo({ row, jobId: job });
    if (view !== "timeline") focusOn({ job, supplier: supplierKey(row), po: row.poNumber });
  };
  // The card open in the details panel, by its key (job number or supplier name). Looked up in
  // the current cards each render, so it follows the filters. Hidden while the Table's or
  // Timeline's PO panel is open (two drawers would both close on Escape), and back when it closes.
  const [openCard, setOpenCardState] = useState<{ kind: GroupBy; key: string } | null>(null);
  // The PO picked in the card's panel (2026-12-04): a PO row clicked on the card, or one picked in
  // the panel's list; null is the card's overview.
  const [cardPo, setCardPo] = useState<string | null>(null);
  const setOpenCard = (c: { kind: GroupBy; key: string } | null, po: string | null = null) => {
    setOpenCardState(c);
    setCardPo(c ? po : null);
    if (c) focusOn(c.kind === "projects" ? { job: c.key, ...(po ? { po } : {}) } : { supplier: c.key, ...(po ? { po } : {}) });
  };
  const [sort, setSort] = useState<CardSort>("name");
  // The Timeline's own group order (2026-11-30): Needed soonest first, so what the build needs
  // next is on top. Cards keep theirs (Job number, by request 2026-11-18).
  const [timelineSort, setTimelineSort] = useState<TimelineGroupSort>("needed");
  // One PO order for every card: clicking a column header in any card sorts them all.
  const [poSort, setPoSort] = useState<ListCardSort | null>(DEFAULT_PO_SORT);
  // On by default (2026-11-16, by request): a project's POs under their supplier.
  const [bySupplier, setBySupplier] = useState(true);
  const [dotsBy, setDotsBy] = useState<DotsBy>("status");
  const onPoSort = (id: string) => setPoSort((s) => nextPoSort(s, id));
  // Project cards have a Supplier column unless they are split by supplier; supplier cards
  // never do. An order by a column that just went away falls back to the default.
  const supplierColumn = groupBy === "projects" && !bySupplier;
  const dropSupplierSort = () => setPoSort((s) => (s?.id === "supplier" ? null : s));
  const chooseGroupBy = (g: GroupBy) => {
    setLandingKeep(null);
    setGroupBy(g);
    if (g === "suppliers") dropSupplierSort();
    // A card order the other grouping doesn't have (readiness is a job's, amount stays with
    // suppliers) goes back to the default.
    if (!(g === "projects" ? PROJECT_SORTS : SUPPLIER_SORTS).includes(sort)) setSort("name");
  };
  const toggleBySupplier = () => {
    setBySupplier((v) => !v);
    dropSupplierSort();
  };

  // The BOM's required dates, for every line still to arrive: the cards' and table's Needed
  // column and the timeline's lines. Read once the page is up (the cards show them now, so no
  // longer only when the Timeline is opened); the page draws first and they fill in.
  const [required, setRequired] = useState<{ state: RequiredState; byLine: ReadonlyMap<string, string> }>({ state: "loading", byLine: new Map() });
  useEffect(() => {
    let live = true;
    const ids = data.rows.flatMap((r) => r.items.filter((l) => l.quantity > 0 && !(l.receivedQty != null && l.receivedQty >= l.quantity)).map((l) => l.lineId));
    loadOpenPoRequiredDates(ids)
      .then((res) => live && setRequired(res.ok ? { state: "ok", byLine: new Map(Object.entries(res.byLine)) } : { state: "failed", byLine: new Map() }))
      .catch(() => live && setRequired({ state: "failed", byLine: new Map() }));
    return () => {
      live = false;
    };
  }, [data.rows]);

  // When each line last had something received (the receiver log), for the timeline's green tick
  // on a partly received PO. Read once the page is up, for open POs' lines with a receipt.
  const [receivedByLine, setReceivedByLine] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    let live = true;
    const ids = data.rows.flatMap((r) => r.items.filter((l) => l.quantity > 0 && (l.receivedQty ?? 0) > 0).map((l) => l.lineId));
    loadOpenPoReceivedDates(ids)
      .then((res) => live && res.ok && setReceivedByLine(new Map(Object.entries(res.byLine))))
      // No dates, no ticks: the rest of the timeline does not depend on them.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [data.rows]);

  // Each PO's tracking numbers (Total ETO, else the Scheduler's Vendor POs), for the Tracking
  // column and the tracking filters. Read once the page is up, for every open PO; they show
  // loading until then.
  // schedulerOk: false when the Scheduler (the backup source) couldn't be read: Total ETO's numbers only.
  const [tracking, setTracking] = useState<{ state: RequiredState; byPo: ReadonlyMap<string, PoTrackingNumbers>; schedulerOk: boolean }>({
    state: "loading",
    byPo: new Map(),
    schedulerOk: true,
  });
  const trackedPos = useMemo(() => new Set(tracking.byPo.keys()), [tracking.byPo]);
  useEffect(() => {
    let live = true;
    loadOpenPoTracking(data.rows.map((r) => r.poNumber))
      .then(
        (res) =>
          live &&
          setTracking(res.ok ? { state: "ok", byPo: new Map(Object.entries(res.byPo)), schedulerOk: res.schedulerOk } : { state: "failed", byPo: new Map(), schedulerOk: true }),
      )
      .catch(() => live && setTracking({ state: "failed", byPo: new Map(), schedulerOk: true }));
    return () => {
      live = false;
    };
  }, [data.rows]);

  // Split by assembly (2026-12-03, by request): each job's assemblies with a part on its open PO
  // lines, from the Build Readiness snapshot (open-pos-assemblies.ts). Read once the page is up,
  // with each job's ItemIDs; a job missing from `byJob` has no snapshot with assemblies yet.
  const [byAssembly, setByAssembly] = useState(false);
  // Supplier cards' Split by project (2026-12-03, by request).
  const [byProject, setByProject] = useState(false);
  // Collapse all / Expand all: how every project card's headings start; `reset` clears the
  // headings opened or shut by hand (ListCard foldDefault).
  const [foldAll, setFoldAll] = useState({ collapsed: false, reset: 0 });
  // Split by assembly on: the tree opens on its top level, even after an Expand all pressed for
  // the supplier headings (2026-12-04). Reset 0 is "never pressed": every heading back to its start.
  const toggleByAssembly = () => {
    if (!byAssembly) setFoldAll({ collapsed: false, reset: 0 });
    setByAssembly((v) => !v);
  };
  // `outdated`: jobs whose readiness a Build Readiness refresh would bring (the pass ran before
  // the deploy that added or changed it): the "needs a refresh" prompt at the top right.
  const [assemblies, setAssemblies] = useState<{ state: RequiredState; byJob: ReadonlyMap<string, JobAssemblies>; outdated: readonly string[] }>({
    state: "loading",
    byJob: new Map(),
    outdated: [],
  });
  useEffect(() => {
    let live = true;
    // Here's POs too (closed ones included): Here can be split by assembly, and a part only on a
    // closed PO, or a job whose POs are all closed, would otherwise read as loose or as no data.
    const byJob = new Map<string, Set<number>>();
    for (const r of [...data.rows, ...data.here]) for (const l of r.items) if (l.itemId != null) byJob.set(l.jobId, (byJob.get(l.jobId) ?? new Set()).add(l.itemId));
    const items = Object.fromEntries([...byJob].map(([j, ids]) => [j, [...ids]]));
    loadOpenPoAssemblies(items)
      .then(
        (res) =>
          live &&
          setAssemblies(res.ok ? { state: "ok", byJob: new Map(Object.entries(res.byJob)), outdated: res.outdated ?? [] } : { state: "failed", byJob: new Map(), outdated: [] }),
      )
      .catch(() => live && setAssemblies({ state: "failed", byJob: new Map(), outdated: [] }));
    return () => {
      live = false;
    };
  }, [data.rows, data.here]);
  // Each job's ItemID → assemblies lookup, and each open PO's place against them ("in",
  // "loose", "nodata") for the Assembly filters. Empty until the assemblies are read.
  const assemblyIndexByJob = useMemo(() => new Map([...assemblies.byJob].map(([j, a]) => [j, assemblyIndex(a.units)])), [assemblies.byJob]);
  // Each job's open lines still to come, per part, for "100% by": from EVERY open PO, not the
  // filtered ones (by request).
  const dueByJob = useMemo(() => new Map([...new Set(data.rows.flatMap((r) => r.jobIds))].map((j) => [j, dueByItem(data.rows, j)])), [data.rows]);
  const dueOf = (jobId: string): ReturnType<typeof dueByItem> => dueByJob.get(jobId) ?? new Map();
  const assemblyOf = useMemo(
    () => (assemblies.state === "ok" ? new Map(data.rows.map((r) => [r.poNumber, assemblyStatusOf(r, assemblyIndexByJob)])) : new Map<string, Set<string>>()),
    [assemblies.state, data.rows, assemblyIndexByJob],
  );
  // Advanced's ticks as they apply: a group whose source is still loading or couldn't be read
  // shows a note in place of its boxes, so its ticks (kept from an earlier visit, say) are left
  // out rather than emptying the page with nothing on screen to untick. They come back with it.
  const advApplied = useMemo(
    () => ({
      ...adv,
      required: required.state === "ok" ? adv.required : NO_ADV_FILTERS.required,
      tracking: tracking.state === "ok" ? adv.tracking : NO_ADV_FILTERS.tracking,
      assembly: assemblies.state === "ok" ? adv.assembly : NO_ADV_FILTERS.assembly,
      looseParts: assemblies.state === "ok" ? adv.looseParts : NO_ADV_FILTERS.looseParts,
    }),
    [adv, required.state, tracking.state, assemblies.state],
  );
  // Which lines' deliveries "readiness once these arrive" counts (2026-12-03, by request): under a
  // pick about when parts arrive (Expected in n days, Late, Advanced's Expected and Timing), only
  // the lines in it; otherwise every line still to come. Here: every line.
  const countsLine = useMemo(
    () =>
      mode !== "open"
        ? undefined
        : readinessLines(
            filterMode === "basic" ? { basic: true, tile: basicTile } : { basic: false, expected: advApplied.expected, timing: advApplied.timing },
            data.asOf,
            soonDays,
          ),
    [mode, filterMode, basicTile, advApplied.expected, advApplied.timing, data.asOf, soonDays],
  );

  // Here has no timeline (nothing to place on it), but the Timeline has its own Basic list
  // without Here (2026-11-20), so every view can always be picked.
  const shownView: View = view;
  // The left column: as tall as its controls, up to a cap, scrolling on its own past it.
  // Beside the Timeline (which fits the window, so the page does not scroll) the cap is
  // measured: down to the window's bottom, above the page's bottom padding. In Cards and Table
  // the page scrolls and the column spends that time pinned 1rem from the top, so the cap is
  // the whole window less 1rem above and below: plain CSS, nothing measured. At the very top
  // of the page its bottom can start a short scroll below the window. (2026-11-17: measured
  // there too, it was capped at the room left under the page header, even once pinned.)
  const sideRef = useRef<HTMLElement>(null);
  const sideHeight = useFillHeight(sideRef, shownView === "timeline", true);
  const sideCap = shownView !== "timeline" ? "calc(var(--app-vh) - 2rem)" : sideHeight ? `${sideHeight}px` : "none";
  // Advanced has no Money pick: the cards show All open's amount (left to invoice).
  const cur = mode === "here" ? HERE_TILE : filterMode === "advanced" ? TILES[0] : soonTile(TILES.find((t) => t.id === basicTile) ?? TILES[0], soonDays, data.asOf);
  const metric = cur.metric;
  // Every loaded job, not only those with open POs: a closed PO can be on a job with nothing open.
  const jobName = useMemo(() => new Map(data.allJobs.map((j) => [j.jobId, j.jobName])), [data.allJobs]);

  // What the search box looks through, per PO: its number, supplier, the jobs it charges
  // (number and name) and the parts on its lines. The app's table search rule (searchRows):
  // a PO shows when it contains every word typed, in any of these, in any order.
  const searchIn = useMemo(
    (): TableColumnLogic<OpenPoRow>[] => [
      { id: "po", value: (r) => r.poNumber },
      { id: "supplier", value: (r) => r.suppliers.join(" ") },
      { id: "jobs", value: (r) => r.jobIds.map((j) => `${j} ${jobName.get(j) ?? ""}`).join(" ") },
      { id: "parts", value: (r) => r.items.map((l) => `${l.partNumber ?? ""} ${l.description ?? ""}`).join(" ") },
    ],
    [jobName],
  );

  // Deliveries: a PO is Coming while any of its part lines is still expected (today on, or no
  // date), Outstanding while any is past its expected date. A PO can be both.
  // What the Advanced tests need beyond the PO: today, the BOM's required dates, job statuses.
  const advCtx = useMemo(
    () => ({ today: data.asOf, requiredByLine: required.byLine, jobStatus: new Map(data.allJobs.map((j) => [j.jobId, j.status])), trackedPos, assemblyOf, soonDays }),
    [data.asOf, required.byLine, data.allJobs, trackedPos, assemblyOf, soonDays],
  );
  // Advanced's Expected choices: before today, in n days (Basic's n), later, no date.
  const expectedOpts = useMemo(() => expectedOptions(data.asOf, soonDays), [data.asOf, soonDays]);
  // Advanced's job-status choices: every status of a loaded job.
  const statusOptions = useMemo(() => [...new Set(data.allJobs.map((j) => j.status))].sort(), [data.allJobs]);

  // ── Filters and layout kept per browser (open-pos-prefs.ts, 2026-12-03, by request) ──────
  // Restored once, after the first render: localStorage isn't there on the server, so reading it
  // in useState would make the hydration render disagree. Saved on every change after that,
  // never before (`restored`), so the defaults of the first render can't overwrite what's kept.
  // A landing on a job or supplier (the URL) keeps its own grouping.
  const [restored, setRestored] = useState(false);
  // Arrived on a job or supplier by link: the grouping and card order kept from before, saved in
  // place of the landing's until the user picks a grouping or an order themselves.
  const [landingKeep, setLandingKeep] = useState<{ groupBy?: string; sort?: string } | null>(null);
  useEffect(() => {
    const p = readOpenPosPrefs(
      {
        tile: ["soon", "notReceived", "late", "here", "all"],
        timelineTile: TIMELINE_PICKS,
        filterMode: ["basic", "advanced"],
        groupBy: ["projects", "suppliers"],
        sort: (g) => (g === "projects" ? PROJECT_SORTS : SUPPLIER_SORTS),
        timelineSort: TIMELINE_SORTS,
        dotsBy: ["status", "required"],
        adv: {
          received: ADV_OPTIONS.received.map((o) => o.id),
          timing: ADV_OPTIONS.timing.map((o) => o.id),
          invoiced: ADV_OPTIONS.invoiced.map((o) => o.id),
          required: ADV_OPTIONS.required.map((o) => o.id),
          expected: expectedOptions(data.asOf, SOON_DAYS_DEFAULT).map((o) => o.id),
          tracking: ADV_OPTIONS.tracking.map((o) => o.id),
          assembly: ADV_OPTIONS.assembly.map((o) => o.id),
          looseParts: ADV_OPTIONS.looseParts.map((o) => o.id),
          jobStatus: statusOptions,
        },
      },
      initial?.focus ? groupBy : "projects",
    );
    /* eslint-disable react-hooks/set-state-in-effect -- a one-time restore after hydration, as ProjectViewsMenu.tsx does */
    if (p.tile) setTile(p.tile as TileId | "here");
    if (p.timelineTile) setTimelineTile(p.timelineTile as TileId);
    if (p.soonDays != null) setSoonDays(p.soonDays);
    if (p.trackedOnly != null) setTrackedOnly(p.trackedOnly);
    if (p.filterMode) setFilterMode(p.filterMode as FilterMode);
    if (p.adv) setAdv({ ...NO_ADV_FILTERS, ...Object.fromEntries(Object.entries(p.adv).map(([k, ids]) => [k, new Set(ids)])) });
    if (p.groupBy && !initial?.focus) setGroupBy(p.groupBy as GroupBy);
    if (p.sort && (!initial?.focus || (groupBy === "projects" ? PROJECT_SORTS : SUPPLIER_SORTS).includes(p.sort as CardSort))) setSort(p.sort as CardSort);
    if (p.timelineSort) setTimelineSort(p.timelineSort as TimelineGroupSort);
    if (p.bySupplier != null) setBySupplier(p.bySupplier);
    if (p.byAssembly != null) setByAssembly(p.byAssembly);
    if (p.byProject != null) setByProject(p.byProject);
    if (p.dotsBy) setDotsBy(p.dotsBy as DotsBy);
    // A landing's grouping is for this visit: what was kept stays kept (see `landingKeep`).
    if (initial?.focus) setLandingKeep({ groupBy: p.groupBy, sort: p.sort });
    setRestored(true);
    /* eslint-enable react-hooks/set-state-in-effect */
    // Once, on arrival: later changes are the user's own and are saved below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // How many POs each box would leave, on top of the search and the other groups' ticks.
  const advCount = useMemo(
    () =>
      advCounts(searchRows(data.rows, searchIn, query), advApplied, advCtx, {
        received: ADV_OPTIONS.received.map((o) => o.id),
        timing: ADV_OPTIONS.timing.map((o) => o.id),
        invoiced: ADV_OPTIONS.invoiced.map((o) => o.id),
        required: ADV_OPTIONS.required.map((o) => o.id),
        expected: expectedOpts.map((o) => o.id),
        tracking: ADV_OPTIONS.tracking.map((o) => o.id),
        assembly: ADV_OPTIONS.assembly.map((o) => o.id),
        looseParts: ADV_OPTIONS.looseParts.map((o) => o.id),
        jobStatus: statusOptions,
      }),
    [data.rows, searchIn, query, advApplied, advCtx, expectedOpts, statusOptions],
  );

  // Basic's Has tracking box narrows the open POs under either list's pick. Here isn't read for
  // tracking (open POs only), so it doesn't apply there.
  // Only once tracking is read: until then (or if it can't be) the box is a note, nothing to untick.
  const trackFilter = filterMode === "basic" && mode === "open" && trackedOnly && tracking.state === "ok";
  const shown = useMemo(
    () =>
      searchRows(
        mode === "here"
          ? data.here
          : filterMode === "basic"
            ? data.rows.filter(
                (r) =>
                  inTile(r, basicTile as TileId, advCtx, soonDays) &&
                  (!trackFilter || trackedPos.has(r.poNumber)),
              )
            : data.rows.filter((r) => advMatch(r, advApplied, advCtx)),
        searchIn,
        query,
      ),
    [mode, data.rows, data.here, filterMode, basicTile, advApplied, advCtx, soonDays, trackFilter, trackedPos, searchIn, query],
  );

  // Each pick's POs, value and jobs, with Basic's Has tracking box applied when ticked, so a count
  // is what picking it lists. `tracked`: how many of the pick's POs have tracking.
  const tiles = useMemo(
    () =>
      TILES.map((t) => {
        const all = data.rows.filter((r) => inTile(r, t.id, advCtx, soonDays));
        const keepTracking = (r: OpenPoRow) => !trackedOnly || tracking.state !== "ok" || trackedPos.has(r.poNumber);
        const rows = all.filter(keepTracking);
        const jobs = new Set(rows.flatMap((r) => jobsFor(r, t.id, data.asOf, required.byLine, soonDays))).size;
        return {
          ...soonTile(t, soonDays, data.asOf),
          value: sumMoney(rows.map((r) => r.money), t.metric),
          pos: rows.length,
          jobs,
          tracked: all.filter((r) => trackedPos.has(r.poNumber)).length,
        };
      }),
    [data.rows, data.asOf, required.byLine, advCtx, soonDays, trackedOnly, tracking.state, trackedPos],
  );
  // The timeline drawing only the rows that arrive after they're required (its Basic pick):
  // on a project row a split PO is dated by that job's lines, so not every row of a listed PO is.
  const onlyAfter = view === "timeline" && filterMode === "basic" && timelineTile === "after";

  // The jobs each shown PO goes under on the project cards (jobsFor), and how many there are.
  const sharePick = sharePickOf(mode, filterMode, basicTile);
  const shownShares = useMemo(
    () => shown.map((row) => ({ row, jobs: new Set(jobsFor(row, sharePick, data.asOf, required.byLine, soonDays)) })),
    [shown, sharePick, data.asOf, required.byLine, soonDays],
  );
  const shownJobs = new Set(shownShares.flatMap((x) => [...x.jobs])).size;

  // One card per job: its own share of each shown PO, its own lines' counts. A share goes on
  // its job's card only when it meets the pick itself (shownShares).
  const projects = useMemo(() => {
    const by = new Map<string, CardPo[]>();
    for (const { row, jobs } of shownShares)
      for (const s of row.shares)
        if (jobs.has(s.jobId))
          by.set(s.jobId, [
            ...(by.get(s.jobId) ?? []),
            {
              row,
              money: s.money,
              counts: lineCounts(row.items, s.jobId),
              dates: poDates(row.items, s.jobId, required.byLine),
              jobId: s.jobId,
            },
          ]);
    return [...by]
      .map(([jobId, pos]) => {
        // The card's readiness now and once its POs arrive (its bar), for the readiness orders.
        const job = assemblies.state === "ok" ? assemblies.byJob.get(jobId)?.job : null;
        const r = job ? assemblyReadiness(job, incomingByItem(pos.map((c) => c.row), jobId, countsLine)) : NO_READINESS;
        return {
          jobId,
          name: jobName.get(jobId) ?? "",
          ...groupCard(pos, metric),
          ready: { now: r.now, after: r.after, by: job ? readyBy(job, dueByJob.get(jobId) ?? new Map()) : null },
        };
      })
      .sort((a, b) => cardOrder(sort, metric, a, b, () => a.jobId.localeCompare(b.jobId, undefined, { numeric: true })));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- data.asOf: without it the React Compiler cannot keep this memo and skips the component (tried 2026-11-16)
  }, [shownShares, metric, sort, jobName, data.asOf, required.byLine, assemblies.state, assemblies.byJob, countsLine, dueByJob]);

  // One card per vendor, whole-PO amounts (a vendor's PO is the vendor's, whichever jobs it charges).
  const suppliers = useMemo(() => {
    const by = new Map<string, CardPo[]>();
    for (const row of shown) {
      const k = row.suppliers.join(", ") || "No supplier";
      by.set(k, [
        ...(by.get(k) ?? []),
        { row, money: row.money, counts: lineCounts(row.items), dates: poDates(row.items, undefined, required.byLine) },
      ]);
    }
    return [...by]
      .map(([name, pos]) => {
        // How much the jobs these POs charge depend on this supplier (open-pos-assemblies.ts).
        const dependence = assemblies.state === "ok" ? supplierDependence(pos.map((p) => p.row), assemblies.byJob, countsLine) : null;
        return { name, jobs: new Set(pos.flatMap((p) => p.row.jobIds)).size, ...groupCard(pos, metric), dependence, dep: dependence?.pct ?? null };
      })
      .sort((a, b) => cardOrder(sort, metric, a, b, () => a.name.localeCompare(b.name)));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- data.asOf: as for projects above
  }, [shown, metric, sort, data.asOf, required.byLine, assemblies.state, assemblies.byJob, countsLine]);

  const tableColumns = useMemo(() => listColumns((r) => poDates(r.items, undefined, required.byLine), required.state, tracking), [required, tracking]);

  // Timeline rows: the same groups and order as the cards, keeping only POs with something
  // still to arrive. Project rows date each PO by that job's own lines.
  const timelineRows = useMemo((): TimelineRow[] => {
    const sub = (pos: TimelinePo[]) => {
      const late = pos.filter((p) => p.dates.expected && p.dates.expected < data.asOf).length;
      const pastNeeded = pos.filter((p) => datesArriveAfter(p.dates)).length;
      return `${pos.length} ${pos.length === 1 ? "PO" : "POs"} to arrive${late ? ` · ${late} late` : ""}${pastNeeded ? ` · ${pastNeeded} past needed` : ""}`;
    };
    const rows: TimelineRow[] =
      groupBy === "projects"
        ? projects.map((p) => {
            const pos = p.pos
              .map((c) => {
                const supplier = c.row.suppliers.join(", ") || "No supplier";
                return {
                  row: c.row,
                  money: c.money,
                  dates: c.dates,
                  other: supplier,
                  group: supplier,
                  jobId: p.jobId,
                  received: lastReceived(c.row.items, receivedByLine, p.jobId),
                };
              })
              .filter((x) => (onlyAfter ? datesArriveAfter(x.dates) : x.dates.outstanding));
            return {
              key: p.jobId,
              label: (
                <a href={jobHref(p.jobId)} className="hover:underline">
                  {p.jobId}
                  {p.name && <span className="font-semibold text-sdc-gray-600"> — {p.name}</span>}
                </a>
              ),
              sublabel: sub(pos),
              title: `Open ${p.jobId}${p.name ? ` (${p.name})` : ""} in Job Details`,
              pos,
            };
          })
        : suppliers.map((s) => {
            const pos = s.pos
              .map((c) => ({ row: c.row, money: c.money, dates: c.dates, other: `Job ${c.row.jobIds.join(", ")}`, received: lastReceived(c.row.items, receivedByLine) }))
              .filter((x) => (onlyAfter ? datesArriveAfter(x.dates) : x.dates.outstanding));
            return { key: s.name, label: s.name, sublabel: sub(pos), title: s.name, pos };
          });
    // In the Timeline's own order (timelineSort), not the cards'. Its amount is the value still
    // to arrive, as its bar and rows show, whatever the cards' Money pick.
    const facts = (r: TimelineRow) => ({
      name: r.key,
      needed: earliestDay(r.pos.map((p) => p.dates.required)),
      next: earliestDay(r.pos.map((p) => p.dates.expected)),
      amount: r.pos.reduce((s, p) => s + p.money.notReceived, 0),
    });
    return rows
      .filter((r) => r.pos.length > 0)
      .map((r) => ({ r, f: facts(r) }))
      .sort((a, b) => timelineGroupOrder(timelineSort, a.f, b.f))
      .map((x) => x.r);
  }, [groupBy, projects, suppliers, data.asOf, receivedByLine, onlyAfter, timelineSort]);
  // Split by assembly on the project timeline (2026-12-04, by request: the cards' switch): each
  // job's BOM tree, where each PO goes (as the cards list it, loose parts dropped by the same
  // filters), each heading's name, order and readiness over everything under it. Kept the same
  // between renders, so the timeline works each project's tree out once.
  const timelineTree = useMemo((): AssemblyTreeSource | undefined => {
    if (groupBy !== "projects" || !byAssembly) return undefined;
    const ok = assemblies.state === "ok";
    const dropLooseHere = filterMode === "advanced" && (advApplied.looseParts.has("exclude") || (advApplied.assembly.size > 0 && !advApplied.assembly.has("loose")));
    return {
      unitFor: (jobId) => (ok ? (assemblies.byJob.get(jobId)?.job ?? null) : null),
      treeFor: (jobId) => {
        const ja = ok ? assemblies.byJob.get(jobId) : undefined;
        if (!ja) return null;
        const index = assemblyIndexByJob.get(jobId) ?? new Map<number, string[]>();
        const nodes = new Map(ja.tree.map((t) => [t.key, t]));
        const units = new Map(ja.units.map((u) => [u.key, u]));
        const rank = new Map(ja.tree.map((t, i) => [t.key, i]));
        return {
          keysOf: (row) => {
            const keys = assemblyKeysOf(row, jobId, index);
            const inOne = keys.filter((k) => !isLooseKey(k));
            return dropLooseHere && inOne.length ? inOne : keys;
          },
          pathOf: (key) => (nodes.has(key) ? treePath(key, nodes) : [key]),
          nameOf: (key) => nodes.get(key)?.label ?? units.get(key)?.label ?? "Loose parts · not on the BOM",
          order: (key) => rank.get(key) ?? (key === NO_ASSEMBLY ? Number.MAX_SAFE_INTEGER : -1),
          baseOf: (key) => nodes.get(key) ?? units.get(key) ?? null,
        };
      },
    };
  }, [groupBy, byAssembly, assemblies.state, assemblies.byJob, assemblyIndexByJob, filterMode, advApplied]);

  // ── Landing on the Timeline (2026-11-30) ─────────────────────────────────────────────
  // The focused group by the current grouping. When the Timeline's pick leaves it out (job
  // 1118 has nothing that arrives after it's required), the pick widens once to Not yet
  // received, and the bar says why. Not while the required dates load: "after" is empty then.
  const focusKey = focus ? (groupBy === "projects" ? focus.job : focus.supplier) : undefined;
  const focusName = focusKey ? (groupBy === "projects" ? `Job ${focusKey}` : focusKey) : "";
  const focusMissing =
    view === "timeline" && !!focus && !!focusKey && required.state !== "loading" && !timelineRows.some((r) => r.key === focusKey);
  const [widened, setWidened] = useState<{ seq: number; from: TileId } | null>(null);
  if (focusMissing && focus && widened?.seq !== focus.seq) {
    // Adjusting state while rendering (React's pattern for a change of input): once per landing.
    setWidened({ seq: focus.seq, from: timelineTile });
    if (filterMode === "basic" && timelineTile !== "notReceived") setTimelineTile("notReceived");
  }
  const focusNotice = !focus || !focusKey || view !== "timeline"
    ? undefined
    : focusMissing && widened?.seq === focus.seq
      ? `${focusName} has nothing still to arrive among the POs shown.`
      : widened?.seq === focus.seq && widened.from !== "notReceived" && filterMode === "basic" && timelineTile === "notReceived"
        ? `${focusName} has no POs${trackFilter ? " with tracking" : ""} that ${widened.from === "late" ? "are late" : "arrive after they're required"}, so this shows every PO still to arrive${trackFilter ? " with tracking" : ""}.`
        : undefined;
  // Save the filters and layout picks on every change once restored (see `restored` above).
  // Not the one-visit changes: a landing's grouping (`landingKeep`), and the Timeline pick a
  // landing widened to Not yet received (`widened`), which saves as the pick it widened from.
  useEffect(() => {
    if (!restored) return;
    const widenedPick = widened && focus && widened.seq === focus.seq && timelineTile === "notReceived" ? widened.from : timelineTile;
    writeOpenPosPrefs({
      tile,
      timelineTile: widenedPick,
      soonDays,
      trackedOnly,
      filterMode,
      adv: Object.fromEntries(Object.entries(adv).map(([k, ids]) => [k, [...ids]])),
      groupBy: landingKeep ? landingKeep.groupBy : groupBy,
      sort: landingKeep ? landingKeep.sort : sort,
      timelineSort,
      bySupplier,
      byAssembly,
      byProject,
      dotsBy,
    });
  }, [restored, tile, timelineTile, widened, focus, soonDays, trackedOnly, filterMode, adv, landingKeep, groupBy, sort, timelineSort, bySupplier, byAssembly, byProject, dotsBy]);

  // "See on timeline" (a card's drawer, a PO's panel): close it, switch, and land there.
  const seeOnTimeline = (f: Omit<Focus, "seq">) => {
    focusOn(f);
    setOpenCardState(null);
    setOpenPo(null);
    setView("timeline");
  };


  if (data.rows.length === 0 && data.here.length === 0) {
    return <div className={card()}>No open purchase orders on Active or HeadStart projects as of {fmtDate(data.asOf)}.</div>;
  }

  const searching = query.trim() !== "";
  const basicDefault = view === "timeline" ? DEFAULT_TIMELINE_TILE : DEFAULT_TILE;
  const filtered = searching || (filterMode === "basic" ? basicTile !== basicDefault || trackFilter : advActive(adv));
  const total = mode === "here" ? data.here.length : data.rows.length;
  const clearFilters = () => {
    setTile(DEFAULT_TILE);
    setTimelineTile(DEFAULT_TIMELINE_TILE);
    setTrackedOnly(false);
    setAdv(NO_ADV_FILTERS);
    setQuery("");
  };
  const cardCount = groupBy === "projects" ? projects.length : suppliers.length;
  // ── The orders' words: what each choice is called and what it does, on hover ─────────
  // Basic's Has tracking box, above either list: narrows the pick below to POs with a tracking
  // number. Its count is how many of that pick's POs have one. Here: not read, so not offered.
  const pickTile = mode === "open" ? tiles.find((t) => t.id === basicTile) : undefined;
  const trackingBox =
    tracking.state !== "ok" ? (
      <span className="text-note text-sdc-gray-400" title={BASIC_TRACKING_TIP}>
        {tracking.state === "loading" ? "Loading tracking from Total ETO…" : "Tracking couldn't be read from Total ETO"}
      </span>
    ) : !pickTile ? (
      <span className="text-note text-sdc-gray-400" title="Tracking is read for open POs only, so Here isn't narrowed by it">
        Has tracking: open POs only
      </span>
    ) : (
      <CheckList
        label="Has tracking"
        options={[
          {
            id: "has",
            label: "Has tracking",
            count: pickTile.tracked,
            tip: `${BASIC_TRACKING_TIP}${tracking.schedulerOk ? "" : ". The Scheduler couldn't be read, so this is Total ETO only"}`,
          },
        ]}
        selected={trackedOnly ? new Set(["has"]) : new Set<string>()}
        onToggle={() => setTrackedOnly((v) => !v)}
        countOf={`of ${pickTile.label}`}
      />
    );
  const things = shownView === "timeline" ? "groups" : "cards";
  // The amount the "Biggest amount first" choices sort by: the Money pick (Open), or the value
  // that has arrived (Here).
  const amountName = mode === "here" ? "value here (received, at PO price)" : `${cur.short.toLowerCase()}, the amount picked under Money`;
  const sortLabel = (id: TimelineGroupSort | CardSort) =>
    id === "needed"
      ? "Needed soonest"
      : id === "soonest"
        ? "Soonest to 100%"
        : id === "least"
          ? "Least ready first"
          : id === "depends"
            ? "Most depended on"
          : id === "next"
            ? "Most overdue first"
            : id === "amount"
              ? "Biggest amount first"
              : groupBy === "projects"
                ? "Job number"
                : "Supplier A–Z";
  const sortTip = (id: TimelineGroupSort | CardSort) =>
    id === "needed"
      ? shownView === "timeline"
        ? "The groups whose earliest BOM required date, among their POs still to arrive, comes soonest go first: what the build needs next. Inside each, the PO needed soonest first. Groups with no required date go last"
        : "The jobs whose earliest BOM required date, among the POs on their card still to arrive, comes soonest go first: what the build needs next. Cards with no required date go last"
      : id === "soonest"
        ? "Jobs reaching 100% soonest on their open POs first, then those that can't yet, the furthest along first."
        : id === "least"
          ? "The jobs with the lowest readiness now go first: the solid part of the bar, the same figure as Build Readiness. It doesn't change with the filters. Ties go to the bigger gain; jobs with no readiness data go last"
          : id === "depends"
            ? "The suppliers the build waits on most go first: the biggest share of what their POs' jobs still miss that their POs bring (the bar). It follows the filters. Suppliers with no readiness data go last"
            : id === "next"
      ? `The ${things} whose oldest undelivered line was due longest ago come first, then those with the soonest delivery still to come. Those with everything here go last`
      : id === "amount"
        ? `Largest ${amountName} first`
        : groupBy === "projects"
          ? "In job number order, lowest first"
          : "Alphabetical by supplier name";
  const poSortTip = (id: string) =>
    id === "expected"
      ? "Inside each card, the PO whose undelivered line was due longest ago first, then the soonest still to come. POs with everything here go last"
      : id === "needed"
        ? "The PO that arrives latest against the BOM's required date first (most days after its Required date first). POs with no required date go last"
        : id === "amount"
          ? `Largest ${amountName} first`
          : "In PO number order";
  // Which choice the current order is: "" when a column header has sorted the cards some other way.
  const poSortChoice =
    poSort == null ? "amount" : (PO_SORTS.find((s) => s.id === poSort.id && PO_SORT_FIRST[s.id] === poSort.dir)?.id ?? "");
  const choosePoSort = (id: string) => setPoSort({ id, dir: PO_SORT_FIRST[id] ?? "asc" });
  // Split by assembly / project: Cards view only (Timeline and Table don't split by them). On
  // project cards, assembly then supplier; on supplier cards (2026-12-03, by request), project
  // then assembly: an assembly is one job's, so it always sits inside its project there.
  const splitByAssembly = byAssembly && shownView === "cards";
  const splitByProject = groupBy === "suppliers" && shownView === "cards" && (byProject || byAssembly);
  // A project card's assembly headings: each assembly's readiness now, and once the POs listed
  // under it arrive (the card's POs are the ones shown: the filters apply). Keys other than an
  // assembly's: NO_ASSEMBLY, and two that stand in while there are no assemblies to show.
  const ASSEMBLY_WAIT = "\u0001wait";
  const ASSEMBLY_NO_DATA = "\u0001none";
  // With loose parts excluded (Advanced's Exclude loose parts, or Assembly ticks without Loose
  // parts), a PO that is partly in assemblies is listed under those only, not under its
  // loose-parts headings as well. Basic shows every PO, loose parts included (2026-12-04).
  const dropLoose =
    filterMode === "advanced" && (advApplied.looseParts.has("exclude") || (advApplied.assembly.size > 0 && !advApplied.assembly.has("loose")));
  /** When Build Readiness last read a job's BOM, for hover text: "Dec 3, 2:34 PM". */
  const asOfText = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  // "100% by" in a few words, and in one sentence for hover text (2026-12-04; by request, brief).
  // "Not covered": not on an open PO, or not for enough (ordered short, or only on closed POs).
  const readyWords = (r: ReadyBy): { short: string; long: string } => {
    const n = (k: number) => `${k} ${k === 1 ? "part" : "parts"}`;
    if (r.kind === "ready") return { short: "", long: "Everything it needs is in hand." };
    if (r.kind === "date") {
      const day = shortDay(r.date, data.asOf.slice(0, 4));
      return r.date < data.asOf
        ? { short: `100% by ${day} (overdue)`, long: `Its last part was expected ${fmtDate(r.date)} and hasn't arrived.` }
        : { short: `100% by ${day}`, long: `Reaches 100% on ${fmtDate(r.date)}, when its last part is expected.` };
    }
    if (r.kind === "undated") return { short: "100% date unknown", long: `Its open POs cover it, but ${n(r.parts)} have no expected date.` };
    return { short: `${n(r.parts)} not covered`, long: `${n(r.parts)} it needs aren't on an open PO for enough.` };
  };
  const assemblyHeadsFor = (jobId: string, pos: CardPo[]): AssemblyHeads => {
    const job = assemblies.byJob.get(jobId);
    const index = assemblyIndexByJob.get(jobId) ?? new Map<number, string[]>();
    const keysOf = (row: OpenPoRow) => {
      const keys = assemblyKeysOf(row, jobId, index);
      const inOne = keys.filter((k) => !isLooseKey(k));
      return dropLoose && inOne.length ? inOne : keys;
    };
    const units = new Map(job?.units.map((u) => [u.key, u]) ?? []);
    // The tree (2026-12-04): each heading over everything under it. A copy older than version 2
    // has none: the assemblies are then listed flat, each over its own parts, as before.
    const tree = job?.tree ?? [];
    const nodes = new Map(tree.map((t) => [t.key, t]));
    const rank = new Map(tree.map((t, i) => [t.key, i]));
    const figuresOf = (key: string) => nodes.get(key) ?? units.get(key);
    const incoming = incomingByItem(pos.map((c) => c.row), jobId, countsLine);
    const asOf = job ? asOfText(job.computedAt) : "";
    // A heading's rows can list a PO twice (under two assemblies below it): counted once.
    const poCount = (rows: CardPo[]) => {
      const n = new Set(rows.map((c) => c.row.poNumber)).size;
      return `${n} ${n === 1 ? "PO" : "POs"}`;
    };
    const nameOf = (key: string) =>
      key === ASSEMBLY_WAIT
        ? assemblies.state === "loading"
          ? "Loading assemblies from Build Readiness…"
          : "Assemblies couldn't be read from Build Readiness"
        : key === ASSEMBLY_NO_DATA
          ? "No assemblies for this job in Build Readiness yet"
          : (figuresOf(key)?.label ?? "Loose parts · not on the BOM");
    return {
      keysOf: (c) => (assemblies.state !== "ok" ? [ASSEMBLY_WAIT] : !job ? [ASSEMBLY_NO_DATA] : keysOf(c.row)),
      pathOf: (key) => (nodes.has(key) ? treePath(key, nodes) : [key]),
      nameOf,
      // The BOM's order; not on the BOM last.
      order: (key) => rank.get(key) ?? (key === NO_ASSEMBLY ? Number.MAX_SAFE_INTEGER : -1),
      label: (key, rows) => {
        const unit = figuresOf(key);
        const r = unit ? assemblyReadiness(unit, incoming) : null;
        const ready = unit ? readyWords(readyBy(unit, dueOf(jobId))) : null;
        return (
          <HeadCols
            name={nameOf(key)}
            pos={poCount(rows)}
            ready={
              r?.now != null && (
                <>
                  Ready <span className={`font-semibold ${linesText(r.now)}`}>{r.now}%</span>
                  {r.after != null && r.after !== r.now && (
                    <>
                      {" → "}
                      <span className={`font-semibold ${linesText(r.after)}`}>{r.after}%</span>
                    </>
                  )}
                </>
              )
            }
            when={ready?.short ?? ""}
            whenTip={ready?.long}
          />
        );
      },
      title: (key, rows) => {
        const unit = figuresOf(key);
        // One sentence each (2026-12-04, by request). The date column has its own hover (`when`).
        if (key === ASSEMBLY_WAIT) return "Assemblies come from Build Readiness.";
        if (key === ASSEMBLY_NO_DATA) return "Build Readiness has no assemblies for this job yet.";
        if (!unit) return "POs still owing parts that aren't on this job's BOM, often a data error worth checking with the buyer.";
        const r = assemblyReadiness(unit, incoming);
        const whose = nodes.has(key) ? "of everything under it" : "of its own parts";
        return `${r.now}% ${whose} in hand now, ${r.after}% once these ${poCount(rows)} arrive (Build Readiness, ${asOf}).`;
      },
    };
  };
  // A project card's bar (2026-12-03, by request): the job's readiness now, Build Readiness's
  // own figure, and once the POs on the card arrive. The top layer means the same for every
  // pick, what these POs add; the hover says which POs those are.
  const jobReadinessFor = (jobId: string, pos: CardPo[]): { now: number | null; after: number | null; title: string; ready?: string } => {
    if (assemblies.state !== "ok")
      return {
        now: null,
        after: null,
        title: assemblies.state === "loading" ? "Loading job readiness from Build Readiness…" : "Job readiness couldn't be read from Build Readiness",
      };
    const job = assemblies.byJob.get(jobId);
    if (!job?.job)
      return {
        now: null,
        after: null,
        title:
          "No job readiness in Build Readiness yet (it covers Active jobs with a released BOM).",
      };
    const r = assemblyReadiness(job.job, incomingByItem(pos.map((c) => c.row), jobId, countsLine));
    const n = `${pos.length} ${pos.length === 1 ? "PO" : "POs"} on this card`;
    // Says which lines count when the pick narrows them (countsLine).
    const which = !countsLine
      ? `the ${n}`
      : filterMode === "basic" && basicTile === "soon"
        ? `the lines of the ${n} expected ${soonRange(data.asOf, soonDays)}`
        : filterMode === "basic" && basicTile === "late"
          ? `the late lines of the ${n}`
          : `the lines of the ${n} that match the Expected and Timing ticks`;
    // When the job reaches 100% on all its open POs (2026-12-04, by request).
    const ready = readyWords(readyBy(job.job, dueOf(jobId)));
    // One sentence (2026-12-04, by request: hover text brief); the date is beside the bar.
    return {
      now: r.now,
      after: r.after,
      title:
        r.after != null && r.now != null && r.after > r.now
          ? `${r.now}% of the job in hand now, ${r.after}% once ${which}${trackFilter ? " (with tracking)" : ""} arrive.`
          : `${r.now}% of the job in hand now; nothing it needs comes on ${which}.`,
      ready: ready.short || undefined,
    };
  };
  // A supplier card's bar (2026-12-03, by request): how much the jobs its POs charge depend on
  // it, with each job's readiness now → once this supplier's POs arrive on hover.
  const supplierDependenceText = (name: string, d: SupplierDependence | null): { pct: number | null; title: string } => {
    if (assemblies.state !== "ok" || !d)
      return {
        pct: null,
        title: assemblies.state === "failed" ? "Readiness couldn't be read from Build Readiness" : "Loading readiness from Build Readiness…",
      };
    if (!d.jobs.length)
      return { pct: null, title: "None of the jobs these POs charge has readiness in Build Readiness yet (it covers Active jobs, not HeadStart)" };
    const per = d.jobs
      .map((j) => {
        const gain = (j.after ?? 0) - (j.now ?? 0);
        return `${j.jobId}${jobName.get(j.jobId) ? ` · ${jobName.get(j.jobId)}` : ""}: ${j.now}% → ${j.after}%${gain > 0 ? ` (+${gain})` : ""}`;
      })
      .join("; ");
    const qty = (x: number) => x.toLocaleString(undefined, { maximumFractionDigits: 1 });
    const n = `${d.jobs.length} ${d.jobs.length === 1 ? "job" : "jobs"}`;
    return {
      pct: d.pct,
      title: `${
        d.pct == null
          ? `Nothing is missing on the ${n} these POs charge`
          : `${d.pct}% of missing: of everything still missing on the ${n} these POs charge (${qty(d.missingQty)}, by quantity, from Build Readiness's BOM), ${name}'s POs here bring ${qty(d.bringsQty)} once they arrive`
      }. Job readiness now → once they arrive: ${per}${
        d.noData.length ? `. No readiness data for ${d.noData.join(", ")}, left out` : ""
      }. It follows the filters, like the light part of the project cards' bar`,
    };
  };
  // Supplier cards split by project (2026-12-03, by request): each PO once per job it charges,
  // with that job's share, the same jobs the project cards list it under (jobsFor).
  const splitPerJob = (pos: CardPo[]): CardPo[] =>
    pos.flatMap((c) =>
      jobsFor(c.row, sharePick, data.asOf, required.byLine, soonDays).map((jobId) => ({
        row: c.row,
        jobId,
        money: c.row.shares.find((s) => s.jobId === jobId)?.money ?? c.money,
        counts: lineCounts(c.row.items, jobId),
        dates: poDates(c.row.items, jobId, required.byLine),
      })),
    );
  // Rows under a heading, each PO once (split by assembly too lists a PO once per assembly).
  const uniquePos = (rows: CardPo[]) => [...new Map(rows.map((c) => [c.row.poNumber, c])).values()];
  // A supplier card's project headings: the job, its POs from this supplier, and its readiness
  // now → once those POs arrive (as the bar's hover, one job at a time).
  const projectHeads: ProjectHeads = {
    label: (jobId, rows) => {
      const pos = uniquePos(rows);
      const job = assemblies.state === "ok" ? assemblies.byJob.get(jobId)?.job : null;
      const r = job ? assemblyReadiness(job, incomingByItem(pos.map((c) => c.row), jobId, countsLine)) : null;
      return (
        <HeadCols
          name={
            <>
              {jobId}
              {jobName.get(jobId) && <span className="font-normal"> · {jobName.get(jobId)}</span>}
            </>
          }
          pos={`${pos.length} ${pos.length === 1 ? "PO" : "POs"}`}
          ready={
            r?.now != null && (
              <>
                Ready <span className="font-semibold text-sdc-navy">{r.now}%</span>
                {r.after != null && r.after > r.now && (
                  <>
                    {" → "}
                    <span className="font-semibold text-sdc-navy">{r.after}%</span>
                  </>
                )}
              </>
            )
          }
          // With the assembly tree under it, keep the date column so the job lines up with its assemblies.
          when={byAssembly ? "" : null}
        />
      );
    },
    title: (jobId, rows) => {
      const pos = uniquePos(rows);
      const job = assemblies.state === "ok" ? assemblies.byJob.get(jobId)?.job : null;
      const r = job ? assemblyReadiness(job, incomingByItem(pos.map((c) => c.row), jobId, countsLine)) : null;
      const name = `${jobId}${jobName.get(jobId) ? ` · ${jobName.get(jobId)}` : ""}`;
      return `${name}: ${pos.length} ${pos.length === 1 ? "PO" : "POs"} from this supplier, its share of each. ${
        r?.now != null
          ? `Job readiness ${r.now}% now${r.after != null && r.after > r.now ? `, ${r.after}% once these POs arrive` : "; these POs add nothing to it"}, by quantity as on the project cards. `
          : "No readiness for this job in Build Readiness. "
      }Click to show or hide them`;
    },
  };
  // A supplier card's assembly headings, inside its project headings: each job's own (assemblyHeadsFor).
  const assemblyHeadsAcross = (pos: CardPo[]): AssemblyHeads => {
    const rowsByJob = new Map<string, CardPo[]>();
    for (const c of pos) rowsByJob.set(c.jobId ?? "", [...(rowsByJob.get(c.jobId ?? "") ?? []), c]);
    const heads = new Map([...rowsByJob].map(([j, rows]) => [j, assemblyHeadsFor(j, rows)]));
    const of = (jobId: string | undefined) => heads.get(jobId ?? "") ?? assemblyHeadsFor(jobId ?? "", []);
    return {
      keysOf: (c) => of(c.jobId).keysOf(c),
      pathOf: (key, jobId) => of(jobId).pathOf(key),
      nameOf: (key, jobId) => of(jobId).nameOf(key),
      order: (key, jobId) => of(jobId).order(key),
      label: (key, rows) => of(rows[0]?.jobId).label(key, rows),
      title: (key, rows) => of(rows[0]?.jobId).title(key, rows),
    };
  };
  // ── The card's panel (2026-12-04, by request): its POs down the left, as the card lists them,
  // and an overview of its readiness and deliveries. Built from the cards as they stand now
  // (filters applied), so it shows what the card shows. Hidden while the PO panel of the Table or
  // Timeline is open on top of it (two drawers would both close on Escape).
  const cardPanel = (() => {
    if (!openCard || openPo) return null;
    const dotOf = (row: OpenPoRow, jobId?: string) => {
      const c = stateCounts(row.items, data.asOf, jobId);
      return c.outstanding > 0
        ? { dot: "bg-sdc-red", tip: `PO ${row.poNumber}: ${c.outstanding} ${c.outstanding === 1 ? "line" : "lines"} past their expected date` }
        : c.coming > 0
          ? { dot: "bg-sdc-blue", tip: `PO ${row.poNumber}: ${c.coming} ${c.coming === 1 ? "line" : "lines"} still to come, none late` }
          : { dot: "bg-sdc-green", tip: `PO ${row.poNumber}: everything here` };
    };
    const byPo = (a: CardPo, b: CardPo) => a.row.poNumber.localeCompare(b.row.poNumber, undefined, { numeric: true });
    /** Groups in first-seen order of `key`, sorted by `rank`, each PO once per group. */
    const grouped = (
      pos: CardPo[],
      keys: (c: CardPo) => string[],
      label: (k: string) => { section?: string; label: string; title?: string },
      rank: (k: string) => number,
      jobId?: string,
    ): CardNavGroup[] => {
      const by = new Map<string, CardPo[]>();
      for (const c of pos) for (const k of keys(c)) if (!(by.get(k) ?? []).some((x) => x.row.poNumber === c.row.poNumber)) by.set(k, [...(by.get(k) ?? []), c]);
      return [...by]
        .sort(([a], [b]) => rank(a) - rank(b))
        .map(([k, list]) => ({ ...label(k), pos: [...list].sort(byPo).map((c) => ({ row: c.row, ...dotOf(c.row, jobId ?? c.jobId) })) }));
    };
    const flat = (pos: CardPo[], jobId?: string): CardNavGroup[] => [{ label: "", pos: uniquePos(pos).sort(byPo).map((c) => ({ row: c.row, ...dotOf(c.row, jobId) })) }];
    const bodyFor = (jobOf: (row: OpenPoRow) => string) => (row: OpenPoRow) => ({
      jobId: jobOf(row),
      jobName: (j: string) => jobName.get(j) ?? "",
      readiness: assemblies,
      required,
      schedulerVendorPosUrl,
      onSeeOnTimeline: view === "timeline" ? undefined : () => seeOnTimeline({ job: jobOf(row), supplier: supplierKey(row), po: row.poNumber }),
    });
    const readinessNote =
      assemblies.state === "loading"
        ? "Loading readiness from Build Readiness…"
        : assemblies.state === "failed"
          ? "Readiness couldn't be read from Build Readiness."
          : undefined;
    const requiredNote = required.state === "ok" ? "" : required.state === "loading" ? " Required dates are still loading." : " Required dates couldn't be read.";

    if (openCard.kind === "projects") {
      const p = projects.find((x) => x.jobId === openCard.key);
      if (!p) return null;
      const jobId = p.jobId;
      const heads = splitByAssembly ? assemblyHeadsFor(jobId, p.pos) : null;
      const nav = heads
        ? grouped(
            p.pos,
            (c) => heads.keysOf(c),
            (k) => {
              // The section once above its assemblies; the assembly path under it.
              const path = heads.pathOf(k);
              const inSection = path.length > 1 && path[0].startsWith("§");
              const names = path.map((x) => heads.nameOf(x));
              return { section: inSection ? names[0] : undefined, label: (inSection ? names.slice(1) : names).join(" › "), title: names.join(" › ") };
            },
            (k) => heads.order(k),
            jobId,
          )
        : bySupplier
          ? grouped(p.pos, (c) => [supplierKey(c.row)], (k) => ({ label: k }), () => 0, jobId)
          : flat(p.pos, jobId);
      const ja = assemblies.state === "ok" ? assemblies.byJob.get(jobId) : undefined;
      const incoming = incomingByItem(p.pos.map((c) => c.row), jobId, countsLine);
      const rowOf = (n: { key: string; label: string } & Parameters<typeof assemblyReadiness>[0]) => {
        const r = assemblyReadiness(n, incoming);
        const ready = readyWords(readyBy(n, dueOf(jobId)));
        return {
          key: n.key,
          label: n.label,
          now: r.now,
          after: r.after,
          ready: ready.short || undefined,
          readyTip: ready.long,
          title: `${r.now}% in hand now, ${r.after}% once the card's POs arrive.`,
        };
      };
      const tree = ja?.tree ?? [];
      const overview: CardOverview = {
        readiness: jobReadinessFor(jobId, p.pos),
        steps: ja?.job ? readinessSteps(ja.job, dueOf(jobId), data.asOf) : null,
        assemblies: !ja
          ? []
          : tree.length
            ? tree.filter((n) => n.kind === "section").map((sec) => ({ section: sec.label, rows: tree.filter((n) => n.parent === sec.key).map(rowOf) }))
            : [{ section: "Assemblies (a Build Readiness refresh brings the tree)", rows: ja.units.map(rowOf) }],
        mix: deliveryMix(
          uniquePos(p.pos).map((c) => c.row),
          data.asOf,
          required.byLine,
          jobId,
        ),
        note:
          (readinessNote ?? (!ja ? "No readiness for this job in Build Readiness yet: it covers Active jobs (not HeadStart), and fills in with its next refresh." : "")) +
          requiredNote,
      };
      return {
        title: `${jobId}${p.name ? ` — ${p.name}` : ""}`,
        subtitle: `${p.pos.length} ${p.pos.length === 1 ? "PO" : "POs"}`,
        nav,
        overview,
        body: bodyFor(() => jobId),
        jobLink: { jobId, name: p.name },
      };
    }
    const s = suppliers.find((x) => x.name === openCard.key);
    if (!s) return null;
    const rows = splitByProject ? splitPerJob(s.pos) : s.pos;
    const nav = splitByProject
      ? grouped(
          rows,
          (c) => [c.jobId ?? ""],
          (j) => ({ label: `${j}${jobName.get(j) ? ` · ${jobName.get(j)}` : ""}` }),
          (j) => Number(j) || 0,
        )
      : flat(rows);
    const d = s.dependence;
    const overview: CardOverview = {
      jobs: d?.jobs.map((j) => ({
        jobId: j.jobId,
        label: `${j.jobId}${jobName.get(j.jobId) ? ` · ${jobName.get(j.jobId)}` : ""}`,
        now: j.now,
        after: j.after,
        title: `${j.now}% in hand now, ${j.after}% once these POs arrive.`,
      })),
      mix: deliveryMix(
        uniquePos(s.pos).map((c) => c.row),
        data.asOf,
        required.byLine,
      ),
      note:
        (readinessNote ??
          (d?.noData.length
            ? `No readiness yet for ${d.noData.slice(0, 6).join(", ")}${d.noData.length > 6 ? ` and ${d.noData.length - 6} more` : ""}.`
            : "")) + requiredNote,
    };
    return {
      title: s.name,
      subtitle: `${s.pos.length} ${s.pos.length === 1 ? "PO" : "POs"} · ${s.jobs} ${s.jobs === 1 ? "job" : "jobs"}`,
      nav,
      overview,
      body: bodyFor((row) => row.jobIds[0]),
    };
  })();
  // The cards, one per project or supplier.
  const cardEls =
    groupBy === "projects"
      ? projects.map((p) => (
          <OpenPoCard
            key={p.jobId}
            // Plain text (2026-12-04, by request): a click anywhere on the card opens its panel,
            // which has the Open in Job Details button.
            title={
              <>
                {p.jobId}
                {p.name && <span className="font-semibold text-sdc-gray-600"> — {p.name}</span>}
              </>
            }
            titleTip={`${p.jobId}${p.name ? ` — ${p.name}` : ""}. Click anywhere on the card for its POs and readiness`}
            subtitle={`${p.pos.length} ${p.pos.length === 1 ? "PO" : "POs"}`}
            metric={cur}
            money={{ ...p.totals, ordered: p.ordered, received: p.received }}
            counts={p.counts}
            oldestLate={p.oldestLate}
            pos={p.pos}
            bySupplier={bySupplier}
            byAssembly={splitByAssembly ? assemblyHeadsFor(p.jobId, p.pos) : undefined}
            readiness={jobReadinessFor(p.jobId, p.pos)}
            foldDefault={foldAll}
            supplierColumn={supplierColumn}
            amountInHeader={sort === "amount"}
            listHeight={CARD_DIMS.list}
            onOpenPo={(r) => setOpenCard({ kind: "projects", key: p.jobId }, r.poNumber)}
            poSort={poSort}
            onPoSort={onPoSort}
            requiredState={required.state}
            tracking={tracking}
            onOpenCard={() => setOpenCard({ kind: "projects", key: p.jobId })}
          />
        ))
      : suppliers.map((s) => {
          // Split by project (or assembly): one row per job the PO charges, under its project.
          const rows = splitByProject ? splitPerJob(s.pos) : s.pos;
          return (
          <OpenPoCard
            key={s.name}
            title={s.name}
            titleTip={s.name}
            subtitle={`${s.pos.length} ${s.pos.length === 1 ? "PO" : "POs"} · ${s.jobs} ${s.jobs === 1 ? "job" : "jobs"}`}
            avatar={<SupplierAvatar supplier={s.name} size={30} />}
            metric={cur}
            money={{ ...s.totals, ordered: s.ordered, received: s.received }}
            counts={s.counts}
            oldestLate={s.oldestLate}
            pos={rows}
            byProject={splitByProject ? projectHeads : undefined}
            byAssembly={splitByProject && splitByAssembly ? assemblyHeadsAcross(rows) : undefined}
            foldDefault={foldAll}
            amountInHeader={sort === "amount"}
            listHeight={CARD_DIMS.list}
            dependence={supplierDependenceText(s.name, s.dependence)}
            onOpenPo={(r) => setOpenCard({ kind: "suppliers", key: s.name }, r.poNumber)}
            poSort={poSort}
            onPoSort={onPoSort}
            requiredState={required.state}
            tracking={tracking}
            onOpenCard={() => setOpenCard({ kind: "suppliers", key: s.name })}
          />
          );
        });
  const timeline = (
    <PoTimeline
      rows={timelineRows}
      asOf={data.asOf}
      onOpenPo={openRow}
      emptyText={
        onlyAfter && required.state === "loading"
          ? "Loading required dates from the BOM…"
          : onlyAfter && required.state === "failed"
            ? "Required dates couldn't be read from the BOM, so nothing can be shown as arriving after it's required. Pick Not yet received to see every PO still to arrive."
            : onlyAfter
              ? "Nothing among the POs shown is expected after the BOM's required date."
              : "Nothing still to arrive among the POs shown. Try Clear filters."
      }
      dotsBy={dotsBy}
      requiredState={required.state}
      focus={focus && focusKey ? { key: focusKey, po: focus.po, seq: focus.seq } : null}
      notice={focusNotice}
      poOrder={timelineSort === "needed" ? "needed" : "expected"}
      subgroups={groupBy === "projects" && bySupplier}
      assemblyTree={timelineTree}
      // The left column's Collapse all / Expand all (2026-12-04), shared with the cards.
      foldDefault={foldAll}
      requiredByLine={required.byLine}
      receivedByLine={receivedByLine}
      // The timeline's own setting, in its own bar, next to what it changes.
      controls={
        <span className="flex items-center gap-2">
          <span className={CONTROL_LABEL}>Circles</span>
          <Segmented
            label="Circle colour"
            value={dotsBy}
            onChange={setDotsBy}
            options={[
              { value: "status", label: "Status", title: "Late, partly received or on schedule. The line's colour says whether it arrives by the BOM's required date" },
              { value: "required", label: "Required date", title: "The same as the line: green if it arrives on or before the BOM's required date, red if after" },
            ]}
          />
        </span>
      }
    />
  );
  const noCards = cardCount === 0 && shownView !== "table" && shownView !== "timeline";

  return (
    <div className="flex flex-col gap-5">
      {/* The "Value not yet received, by week expected" chart that led here was removed
          (2026-11-18, by request). Its data (OpenPosResult.weeks) is still built server-side. */}
      {/* ── View: HOW the POs below are drawn, right above them ─────────────────────── */}
      <div className="flex flex-wrap items-center gap-2">
        <span className={CONTROL_LABEL}>View</span>
        <Segmented
          label="View"
          value={shownView}
          onChange={setView}
          options={[
            { value: "cards" as const, label: "Cards", title: "The cards only, several to a row" },
            { value: "timeline" as const, label: "Timeline", title: "When each PO is expected against the BOM's required date, grouped by project or supplier" },
            { value: "table" as const, label: "Table", title: "Every PO in one sortable list" },
          ]}
        />
        {/* Moved up from below the views (2026-11-16) so the page fits the window without
            scrolling: the cards and timeline reach the bottom, and nothing sits under them. */}
        <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">
          {/* Build Readiness needs a refresh (2026-12-04, by request): the jobs whose readiness
              the last pass didn't write, or wrote in an older format, so they show none until
              it runs again (it runs only from the Build Readiness page). Opening that page
              starts one. */}
          {assemblies.outdated.length > 0 && (
            <a
              href="/build-readiness"
              title={`Build Readiness hasn't refreshed since this update; opening it starts a refresh (waiting: ${assemblies.outdated.slice(0, 6).join(", ")}${assemblies.outdated.length > 6 ? ` and ${assemblies.outdated.length - 6} more` : ""}).`}
              className="flex items-center gap-1.5 text-note text-sdc-gray-600 hover:text-sdc-blue hover:underline"
            >
              <span aria-hidden className="h-2 w-2 rounded-full bg-sdc-red" />
              Build Readiness needs a refresh
            </a>
          )}
          <span className="text-note text-sdc-gray-400">
            To chase a PO, add tracking or notes:{" "}
            {schedulerVendorPosUrl ? (
              <a
                href={schedulerVendorPosUrl}
                target="_blank"
                rel="noreferrer"
                title="Opens the Scheduler's Vendor POs page in a new tab, where buyers set ETAs, tracking and notes"
                className="text-sdc-blue hover:underline"
              >
                Scheduler › Vendor POs ↗
              </a>
            ) : (
              "the Scheduler's Vendor POs page"
            )}
          </span>
          <span
            tabIndex={0}
            title="This page is new. Its layout and figures may change."
            className="rounded-full border border-amber-300 bg-amber-50 px-3 py-0.5 text-note font-semibold text-amber-800"
          >
            Experimental, may change
          </span>
        </span>
      </div>

      {/* ── Every control down a column on the left, the chosen view beside it ──────────
          (2026-11-16. The cards-beside-timeline trial is on branch trial/open-pos-split-layout.) */}
      <div className="grid items-start gap-5 lg:grid-cols-[250px_minmax(0,1fr)]">
        {/* The controls: search, then how the cards are grouped and ordered, then what to show
            and narrow it down to (Show, the totals, Deliveries). As tall as its controls, up to
            the cap set by sideCap (about the window's height), scrolling on its own past it; it
            stays in place while the page scrolls. */}
        <aside
          ref={sideRef}
          aria-label="Filter and order"
          style={{ "--side-h": sideCap } as CSSProperties}
          className="styled-scrollbar flex flex-col gap-4 lg:sticky lg:top-4 lg:max-h-[var(--side-h)] lg:overflow-y-auto lg:pr-1 [&>*]:shrink-0"
        >
          <div className="flex flex-col gap-1.5">
            {/* Search: over every view. The same box as Job Details' Parts List. */}
            <label
              className={`flex h-8 w-full shrink-0 items-center gap-2 rounded-md border bg-white px-2.5 ${searching ? "border-sdc-blue" : "border-sdc-border"}`}
              title="Finds POs by PO number, supplier, job number or name, or a part number or description on the PO. With several words, every word must match"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-sdc-gray-400" aria-hidden>
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search PO, supplier, job or part…"
                aria-label="Search POs"
                className="w-full border-none bg-transparent text-xs text-sdc-navy outline-none placeholder:text-sdc-gray-400"
              />
            </label>
            {/* What the filters leave, right under the search, with the way back. */}
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span role="status" className="text-note text-sdc-gray-600" title={`${cur.hint}. POs shown, and the jobs they charge`}>
                Showing{" "}
                <span className="font-bold text-sdc-navy">
                  {shown.length} {shown.length === 1 ? "PO" : "POs"}
                </span>{" "}
                on {shownJobs} {shownJobs === 1 ? "job" : "jobs"}
                {total > shown.length ? ` · ${total - shown.length} hidden` : ""}
              </span>
              {filtered && (
                <button
                  type="button"
                  onClick={clearFilters}
                  title={`Back to the starting view: Basic's ${view === "timeline" ? "Arrives after it's required on the Timeline" : "Not yet received"}, no Advanced checkboxes, the search emptied`}
                  className="text-note font-semibold text-sdc-blue hover:underline">
                  Clear filters
                </button>
              )}
            </span>
          </div>

          {shownView !== "table" && (
            <SideGroup title="Group by" tip={`What each ${shownView === "timeline" ? "timeline group" : "card"} is: a project or a supplier`}>
              <Segmented
                label="Group by"
                value={groupBy}
                onChange={chooseGroupBy}
                options={[
                  { value: "projects", label: "Project", title: "One per job. A PO split across jobs shows on each, with that job's own share" },
                  { value: "suppliers", label: "Supplier", title: "One per vendor, with whole POs" },
                ]}
              />
              {groupBy === "projects" && (
                <button
                  type="button"
                  aria-pressed={byAssembly}
                  onClick={toggleByAssembly}
                  title="Lists each project's POs in its BOM tree (section, assembly, sub-assembly), each heading showing its readiness now → once its POs arrive."
                  className={`${TOOLBAR_BTN_COMPACT} ${byAssembly ? TOOLBAR_BTN_ACTIVE : TOOLBAR_BTN_NEUTRAL} justify-start`}
                >
                  {byAssembly ? "☑" : "☐"} Split by assembly
                </button>
              )}
              {groupBy === "projects" && (
                <button
                  type="button"
                  aria-pressed={bySupplier}
                  onClick={toggleBySupplier}
                  title="Inside each project, list its POs under their supplier, with a heading per supplier you can fold away"
                  className={`${TOOLBAR_BTN_COMPACT} ${bySupplier ? TOOLBAR_BTN_ACTIVE : TOOLBAR_BTN_NEUTRAL} justify-start`}
                >
                  {bySupplier ? "☑" : "☐"} Split by supplier
                </button>
              )}
              {/* Supplier cards (2026-12-03, by request): project, then assembly inside it (an
                  assembly is one job's, so assembly alone still puts the project above it). */}
              {groupBy === "suppliers" && shownView === "cards" && (
                <>
                  <button
                    type="button"
                    aria-pressed={byProject || byAssembly}
                    onClick={() => {
                      // Off takes Split by assembly with it: assemblies only sit inside a project here.
                      if (byProject || byAssembly) {
                        setByProject(false);
                        setByAssembly(false);
                      } else setByProject(true);
                    }}
                    title="Inside each supplier, list its POs under the project they charge, each headed by the job's readiness now → once this supplier's POs there arrive. A PO for several jobs is listed under each, with that job's share"
                    className={`${TOOLBAR_BTN_COMPACT} ${byProject || byAssembly ? TOOLBAR_BTN_ACTIVE : TOOLBAR_BTN_NEUTRAL} justify-start`}
                  >
                    {byProject || byAssembly ? "☑" : "☐"} Split by project
                  </button>
                  <button
                    type="button"
                    aria-pressed={byAssembly}
                    onClick={toggleByAssembly}
                    title="Lists each project's POs in its BOM tree, as on project cards (turns on Split by project too)."
                    className={`${TOOLBAR_BTN_COMPACT} ${byAssembly ? TOOLBAR_BTN_ACTIVE : TOOLBAR_BTN_NEUTRAL} justify-start`}
                  >
                    {byAssembly ? "☑" : "☐"} Split by assembly
                  </button>
                </>
              )}
              {/* Every card's headings at once (2026-12-03, by request). Only while a split gives
                  the cards headings to fold. The Timeline's too (2026-12-04, by request: moved here
                  from its own bar): every group to its row of dots, or every group and heading open. */}
              {(shownView === "timeline" || (shownView === "cards" && (groupBy === "projects" ? bySupplier || byAssembly : byProject || byAssembly))) && (
                <div className="flex gap-1.5">
                  {(
                    [
                      [
                        true,
                        "Collapse all",
                        shownView === "timeline"
                          ? "Fold every group to one row of dots"
                          : "Fold every card's headings, so each card lists its assemblies, suppliers or projects with their figures and no PO rows. Cards that show up later start folded too",
                      ],
                      [false, "Expand all", shownView === "timeline" ? "Open every group, and every heading in it" : "Open every heading on every card, every level"],
                    ] as const
                  ).map(([collapsed, label, tip]) => {
                    // The assembly tree starts folded (ListCard groupTree) until Expand all is pressed.
                    const folded = byAssembly ? foldAll.reset === 0 || foldAll.collapsed : foldAll.collapsed;
                    return (
                      <button
                        key={label}
                        type="button"
                        aria-pressed={folded === collapsed}
                        onClick={() => setFoldAll((f) => ({ collapsed, reset: f.reset + 1 }))}
                        title={`${tip}. A heading opened or shut by hand afterwards keeps that until you press this again`}
                        className={`${TOOLBAR_BTN_COMPACT} ${folded === collapsed ? TOOLBAR_BTN_ACTIVE : TOOLBAR_BTN_NEUTRAL} flex-1 justify-center`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}
            </SideGroup>
          )}

          {shownView !== "table" && (
            <SideGroup
              title={shownView === "timeline" ? "Order groups" : "Order cards"}
              tip={`Which ${shownView === "timeline" ? "timeline group" : "card"} comes first`}
            >
              {shownView === "timeline" ? (
                <OptionList
                  label="Order groups"
                  value={timelineSort}
                  onChange={setTimelineSort}
                  options={TIMELINE_SORTS.map((id) => ({ value: id, label: sortLabel(id), title: sortTip(id) }))}
                />
              ) : (
                <OptionList
                  label="Order cards"
                  value={sort}
                  onChange={(s) => {
                    setLandingKeep(null);
                    setSort(s);
                  }}
                  options={(groupBy === "projects" ? PROJECT_SORTS : SUPPLIER_SORTS).map((id) => ({ value: id, label: sortLabel(id), title: sortTip(id) }))}
                />
              )}
            </SideGroup>
          )}

          {shownView === "cards" && (
            <SideGroup title="Order POs in each card" tip="The order of the POs listed inside every card">
              <OptionList
                label="Order POs in each card"
                value={poSortChoice}
                onChange={choosePoSort}
                options={PO_SORTS.map((s) => ({ value: s.id, label: s.label, title: poSortTip(s.id) }))}
              />
              {poSortChoice === "" && (
                <span className="text-note text-sdc-gray-400" title="Clicking a column header in a card sorts every card by that column; a second click reverses it">
                  Sorted by a card&apos;s column header. Pick one above to go back.
                </span>
              )}
            </SideGroup>
          )}

          <div aria-hidden className="h-px shrink-0 bg-sdc-border" />

          <SideGroup title="Filters" tip="Basic: one pick, by deliveries still owed, or Here. Advanced: any mix of received, still to come, invoiced, required date, expected, tracking, assembly and job checkboxes, over open POs">
            <Segmented
              label="Filters"
              value={filterMode}
              onChange={setFilterMode}
              options={[
                { value: "basic", label: "Basic", title: "One pick: by deliveries still owed, or Here (parts that have arrived)" },
                { value: "advanced", label: "Advanced", title: "Checkboxes by category: received, still to come, invoiced, required date, job. Open POs only" },
              ]}
            />
          </SideGroup>

          {filterMode === "basic" && view === "timeline" && (
            <SideGroup
              title="Show"
              tip="The Timeline's own list, one at a time, starting on Arrives after it's required: the POs whose next part is expected after the BOM's required date, drawn red. Late is POs past their expected date and still not here; Not yet received is every PO still to arrive. Has tracking, above, narrows any of them to POs with a tracking number. Cards and Table keep their own pick"
            >
              {trackingBox}
              <OptionList
                label="Show"
                value={timelineTile}
                onChange={setTimelineTile}
                options={TIMELINE_PICKS.map((id) => {
                  const t = tiles.find((x) => x.id === id)!;
                  const waiting = id === "after" && required.state !== "ok";
                  return {
                    value: id,
                    label: t.label,
                    detail: waiting
                      ? required.state === "loading"
                        ? "Loading…"
                        : "Unavailable"
                      : `${t.pos} ${t.pos === 1 ? "PO" : "POs"}`,
                    tone: !waiting && (id === "late" || id === "after") ? ("danger" as const) : undefined,
                    title: waiting
                      ? `${t.hint}. ${required.state === "loading" ? "Loading required dates from the BOM" : "Required dates couldn't be read from the BOM"}`
                      : `${t.hint}. ${usdExact(t.value)} still to arrive on ${t.pos} POs, ${t.jobs} jobs${trackedOnly ? ", with tracking" : ""}`,
                  };
                })}
              />
            </SideGroup>
          )}

          {filterMode === "basic" && view !== "timeline" && (
            <SideGroup
              title="Show"
              tip="One at a time, starting on Not yet received. All open is every PO still owing a delivery or an invoice; Late and Not yet received narrow that to deliveries still owed. Each shows how many POs it lists; hover for the value, which is also what the cards show. Here is POs with parts that have arrived, closed ones included. Expected in n days goes by the next part to arrive (the Expected column): type the number of days in its box. Has tracking, above, narrows any open pick to POs with a tracking number in Total ETO or the Scheduler's Vendor POs. To hide POs of loose parts only, or filter by invoice, use Advanced. The Timeline has its own list"
            >
              {trackingBox}
              <OptionList
                label="Show"
                value={tile}
                onChange={setTile}
                options={(() => {
                  // A count of POs on every pick (2026-11-18, by request: "late POs, # of POs, not
                  // dollar amount"). The dollars stay in the hover text.
                  const tileOption = (t: (typeof tiles)[number]) => ({
                    value: t.id as TileId | "here",
                    label: t.label,
                    detail: `${t.pos} ${t.pos === 1 ? "PO" : "POs"}`,
                    tone: t.id === "late" ? ("danger" as const) : undefined,
                    title: `${t.hint}. ${t.id === "all" ? `${t.pos} POs` : `${usdExact(t.value)} on ${t.pos} POs`}, ${t.jobs} jobs${trackedOnly ? ", with tracking" : ""}`,
                    // Expected in [n] days: the n typed in the pick itself.
                    days:
                      t.id === "soon"
                        ? { before: "Expected in", after: soonDays === 1 ? "day" : "days", value: soonDays, onChange: (n: number) => setSoonDays(clampSoonDays(n)), max: SOON_DAYS_MAX, label: "Days ahead" }
                        : undefined,
                  });
                  const here = {
                    value: "here" as const,
                    label: "Here",
                    detail: `${data.here.length} ${data.here.length === 1 ? "PO" : "POs"}`,
                    title: `POs with parts that have arrived, open or closed (received and invoiced). ${data.here.length} POs. Cards and the table only: there is nothing to place on the timeline`,
                  };
                  // Most used first (2026-11-18, by request): Not yet received | Late | Here | All open,
                  // with Expected in n days (2026-12-03, in place of this week / next week) on top
                  // (by request, the same day). Not yet received is still the starting pick.
                  // Only the list's order: TILES keeps All open first, as Advanced's amount reads TILES[0].
                  const byId = (id: TileId) => tileOption(tiles.find((t) => t.id === id)!);
                  return [byId("soon"), byId("notReceived"), byId("late"), here, byId("all")];
                })()}
              />
            </SideGroup>
          )}

          {filterMode === "advanced" && (
            <>
              <p className="text-note text-sdc-gray-400" title="In a group, a PO needs any ticked box. Across groups, it needs all of them. A group with nothing ticked does not filter">
                Tick any. Within a group: any of them. Across groups: all.
              </p>
              <SideGroup title="Received" tip="How much of the order has arrived. Pair with Invoiced, e.g. All here + Not invoiced yet">
                <CheckList
                  label="Received"
                  options={ADV_OPTIONS.received.map((o) => ({ ...o, count: advCount.received[o.id] }))}
                  selected={adv.received}
                  onToggle={(id) => toggleAdv("received", id)}
                />
              </SideGroup>
              <SideGroup title="Still to come" tip="For parts not here yet: past their expected date (late), or not yet">
                <CheckList
                  label="Still to come"
                  options={ADV_OPTIONS.timing.map((o) => ({ ...o, count: advCount.timing[o.id] }))}
                  selected={adv.timing}
                  onToggle={(id) => toggleAdv("timing", id)}
                />
              </SideGroup>
              <SideGroup title="Invoiced" tip="How much of the PO has been invoiced (GL-posted). Pair with Received, e.g. Nothing received yet + Fully invoiced">
                <CheckList
                  label="Invoiced"
                  options={ADV_OPTIONS.invoiced.map((o) => ({ ...o, count: advCount.invoiced[o.id] }))}
                  selected={adv.invoiced}
                  onToggle={(id) => toggleAdv("invoiced", id)}
                />
              </SideGroup>
              <SideGroup title="Vs required date" tip="The PO's next part to arrive, against the BOM's required date for it">
                {required.state === "ok" ? (
                  <CheckList
                    label="Vs required date"
                    options={ADV_OPTIONS.required.map((o) => ({ ...o, count: advCount.required[o.id] }))}
                    selected={adv.required}
                    onToggle={(id) => toggleAdv("required", id)}
                  />
                ) : (
                  <span className="text-note text-sdc-gray-400">
                    {required.state === "loading" ? "Loading required dates from the BOM…" : "Required dates couldn't be read from the BOM"}
                  </span>
                )}
              </SideGroup>
              <SideGroup
                title="Expected"
                tip="When the PO's next part to arrive is expected (the date in the Expected column): before today, within or after the next number of days typed (the same number as Basic's Expected in n days), or not dated yet"
              >
                {(() => {
                  // Within and After belong together (2026-12-03, by request): one heading with n
                  // and the dates, the two boxes indented under it, between Before today and Not
                  // dated yet.
                  const box = (ids: string[]) => (
                    <CheckList
                      label="Expected"
                      options={expectedOpts.filter((o) => ids.includes(o.id)).map((o) => ({ ...o, count: advCount.expected[o.id] }))}
                      selected={adv.expected}
                      onToggle={(id) => toggleAdv("expected", id)}
                    />
                  );
                  return (
                    <>
                      {box(["before"])}
                      <div className="flex flex-col gap-0.5">
                        <div
                          className="flex items-baseline gap-1 px-2 pt-1 text-xs text-sdc-gray-600"
                          title="Within and After split the parts still to come at this many days from today. The same number as Basic's Expected in n days: change it in either"
                        >
                          <span className="shrink-0">Next</span>
                          <DaysField
                            days={{ before: "Next", after: "days", value: soonDays, onChange: (n: number) => setSoonDays(clampSoonDays(n)), max: SOON_DAYS_MAX, label: "Days ahead" }}
                          />
                          <span className="shrink-0">{soonDays === 1 ? "day" : "days"}</span>
                          <span className="min-w-0 truncate text-sdc-gray-400">· {soonRange(data.asOf, soonDays)}</span>
                        </div>
                        <div className="ml-3 border-l border-sdc-border pl-1">{box(["soon", "later"])}</div>
                      </div>
                      {box(["none"])}
                    </>
                  );
                })()}
              </SideGroup>
              <SideGroup title="Tracking" tip="Tracking numbers buyers type on the PO in Total ETO, or in the Scheduler's Vendor POs when Total ETO has none. The Tracking column shows them">
                {tracking.state === "ok" ? (
                  <>
                    <CheckList
                      label="Tracking"
                      options={ADV_OPTIONS.tracking.map((o) => ({ ...o, count: advCount.tracking[o.id] }))}
                      selected={adv.tracking}
                      onToggle={(id) => toggleAdv("tracking", id)}
                    />
                    {!tracking.schedulerOk && <span className="text-note text-sdc-gray-400">The Scheduler couldn&apos;t be read: Total ETO only</span>}
                  </>
                ) : (
                  <span className="text-note text-sdc-gray-400">
                    {tracking.state === "loading" ? "Loading tracking from Total ETO…" : "Tracking couldn't be read from Total ETO"}
                  </span>
                )}
              </SideGroup>
              <SideGroup
                title="Assembly"
                tip="Whether a PO's parts still due are in an assembly on its job's BOM, from Build Readiness (loose parts are in none, or not on the BOM)."
              >
                {assemblies.state === "ok" ? (
                  <>
                    <CheckList
                      label="Assembly"
                      options={ADV_OPTIONS.assembly.map((o) => ({ ...o, count: advCount.assembly[o.id] }))}
                      selected={adv.assembly}
                      onToggle={(id) => toggleAdv("assembly", id)}
                    />
                    {/* Its own group (looseParts): a box that hides can't share Assembly's any-of,
                        so it sits a little apart from Assembly's boxes. */}
                    <div className="mt-2">
                      <CheckList
                        label="Exclude loose parts"
                        options={ADV_OPTIONS.looseParts.map((o) => ({ ...o, count: advCount.looseParts[o.id] }))}
                        selected={adv.looseParts}
                        onToggle={(id) => toggleAdv("looseParts", id)}
                      />
                    </div>
                  </>
                ) : (
                  <span className="text-note text-sdc-gray-400">
                    {assemblies.state === "loading" ? "Loading assemblies from Build Readiness…" : "Assemblies couldn't be read from Build Readiness"}
                  </span>
                )}
              </SideGroup>
              <SideGroup title="Job status" tip="The status of the job a PO charges (any of them, for a PO split across jobs)">
                <CheckList
                  label="Job status"
                  options={statusOptions.map((s) => ({ id: s, label: s, count: advCount.jobStatus[s], tip: `POs charging a ${s} job` }))}
                  selected={adv.jobStatus}
                  onToggle={(id) => toggleAdv("jobStatus", id)}
                />
              </SideGroup>
            </>
          )}
        </aside>

        <div className="min-w-0">
          {noCards && <p className={card("text-center text-sm text-sdc-gray-400")}>No POs match these filters. Try Clear filters.</p>}

          {/* One height for every card (its list scrolls inside), so a plain grid: left to right. */}
          {shownView === "cards" && !noCards && (
            <section aria-label={groupBy === "projects" ? "Project cards" : "Supplier cards"}>
              <ListCardGrid min={CARD_DIMS.min}>{cardEls}</ListCardGrid>
            </section>
          )}

          {shownView === "timeline" && timeline}

          {shownView === "table" && (
            <section className="flex flex-col gap-2" aria-label="Table of POs">
              <p className="text-note text-sdc-gray-400" title="Cards and the Timeline, grouped by project, show each job's own share instead">
                One row per PO. Amounts are the whole PO; a PO split across jobs lists every job it charges. Click a column header to sort.
              </p>
              <DataTable
                key={mode}
                rows={shown}
                columns={tableColumns}
                rowKey={(r) => r.poNumber}
                label={mode === "here" ? "POs with parts here" : "Open POs"}
                defaultSort={
                  mode === "here"
                    ? { id: "ordered", dir: "desc" }
                    : { id: metric === "leftToInvoice" || metric === "receivedNotInvoiced" ? "lti" : "notReceived", dir: "desc" }
                }
                paging="pages"
                // The page's own search (in the left column) covers every view, so the table has none of its own.
                search={false}
                emptyText="No POs match. Try Clear filters."
                onRowClick={(r) => openRow(r)}
              />
            </section>
          )}
        </div>
      </div>

      {openPo && (
        // Open POs' own PO panel (2026-12-03, by request): the PO's own lines, and what they do
        // for the job's and its assemblies' readiness. Job Details' panel (the job's view of
        // the parts) is a click away on its Job Details button.
        <OpenPoPanel
          key={`${openPo.row.poNumber}::${openPo.jobId}`}
          row={openPo.row}
          jobId={openPo.jobId}
          badge={(() => {
            const c = statusChip(openPo.row);
            return { label: c.text, cls: c.cls };
          })()}
          jobName={(j) => jobName.get(j) ?? ""}
          readiness={assemblies}
          required={required}
          schedulerVendorPosUrl={schedulerVendorPosUrl}
          onSeeOnTimeline={
            view === "timeline"
              ? undefined
              : () => seeOnTimeline({ job: openPo.jobId, supplier: supplierKey(openPo.row), po: openPo.row.poNumber })
          }
          onClose={() => setOpenPo(null)}
        />
      )}

      {cardPanel && (
        <OpenPoCardPanel
          title={cardPanel.title}
          subtitle={cardPanel.subtitle}
          nav={cardPanel.nav}
          selected={cardPo}
          onSelect={(po) => {
            setCardPo(po);
            if (po && openCard) focusOn(openCard.kind === "projects" ? { job: openCard.key, po } : { supplier: openCard.key, po });
          }}
          overview={cardPanel.overview}
          body={cardPanel.body}
          jobLink={"jobLink" in cardPanel ? cardPanel.jobLink : undefined}
          onClose={() => setOpenCard(null)}
        />
      )}
    </div>
  );
}
