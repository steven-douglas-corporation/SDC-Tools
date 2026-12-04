"use client";

import { useEffect, useState } from "react";
import { BuildReadinessDrawer, type DrawerBadge } from "@/components/build-readiness/BuildReadinessDrawer";
import { Stat } from "@/components/procurement/PoDetailPanel";
import { PoTrackingRow } from "@/components/procurement/PoTrackingRow";
import { READY_NOW_BAR, READY_THEN_BAR, ReadinessBar } from "@/components/open-pos/ReadinessBar";
import type { RequiredState } from "@/components/open-pos/PoTimeline";
import { TOOLBAR_BTN_COMPACT, TOOLBAR_BTN_NEUTRAL } from "@/components/ui/classnames";
import { usd, usdExact } from "@/components/ui/format";
import { useWorkspaceActions } from "@/components/useWorkspaceActions";
import { useSplitNav } from "@/components/useSplitNav";
import { fmtDate } from "@/lib/po-detail";
import { fitsSplit } from "@/lib/split-view";
import { isChargeLine, poDates, vsRequired, type OpenPoLine, type OpenPoRow } from "@/lib/open-pos-rules";
import { poImpact, type AssemblyReadiness, type JobAssemblies } from "@/lib/open-pos-assemblies";
import type { PoBomContext, PoBomUse } from "@/lib/open-po-bom";
import { loadPoBomContext } from "@/lib/open-pos-actions";

// ── One PO, opened from Open POs: its own panel (2026-12-03, by request) ──────────────────
//
// Built around what the PO does for the build. First, for each job it charges (the card's job
// first): the job's readiness now and once this PO arrives, and the same for each assembly its
// parts are for, with the lines that feed it; lines on no assembly and charges apart. These are
// the card bar's and assembly headings' figures (open-pos-assemblies.ts poImpact), from the
// Build Readiness snapshot the page already read. Then the PO's own lines, from the data the
// cards use, so the panel and the card tell the same story. (It used to open Job Details' PO
// panel, which shows the JOB's view of each part, e.g. "received" for a part the job already
// has from another PO while this PO's line is still to come.) Where each part is used in the
// BOM is asked of Total ETO for this one PO (open-po-bom.ts) and fills in when it arrives.

const pctOf = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

function UsedIn({ uses, state }: { uses: PoBomUse[] | undefined; state: "loading" | "failed" | "done" }) {
  if (state === "loading") return <span className="text-sdc-gray-400">Looking up…</span>;
  if (state === "failed") return <span className="text-sdc-gray-400">–</span>;
  if (!uses?.length) return <span className="text-sdc-gray-400" title="This part is not on the job's BOM, so nothing is waiting on it there">Not in the BOM</span>;
  return (
    <span className="flex flex-col gap-0.5">
      {uses.map((u, i) => (
        <span
          key={i}
          className="leading-tight"
          title={`${u.section}. ${u.assemblyPn} ${u.assemblyDesc}. Qty ${u.qty}${u.neededBy ? `, required by ${fmtDate(u.neededBy)}` : ""}${u.onHold ? ". On engineering hold" : ""}`}
        >
          <span className="font-mono text-sdc-navy">{u.assemblyPn}</span> <span className="text-sdc-gray-600">{u.assemblyDesc}</span>
          {u.neededBy && <span className="text-sdc-gray-400"> · required {fmtDate(u.neededBy)}</span>}
          {u.onHold && <span className="ml-1 rounded bg-sdc-yellow-bg px-1 text-micro font-bold text-sdc-yellow-text">HOLD</span>}
        </span>
      ))}
    </span>
  );
}

const asOfText = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const gainOf = (r: AssemblyReadiness) => (r.now != null && r.after != null ? r.after - r.now : 0);
const qtyText = (x: number) => x.toLocaleString(undefined, { maximumFractionDigits: 1 });

/** This PO's lines among `lineIds`, as short text: "0305521 · 3 to come", "BRKT-1 · here". */
function LinesFeeding({ lineIds, lineById }: { lineIds: string[]; lineById: ReadonlyMap<string, OpenPoLine> }) {
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-label text-sdc-gray-600">
      {lineIds.map((id) => {
        const l = lineById.get(id);
        if (!l) return null;
        const left = outstanding(l);
        return (
          <span key={id} title={l.description ?? undefined}>
            <span className="font-mono text-sdc-navy">{l.partNumber ?? "–"}</span>
            <span className="text-sdc-gray-400"> · {l.receivedQty == null ? "no receipt data" : left > 0 ? `${qtyText(left)} to come` : "here"}</span>
          </span>
        );
      })}
    </span>
  );
}

/** What this PO does for one job's readiness and its assemblies'. */
function JobImpact({
  row,
  jobId,
  jobName,
  readiness,
  lineById,
}: {
  row: OpenPoRow;
  jobId: string;
  jobName: string;
  readiness: { state: RequiredState; byJob: ReadonlyMap<string, JobAssemblies> };
  lineById: ReadonlyMap<string, OpenPoLine>;
}) {
  const ja = readiness.byJob.get(jobId);
  const impact = readiness.state === "ok" ? poImpact(row, jobId, ja) : null;
  const heading = (
    <a href={`/job-hours?jobs=${encodeURIComponent(jobId)}`} title={`Open ${jobId} in Job Details`} className="text-sm font-bold text-sdc-navy hover:underline">
      {jobId}
      {jobName && <span className="font-semibold text-sdc-gray-600"> · {jobName}</span>}
    </a>
  );
  const note = (text: string) => <p className="text-note text-sdc-gray-400">{text}</p>;
  if (readiness.state === "loading") return <section className="flex flex-col gap-1">{heading}{note("Loading readiness from Build Readiness…")}</section>;
  if (readiness.state === "failed") return <section className="flex flex-col gap-1">{heading}{note("Readiness couldn't be read from Build Readiness.")}</section>;
  if (!impact || !ja)
    return (
      <section className="flex flex-col gap-1">
        {heading}
        {note("No readiness for this job in Build Readiness yet: it covers Active jobs (not HeadStart), and fills in with its next refresh.")}
      </section>
    );

  const job = impact.job;
  const jobGain = job ? gainOf(job) : 0;
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        {heading}
        <span className="text-micro text-sdc-gray-400" title="Readiness comes from Build Readiness's last walk of the job's BOM">
          as of {asOfText(ja.computedAt)}
        </span>
      </div>

      {/* The job: the same figure as the card's bar, with only this PO's lines added. */}
      <div className="flex flex-col gap-0.5">
        <div className="flex items-center gap-3">
          <span className="w-28 shrink-0 text-label font-semibold text-sdc-gray-600">Job readiness</span>
          <ReadinessBar
            tall
            className="flex-1"
            now={job?.now ?? null}
            after={job?.after ?? null}
            title={
              job
                ? `By quantity, the same figure as Build Readiness: ${job.now}% of what this job needs is in hand now (${qtyText(job.coveredQty)} of ${qtyText(job.requiredQty)}); ${job.after}% once this PO's lines arrive (${qtyText(job.coveredAfter)})`
                : "Build Readiness has no job figure for this job: nothing on its BOM is released yet"
            }
          />
        </div>
        {job && (
          <p className="pl-[7.75rem] text-note text-sdc-gray-400">
            {jobGain > 0
              ? `+${jobGain} ${jobGain === 1 ? "point" : "points"} once this PO arrives`
              : "Nothing more once it arrives: what it brings is already in hand, or isn't on the BOM"}
          </p>
        )}
      </div>

      {/* Each assembly its parts are for, the biggest gain first. */}
      {impact.assemblies.length > 0 && (
        <ul className="flex flex-col gap-2 rounded-lg border border-sdc-border-soft p-2.5">
          {impact.assemblies.map((a) => (
            <li key={a.key} className="flex flex-col gap-0.5">
              <div className="flex items-center gap-3">
                <span className="w-1/2 min-w-0 truncate text-label font-semibold text-sdc-gray-600" title={a.label}>
                  {a.label}
                </span>
                <ReadinessBar
                  className="flex-1"
                  now={a.readiness.now}
                  after={a.readiness.after}
                  title={`${a.label}: ${a.readiness.now}% of its own parts in hand now (${qtyText(a.readiness.coveredQty)} of ${qtyText(a.readiness.requiredQty)}); ${a.readiness.after}% once this PO's lines arrive${
                    a.loose ? ". A section's loose parts: on the BOM, under no assembly" : ""
                  }`}
                />
              </div>
              <LinesFeeding lineIds={a.lineIds} lineById={lineById} />
            </li>
          ))}
        </ul>
      )}

      {impact.notOnBom.length > 0 && (
        <div
          className="flex flex-wrap items-baseline gap-x-2 text-label"
          title="Parts that aren't on this job's BOM at all, as Build Readiness last read it, so they add nothing to readiness. Often a part-number or BOM data error worth checking with the buyer"
        >
          <span className="font-semibold text-sdc-gray-600">Not on the BOM:</span>
          <LinesFeeding lineIds={impact.notOnBom} lineById={lineById} />
        </div>
      )}
      {impact.charges.length > 0 && (
        <p className="text-label text-sdc-gray-400" title="Shipping, fee and tariff lines are charges, not parts: they never change readiness">
          <span className="font-semibold">Charges:</span> {impact.charges.map((id) => lineById.get(id)?.partNumber ?? "–").join(", ")} · no effect on readiness
        </p>
      )}
    </section>
  );
}

export type OpenPoBodyProps = {
  row: OpenPoRow;
  /** The job it was opened from (the card's, else the PO's first): shown first. */
  jobId: string;
  jobName: (jobId: string) => string;
  /** The page's Build Readiness read (assemblies and job parts per job). */
  readiness: { state: RequiredState; byJob: ReadonlyMap<string, JobAssemblies> };
  /** The page's BOM required dates by line (`pod:<id>`), the cards' Required column. */
  required: { state: RequiredState; byLine: ReadonlyMap<string, string> };
  schedulerVendorPosUrl?: string;
  /** Switches Open POs to its Timeline, landed on this PO (absent on the Timeline itself). */
  onSeeOnTimeline?: () => void;
};

/** The PO panel on its own (Table, Timeline): the drawer, headed by the PO. */
export function OpenPoPanel({ badge, onClose, ...body }: OpenPoBodyProps & { badge: DrawerBadge & { title?: string }; onClose: () => void }) {
  const { row } = body;
  return (
    <BuildReadinessDrawer
      title={`PO ${row.poNumber}`}
      subtitle={poSubtitle(row)}
      badge={badge}
      breadcrumb={[`PO ${row.poNumber}`]}
      onBreadcrumbClick={() => {}}
      onClose={onClose}
    >
      <OpenPoBody {...body} />
    </BuildReadinessDrawer>
  );
}

/** "Acme · ordered Sep 1, 2026 · 3 lines": the PO panel's subtitle. */
export const poSubtitle = (row: OpenPoRow) =>
  `${row.suppliers.join(", ") || "No supplier"} · ordered ${fmtDate(row.purchaseDate)} · ${row.items.length} ${row.items.length === 1 ? "line" : "lines"}`;

/**
 * The PO panel's contents (2026-12-04): in its own drawer (OpenPoPanel), or on the right of a
 * card's panel when the PO is picked there (OpenPoCardPanel).
 */
export function OpenPoBody({ row, jobId, jobName, readiness, required, schedulerVendorPosUrl, onSeeOnTimeline }: OpenPoBodyProps) {
  const [bom, setBom] = useState<PoBomContext | null>(null);
  useEffect(() => {
    let live = true;
    loadPoBomContext(row.poNumber, row.jobIds)
      .then((r) => live && setBom(r))
      .catch(() => live && setBom({ ok: false, error: "Could not read the BOM. The PO's lines are still shown." }));
    return () => {
      live = false;
    };
  }, [row.poNumber, row.jobIds]);

  // A part number clicked: Job Details for its job beside Open POs, with that part highlighted
  // in its Parts List (?part=, the Parts List's own drill). Already split: the other side shows
  // it. Too narrow for two readable panes (fitsSplit, measured on <main>): a new browser tab.
  const { openInSplitView } = useWorkspaceActions();
  const { isSplit } = useSplitNav();
  const openPartInJobDetails = (job: string, itemId: number) => {
    const params = { jobs: job, part: String(itemId) };
    const main = document.getElementById("main-content");
    if ((isSplit || fitsSplit(main?.clientWidth ?? window.innerWidth)) && openInSplitView("/job-hours", { params })) return;
    window.open(`/job-hours?${new URLSearchParams(params)}`, "_blank", "noopener");
  };

  const state = bom == null ? "loading" : bom.ok ? "done" : "failed";
  const usesByLine = new Map<string, PoBomUse[]>();
  if (bom?.ok) for (const u of bom.uses) usesByLine.set(u.lineId, [...(usesByLine.get(u.lineId) ?? []), u]);
  const lineById = new Map(row.items.map((l) => [l.lineId, l]));
  const jobs = [jobId, ...row.jobIds.filter((j) => j !== jobId)];

  const m = row.money;
  const p = pctOf(m.received, m.ordered);
  const multiJob = row.jobIds.length > 1;
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const lines = [...row.items].sort((a, b) => outstanding(b) - outstanding(a) || (a.expected ?? "9").localeCompare(b.expected ?? "9"));
  // The PO's next part to arrive, dated as the cards' Expected and Required columns (poDates).
  const dates = poDates(row.items, undefined, required.byLine);
  /** A line still to come that is expected after the BOM's required date for it. */
  const lineAfter = (l: OpenPoLine) => {
    const req = required.byLine.get(l.lineId);
    return outstanding(l) > 0 && !!req && !!l.expected && l.expected > req;
  };
  const vs = dates.outstanding ? vsRequired(dates.expected, dates.required) : null;
  const expectedLate = dates.outstanding && !!dates.expected && dates.expected < today;

  return (
      <div className="flex flex-col gap-4 p-4">
        {/* When it comes against when the build needs it (2026-12-03, by request): the PO's next
            part to arrive, as the cards' Expected and Required columns date it. */}
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          <TipStat
            tip="When the PO's next part to arrive is expected: the vendor's re-promised date when there is one, as in the cards' Expected column. Red when that is before today"
            label="Expected"
            value={dates.outstanding ? (dates.expected ? fmtDate(dates.expected) : "No date") : "All here"}
            tone={expectedLate ? "danger" : undefined}
          />
          <TipStat
            tip={
              required.state === "failed"
                ? "The BOM's required dates couldn't be read"
                : "When the BOM needs the PO's next part to arrive: its required date, as in the cards' Required column. Red when it is expected after that"
            }
            label="Required"
            value={
              !dates.outstanding
                ? "–"
                : required.state === "loading"
                  ? "…"
                  : required.state === "failed"
                    ? "Unavailable"
                    : dates.required
                      ? fmtDate(dates.required)
                      : "Not on the BOM"
            }
            tone={vs && !vs.onTime ? "danger" : undefined}
          />
          {vs && (
            <span
              className={`text-note font-semibold ${vs.onTime ? "text-sdc-green-text" : "text-sdc-red-text"}`}
              title="The PO's next part to arrive: its expected date against the BOM's required date for it"
            >
              {vs.onTime ? (vs.days === 0 ? "On the day it's required" : `${vs.days} ${vs.days === 1 ? "day" : "days"} before it's required`) : `${vs.days} ${vs.days === 1 ? "day" : "days"} after it's required`}
            </span>
          )}
        </div>

        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3
              className="text-xs font-semibold uppercase tracking-wide text-sdc-muted"
              title="Readiness by quantity, as on the cards and the assembly headings: in hand now (solid), and once this PO's lines arrive (the lighter part)"
            >
              What this PO does for the build
            </h3>
            <span className="flex items-center gap-3 text-micro text-sdc-gray-400" aria-hidden>
              <span className="flex items-center gap-1">
                <span className={`inline-block h-2 w-3 rounded-sm ${READY_NOW_BAR}`} /> In hand now
              </span>
              <span className="flex items-center gap-1">
                <span className={`inline-block h-2 w-3 rounded-sm ${READY_THEN_BAR}`} /> Once this PO arrives
              </span>
            </span>
          </div>
          {jobs.map((j) => (
            <JobImpact key={j} row={row} jobId={j} jobName={jobName(j)} readiness={readiness} lineById={lineById} />
          ))}
        </div>

        <div className="overflow-x-auto rounded-lg border border-sdc-border">
          <table className="w-full text-sm">
            <thead className="bg-sdc-gray-100 text-left text-micro font-bold uppercase tracking-wider text-sdc-gray-400">
              <tr>
                <th className="px-3 py-1.5" title="Part number and description from the PO line. Click a part number to see it in Job Details' Parts List">
                  Part
                </th>
                {multiJob && (
                  <th className="px-2 py-1.5" title="The job this line charges">
                    Job
                  </th>
                )}
                <th className="px-2 py-1.5 text-right" title="Received so far of the quantity ordered on this PO">
                  Received
                </th>
                <th className="px-2 py-1.5" title="When the line is expected. ↻ means the vendor re-promised a new date">
                  Expected
                </th>
                <th className="px-2 py-1.5" title="When the BOM needs the part: its required date (the earliest, when the part is used in more than one place). Red when it is expected after that">
                  Required
                </th>
                <th className="px-2 py-1.5 text-right" title="Value still to be invoiced on this line">
                  Left to invoice
                </th>
                <th className="px-3 py-1.5" title="Where the part is used in the job's BOM, and its required date there. Looked up when this panel opens">
                  Used in
                </th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => {
                const late = outstanding(l) > 0 && !!l.expected && l.expected < today;
                const repromised = outstanding(l) > 0 && !!l.original && !!l.expected && l.original !== l.expected;
                return (
                  <tr key={l.lineId} className="border-t border-sdc-border-soft/60 align-top">
                    <td className="px-3 py-1.5">
                      {l.itemId != null && !isChargeLine(l) ? (
                        <button
                          type="button"
                          onClick={() => openPartInJobDetails(l.jobId, l.itemId!)}
                          title={`Show ${l.partNumber ?? "this part"} in job ${l.jobId}'s Parts List, in Job Details`}
                          className="font-mono text-note font-semibold text-sdc-blue hover:underline"
                        >
                          {l.partNumber ?? "–"}
                        </button>
                      ) : (
                        <div className="font-mono text-note font-semibold text-sdc-navy">{l.partNumber ?? "–"}</div>
                      )}
                      <div className="text-label text-sdc-gray-600">{l.description}</div>
                    </td>
                    {multiJob && (
                      <td className="px-2 py-1.5 text-note">
                        <a href={`/job-hours?jobs=${encodeURIComponent(l.jobId)}`} title={`Open ${l.jobId} in Job Details`} className="text-sdc-blue hover:underline">
                          {l.jobId}
                        </a>
                      </td>
                    )}
                    <td
                      className="px-2 py-1.5 text-right font-mono text-label tabular-nums text-sdc-gray-600"
                      title={
                        l.quantity <= 0
                          ? "A credit or return on the PO, nothing to receive"
                          : isChargeLine(l)
                            ? "A shipping, fee or tariff charge, not a part. Left out of the received counts and readiness"
                            : l.receivedQty == null
                              ? "No receiving data for this line"
                              : `${Math.min(l.receivedQty, l.quantity)} of ${l.quantity} received on this PO`
                      }
                    >
                      {l.quantity <= 0 ? "Credit" : isChargeLine(l) ? "Charge" : `${l.receivedQty == null ? "?" : Math.min(l.receivedQty, l.quantity)}/${l.quantity}`}
                    </td>
                    <td
                      className={`whitespace-nowrap px-2 py-1.5 font-mono text-label ${late ? "font-semibold text-sdc-red-text" : "text-sdc-gray-600"}`}
                      title={
                        isChargeLine(l)
                          ? "A charge, not a part: nothing to deliver"
                          : repromised
                            ? `Re-promised by the vendor. Originally due ${fmtDate(l.original)}`
                            : outstanding(l) <= 0
                              ? "Everything on this line has arrived"
                              : undefined
                      }
                    >
                      {l.quantity <= 0 || isChargeLine(l) ? "–" : outstanding(l) <= 0 ? "Here" : l.expected ? fmtDate(l.expected) : "No date"}
                      {repromised && <span className="text-sdc-blue"> ↻</span>}
                    </td>
                    <td
                      className={`whitespace-nowrap px-2 py-1.5 font-mono text-label ${lineAfter(l) ? "font-semibold text-sdc-red-text" : "text-sdc-gray-600"}`}
                      title={lineAfter(l) ? "Expected after the BOM needs it" : undefined}
                    >
                      {l.quantity <= 0 || isChargeLine(l) ? "–" : required.state === "loading" ? "…" : (required.byLine.get(l.lineId) ? fmtDate(required.byLine.get(l.lineId)!) : "–")}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono text-label tabular-nums text-sdc-navy" title={usdExact(l.leftToInvoice)}>
                      {l.leftToInvoice === 0 ? "–" : usd(l.leftToInvoice)}
                    </td>
                    <td className="px-3 py-1.5 text-label">
                      {isChargeLine(l) ? <span className="text-sdc-gray-400">–</span> : <UsedIn uses={usesByLine.get(l.lineId)} state={state} />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {bom && !bom.ok && <p className="text-note text-sdc-gray-400">{bom.error}</p>}

        {/* The money, after the build: what it costs and what is still to be billed. */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <TipStat tip={`The PO's parts at PO price: ${usdExact(m.ordered)}. Shipping, fee and tariff charges aren't counted here; they are in Left to invoice`} label="Ordered" value={usd(m.ordered)} />
          <TipStat tip={`Ordered but not here yet, at PO price: ${usdExact(m.notReceived)}`} label="Not yet received" value={usd(m.notReceived)} />
          <TipStat
            tip={`Not here yet, on lines past their expected date: ${usdExact(m.late)}`}
            label="Late"
            value={usd(m.late)}
            tone={m.late > 0 ? "danger" : undefined}
          />
          <TipStat
            tip={`Invoiced (GL-posted) for parts that aren't here yet, such as a prepayment: ${usdExact(m.invoicedNotReceived)}. Charges aren't counted`}
            label="Invoiced, not received"
            value={usd(m.invoicedNotReceived)}
          />
          <TipStat
            tip={`Here, at PO price, but not yet invoiced (GL-posted): ${usdExact(m.receivedNotInvoiced)}`}
            label="Received, not invoiced"
            value={usd(m.receivedNotInvoiced)}
          />
          <TipStat tip={`Still to be invoiced on the PO, received or not, charges included: ${usdExact(m.leftToInvoice)}`} label="Left to invoice" value={usd(m.leftToInvoice)} />
        </div>
        <div className="flex items-center gap-2" title={`${p}% of the PO's value has arrived: ${usdExact(m.received)} of ${usdExact(m.ordered)}, at PO price`}>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-sdc-gray-100">
            <div className={`h-full rounded-full ${p >= 100 ? "bg-sdc-green" : m.late > 0 ? "bg-sdc-navy" : "bg-sdc-blue"}`} style={{ width: `${Math.min(100, p)}%` }} />
          </div>
          <span className="w-24 shrink-0 text-right text-note font-semibold tabular-nums text-sdc-gray-600">{p}% received</span>
        </div>
        <PoTrackingRow poNumber={row.poNumber} />

        <div className="flex flex-wrap gap-2">
          {jobs.map((j) => (
            <a key={j} href={`/job-hours?jobs=${encodeURIComponent(j)}`} title={`Open ${j} in Job Details, with its full Parts List`} className={`${TOOLBAR_BTN_COMPACT} ${TOOLBAR_BTN_NEUTRAL}`}>
              {j}
              {jobName(j) ? ` · ${jobName(j)}` : ""} in Job Details
            </a>
          ))}
          {onSeeOnTimeline && (
            <button
              type="button"
              onClick={onSeeOnTimeline}
              title="Switch to the Timeline, scrolled to this PO: when it is expected against when the BOM needs it"
              className={`${TOOLBAR_BTN_COMPACT} ${TOOLBAR_BTN_NEUTRAL}`}
            >
              See on timeline
            </button>
          )}
          {schedulerVendorPosUrl && (
            <a
              href={schedulerVendorPosUrl}
              target="_blank"
              rel="noreferrer"
              title="Opens the Scheduler's Vendor POs page in a new tab, where buyers set ETAs, tracking and notes"
              className={`${TOOLBAR_BTN_COMPACT} ${TOOLBAR_BTN_NEUTRAL}`}
            >
              Chase in Scheduler ↗
            </a>
          )}
        </div>
      </div>
  );
}

/** A figure with a hover note (the shared Stat has none). */
function TipStat({ tip, ...stat }: { tip: string } & Parameters<typeof Stat>[0]) {
  return (
    <div title={tip}>
      <Stat {...stat} />
    </div>
  );
}

/** Quantity still to arrive on a line (0 when receipts are unknown, or it is a credit or a charge). */
function outstanding(l: OpenPoLine): number {
  if (l.receivedQty == null || l.quantity <= 0 || isChargeLine(l)) return 0;
  return Math.max(0, l.quantity - l.receivedQty);
}
