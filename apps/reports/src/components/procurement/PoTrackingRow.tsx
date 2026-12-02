"use client";

import { useEffect, useState } from "react";
import { loadPoTracking } from "@/lib/po-tracking-actions";
import type { PoTracking } from "@/lib/po-tracking";
import { CARRIER_LABEL, trackingUrl } from "@/lib/tracking-numbers";

// The PO panel's tracking numbers (2026-11-30), from Total ETO's PO header, else the Scheduler's
// Vendor POs (2026-12-02; po-tracking.ts), asked when the panel opens. Each number links to its
// carrier's own tracking page, opened from the viewer's browser; a number whose carrier can't be
// told is shown plain, to copy. Numbers from the Scheduler say so.

const SOURCE_TIP =
  "From the PO header in Total ETO (its Custom2 field, where buyers type tracking numbers), or from the Scheduler's Vendor POs when Total ETO has none";

export function PoTrackingRow({ poNumber }: { poNumber: string }) {
  const [state, setState] = useState<{ po: string; result: PoTracking } | null>(null);
  useEffect(() => {
    let live = true;
    loadPoTracking(poNumber)
      .then((result) => live && setState({ po: poNumber, result }))
      .catch(() => live && setState({ po: poNumber, result: { ok: false, error: "Could not read tracking from Total ETO." } }));
    return () => {
      live = false;
    };
  }, [poNumber]);

  // A result for a different PO (the panel switched POs) counts as still loading.
  const result = state?.po === poNumber ? state.result : null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="text-micro font-bold uppercase tracking-wider text-sdc-gray-400" title={SOURCE_TIP}>
        Tracking
      </span>
      {result == null ? (
        <span className="text-xs text-sdc-gray-400">Looking up…</span>
      ) : !result.ok ? (
        <span className="text-xs text-sdc-gray-400">{result.error}</span>
      ) : result.numbers.length === 0 ? (
        <span className="text-xs text-sdc-gray-400" title={SOURCE_TIP}>
          {result.schedulerOk
            ? "None in Total ETO or the Scheduler"
            : "None in Total ETO (the Scheduler couldn't be read)"}
        </span>
      ) : (
        <>
          {result.numbers.map((t) => {
            const url = trackingUrl(t);
            const carrier = t.carrier ? CARRIER_LABEL[t.carrier] : null;
            return url ? (
              <a
                key={t.number}
                href={url}
                target="_blank"
                rel="noreferrer"
                title={`Opens ${carrier}'s tracking page for ${t.number} in a new tab`}
                className="font-mono text-xs font-semibold text-sdc-blue hover:text-sdc-navy hover:underline"
              >
                <span className="mr-1 font-sans text-micro font-bold text-sdc-gray-600">{carrier}</span>
                {t.number} ↗
              </a>
            ) : (
              <span
                key={t.number}
                title="The carrier can't be told from this number, so there's no link. Copy it into the carrier's site"
                className="select-all font-mono text-xs font-semibold text-sdc-navy"
              >
                {t.number}
              </span>
            );
          })}
          {result.source === "scheduler" && (
            <span
              className="text-micro text-sdc-gray-400"
              title="Total ETO has no tracking for this PO; these are from the Scheduler's Vendor POs"
            >
              From the Scheduler
            </span>
          )}
        </>
      )}
    </div>
  );
}
