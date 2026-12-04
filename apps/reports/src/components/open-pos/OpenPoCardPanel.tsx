"use client";

import { Fragment, useEffect, useRef, type ReactNode } from "react";
import { BuildReadinessDrawer, type DrawerBadge } from "@/components/build-readiness/BuildReadinessDrawer";
import { OpenPoBody, poSubtitle, type OpenPoBodyProps } from "@/components/open-pos/OpenPoPanel";
import { DeliveryPie, ReadinessStepChart } from "@/components/open-pos/OpenPoCharts";
import { READY_NOW_BAR, READY_THEN_BAR, ReadinessBar } from "@/components/open-pos/ReadinessBar";
import { TOOLBAR_BTN_COMPACT, TOOLBAR_BTN_NEUTRAL } from "@/components/ui/classnames";
import type { ReadinessStep } from "@/lib/open-pos-assemblies";
import type { DeliveryMix, OpenPoRow } from "@/lib/open-pos-rules";

// ── A card, opened: its overview and every PO on it, in one panel (2026-12-04, by request) ──
//
// Clicking a card opens this on its overview; clicking a PO row on a card opens it on that PO.
// Down the left: Overview, then the card's POs under the card's own headings (assembly, supplier
// or job), by PO number. On the right: the overview's pictures, or the picked PO in the PO panel's
// own layout (OpenPoBody), so stepping from PO to PO never leaves the card. It replaces the card
// details panel (OpenPoGroupDetail), which listed every PO's lines in one long table.

export type CardNavPo = { row: OpenPoRow; dot: string; tip: string };
/** A heading's POs in the list. `section`: shown once above the first group under it. */
export type CardNavGroup = { section?: string; label: string; title?: string; pos: CardNavPo[] };

/** The overview's pictures and figures, worked out by the page from what the card shows. */
export type CardOverview = {
  /** Project cards: the job's readiness now → once the card's POs arrive, and when it reaches 100%. */
  readiness?: { now: number | null; after: number | null; ready?: string; title: string };
  /** Project cards: readiness over time on all the job's open POs (null: no readiness data). */
  steps?: { steps: ReadinessStep[]; withUndated: number } | null;
  /** Project cards: each top-level assembly, under its section. */
  assemblies?: { section: string; rows: { key: string; label: string; now: number | null; after: number | null; ready?: string; readyTip?: string; title: string }[] }[];
  /** Supplier cards: each job its POs charge, readiness now → once this supplier's POs arrive. */
  jobs?: { jobId: string; label: string; now: number | null; after: number | null; title: string }[];
  mix: DeliveryMix;
  /** Why there are no readiness pictures, when there aren't (loading, no data, a supplier card). */
  note?: string;
};

export function OpenPoCardPanel({
  title,
  subtitle,
  badge,
  nav,
  selected,
  onSelect,
  overview,
  body,
  jobLink,
  onClose,
}: {
  title: string;
  subtitle: string;
  badge?: DrawerBadge;
  nav: CardNavGroup[];
  /** The PO shown on the right (its number); null for the overview. */
  selected: string | null;
  onSelect: (poNumber: string | null) => void;
  overview: CardOverview;
  /** Project cards: the job, for the header's Job Details button (2026-12-04, by request: the card itself opens this panel). */
  jobLink?: { jobId: string; name: string };
  /** The PO panel's contents for a PO of this card (the job each opens on is the page's call). */
  body: (row: OpenPoRow) => Omit<OpenPoBodyProps, "row">;
  onClose: () => void;
}) {
  const rows = nav.flatMap((g) => g.pos.map((p) => p.row));
  const pick = selected ? rows.find((r) => r.poNumber === selected) : undefined;
  const order = [...new Set(rows.map((r) => r.poNumber))];
  const at = pick ? order.indexOf(pick.poNumber) : -1;

  // Keep the picked PO in view in the list, and the right side at its top on each pick.
  const listRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
    listRef.current?.querySelector<HTMLElement>("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  return (
    <BuildReadinessDrawer title={title} subtitle={subtitle} badge={badge} breadcrumb={[title]} onBreadcrumbClick={() => {}} onClose={onClose}
      size="wide"
      actions={
        jobLink && (
          <a
            href={`/job-hours?jobs=${encodeURIComponent(jobLink.jobId)}`}
            title={`Open ${jobLink.jobId} in Job Details.`}
            className={`${TOOLBAR_BTN_COMPACT} ${TOOLBAR_BTN_NEUTRAL}`}
          >
            Open in Job Details
          </a>
        )
      }
    >
      <div className="flex h-full min-h-0">
        <nav ref={listRef} aria-label="This card's POs" className="styled-scrollbar w-64 shrink-0 overflow-y-auto border-r border-sdc-border-soft bg-slate-50/60 py-2">
          <NavItem current={!pick} onClick={() => onSelect(null)} title="The card's readiness and deliveries.">
            <span className="font-semibold">Overview</span>
          </NavItem>
          {nav.map((g, gi) => (
            <Fragment key={`${g.label}:${gi}`}>
              {/* A section's name once, above its first group (the assembly tree). */}
              {g.section && g.section !== nav[gi - 1]?.section && (
                <div className="mt-3 truncate px-3 text-micro font-bold uppercase tracking-wider text-sdc-gray-400" title={g.section}>
                  {g.section}
                </div>
              )}
              {g.label && (
                <div className="mt-1.5 truncate px-3 pb-0.5 text-label font-semibold text-sdc-gray-600" title={g.title ?? g.label}>
                  {g.label}
                </div>
              )}
              {g.pos.map((p) => (
                <NavItem key={`${gi}:${p.row.poNumber}`} current={pick?.poNumber === p.row.poNumber} onClick={() => onSelect(p.row.poNumber)} title={p.tip}>
                  <span aria-hidden className={`inline-block h-2 w-2 shrink-0 rounded-full ${p.dot}`} />
                  <span className="font-mono font-semibold text-sdc-blue">{p.row.poNumber}</span>
                  <span className="min-w-0 truncate text-sdc-gray-600">{p.row.suppliers.join(", ")}</span>
                </NavItem>
              ))}
            </Fragment>
          ))}
        </nav>

        <div ref={mainRef} className="styled-scrollbar min-w-0 flex-1 overflow-y-auto">
          {pick ? (
            <>
              <div className="flex items-center justify-between gap-3 border-b border-sdc-border-soft px-4 py-2.5">
                <div className="min-w-0">
                  <div className="font-mono text-sm font-bold text-sdc-navy">PO {pick.poNumber}</div>
                  <div className="truncate text-xs text-sdc-gray-600">{poSubtitle(pick)}</div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <StepButton label="‹" title="The PO above in the list." disabled={at <= 0} onClick={() => onSelect(order[at - 1])} />
                  <span className="w-12 text-center text-note tabular-nums text-sdc-gray-400">
                    {at + 1} of {order.length}
                  </span>
                  <StepButton label="›" title="The PO below in the list." disabled={at < 0 || at >= order.length - 1} onClick={() => onSelect(order[at + 1])} />
                </div>
              </div>
              <OpenPoBody key={pick.poNumber} row={pick} {...body(pick)} />
            </>
          ) : (
            <Overview o={overview} />
          )}
        </div>
      </div>
    </BuildReadinessDrawer>
  );
}

function NavItem({ current, onClick, title, children }: { current: boolean; onClick: () => void; title?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-current={current}
      onClick={onClick}
      title={title}
      className={`flex w-full items-center gap-2 border-l-2 px-3 py-1 text-left text-label ${
        current ? "border-sdc-blue bg-sdc-blue-light text-sdc-navy" : "border-transparent hover:bg-slate-100"
      }`}
    >
      {children}
    </button>
  );
}

function StepButton({ label, title, disabled, onClick }: { label: string; title: string; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className="rounded px-2 py-0.5 text-base leading-none text-sdc-gray-600 hover:bg-sdc-gray-100 disabled:opacity-30 disabled:hover:bg-transparent"
    >
      {label}
    </button>
  );
}

function SectionTitle({ title, tip, right }: { title: string; tip: string; right?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-sdc-muted" title={tip}>
        {title}
      </h3>
      {right}
    </div>
  );
}

const Key = () => (
  <span className="flex items-center gap-3 text-micro text-sdc-gray-400" aria-hidden>
    <span className="flex items-center gap-1">
      <span className={`inline-block h-2 w-3 rounded-sm ${READY_NOW_BAR}`} /> In hand now
    </span>
    <span className="flex items-center gap-1">
      <span className={`inline-block h-2 w-3 rounded-sm ${READY_THEN_BAR}`} /> Once the card&apos;s POs arrive
    </span>
  </span>
);

function Overview({ o }: { o: CardOverview }) {
  const r = o.readiness;
  return (
    <div className="flex flex-col gap-6 p-4">
      {r && (
        <section className="flex flex-col gap-2" title={r.title}>
          <SectionTitle title="Job readiness" tip="Build Readiness's figure by quantity: in hand now, and once the card's POs arrive." right={<Key />} />
          <div className="flex items-baseline gap-3">
            <span className="text-3xl font-bold tabular-nums text-sdc-navy">{r.now == null ? "–" : `${r.now}%`}</span>
            {r.now != null && r.after != null && r.after > r.now && (
              <>
                <span className="text-xl text-sdc-gray-400">→</span>
                <span className="text-3xl font-bold tabular-nums text-sdc-blue">{r.after}%</span>
              </>
            )}
            {r.ready && <span className="text-sm text-sdc-gray-600">{r.ready}</span>}
          </div>
          <ReadinessBar tall now={r.now} after={r.after} />
        </section>
      )}

      {o.steps && (
        <section className="flex flex-col gap-2">
          <SectionTitle title="Readiness over time" tip="How readiness rises as the job's open POs are expected to arrive." />
          <ReadinessStepChart steps={o.steps.steps} today={o.steps.steps[0].date} withUndated={o.steps.withUndated} />
        </section>
      )}

      {o.assemblies && o.assemblies.length > 0 && (
        <section className="flex flex-col gap-2">
          <SectionTitle title="Assemblies" tip="Each top-level assembly: in hand now, and once the card's POs arrive." right={<Key />} />
          <div className="flex flex-col gap-3">
            {o.assemblies.map((s) => (
              <div key={s.section} className="flex flex-col gap-1.5">
                <div className="text-micro font-bold uppercase tracking-wider text-sdc-gray-400">{s.section}</div>
                {s.rows.map((a) => (
                  <div key={a.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)_9.5rem] items-center gap-3" title={a.title}>
                    <span className="truncate text-label font-semibold text-sdc-gray-600">{a.label}</span>
                    <ReadinessBar now={a.now} after={a.after} />
                    <span className="truncate text-note text-sdc-gray-400" title={a.readyTip}>
                      {a.ready ?? ""}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {o.jobs && o.jobs.length > 0 && (
        <section className="flex flex-col gap-2">
          <SectionTitle title="Jobs these POs charge" tip="Each job's readiness: in hand now, and once this supplier's POs arrive." right={<Key />} />
          <div className="flex flex-col gap-1.5">
            {o.jobs.map((j) => (
              <div key={j.jobId} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] items-center gap-3" title={j.title}>
                <span className="truncate text-label font-semibold text-sdc-gray-600">{j.label}</span>
                <ReadinessBar now={j.now} after={j.after} />
              </div>
            ))}
          </div>
        </section>
      )}

      {o.note && <p className="text-note text-sdc-gray-400">{o.note}</p>}

      <section className="flex flex-col gap-2">
        <SectionTitle
          title="Deliveries still to come"
          tip="The card's part lines still to come: past their expected date, or arriving after or by when the BOM needs them."
        />
        <DeliveryPie mix={o.mix} />
      </section>
    </div>
  );
}
