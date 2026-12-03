"use client";

import type { RequiredState } from "@/components/open-pos/PoTimeline";
import { CARRIER_LABEL, trackingUrl, type PoTrackingNumbers, type TrackingNumber, type TrackingSource } from "@/lib/tracking-numbers";

// Open POs' Tracking column (2026-12-02, by request: after Required), on the cards and in the
// Table. The PO's tracking numbers from Total ETO, else the Scheduler's Vendor POs
// (po-tracking.ts getTrackedPos), read once for every open PO when the page is up. Each number
// links to its carrier's own tracking page, like the PO panel's Tracking row (PoTrackingRow);
// one whose carrier can't be told is shown plain.
//
// `short` (the cards, where the column is narrow): the first number as carrier + last 4 digits,
// "+N" for any more, every number and where they came from on hover. Otherwise every number in
// full, with a faint "Scheduler" when they came from there.

const SOURCE: Record<TrackingSource, string> = {
  totaleto: "From the PO in Total ETO",
  scheduler: "From the Scheduler's Vendor POs (Total ETO has none for this PO)",
};

const describe = (t: TrackingNumber) => `${t.carrier ? `${CARRIER_LABEL[t.carrier]} ` : ""}${t.number}`;

function NumberLink({ t, short, source }: { t: TrackingNumber; short: boolean; source: TrackingSource }) {
  const url = trackingUrl(t);
  const carrier = t.carrier ? CARRIER_LABEL[t.carrier] : null;
  const text = short && t.number.length > 6 ? `…${t.number.slice(-4)}` : t.number;
  const body = (
    <>
      {carrier && <span className="mr-1 font-sans text-micro font-bold text-sdc-gray-600">{carrier}</span>}
      {text}
    </>
  );
  return url ? (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      // A card row opens its parts on click: the link must not do that too.
      onClick={(e) => e.stopPropagation()}
      title={`Opens ${carrier}'s tracking page for ${t.number} in a new tab. ${SOURCE[source]}`}
      className="whitespace-nowrap font-mono text-label font-semibold text-sdc-blue hover:text-sdc-navy hover:underline"
    >
      {body}
    </a>
  ) : (
    <span
      onClick={(e) => e.stopPropagation()}
      title={`${t.number}: the carrier can't be told from this number, so there's no link. Copy it into the carrier's site. ${SOURCE[source]}`}
      className="select-all whitespace-nowrap font-mono text-label font-semibold text-sdc-navy"
    >
      {body}
    </span>
  );
}

export function TrackingCell({ tracking, state, short = false }: { tracking: PoTrackingNumbers | undefined; state: RequiredState; short?: boolean }) {
  if (state === "loading") return <span className="text-label text-sdc-gray-400" title="Loading tracking from Total ETO and the Scheduler">…</span>;
  if (state === "failed") return <span className="text-label text-sdc-gray-400" title="Tracking couldn't be read from Total ETO">?</span>;
  if (!tracking?.numbers.length)
    return (
      <span className="text-label text-sdc-gray-400" title="No tracking number in Total ETO or the Scheduler's Vendor POs">
        –
      </span>
    );
  const { numbers, source } = tracking;
  if (short) {
    const more = numbers.length - 1;
    return (
      <span className="inline-flex items-baseline gap-1" title={more ? `${numbers.length} tracking numbers: ${numbers.map(describe).join(", ")}. ${SOURCE[source]}` : undefined}>
        <NumberLink t={numbers[0]} short source={source} />
        {more > 0 && <span className="text-micro font-semibold text-sdc-gray-600">+{more}</span>}
      </span>
    );
  }
  return (
    <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      {numbers.map((t) => (
        <NumberLink key={t.number} t={t} short={false} source={source} />
      ))}
      {source === "scheduler" && (
        <span className="text-micro text-sdc-gray-400" title={SOURCE.scheduler}>
          Scheduler
        </span>
      )}
    </span>
  );
}
