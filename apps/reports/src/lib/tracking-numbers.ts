// ── Tracking numbers out of a free-text field (2026-11-30) ────────────────────────────────
//
// Total ETO has no tracking field. Two buyers type tracking numbers into the PO header's
// unlabeled Custom2 (tblPurchaseOrderHeader.PurchaseOrderHeaderCustom2), however they like:
// several at once, commas or line breaks between them, a carrier word in front ("DHL …"), a
// UPS number written with spaces ("1Z 999 AA1 …"), the same number twice. This picks the
// numbers out. The rules are the ones planned for the data warehouse's tracking parser
// ("Integration"."TrackingTokens", not built yet), so the two will read a field the same way:
//
//   1. Upper case; "FED EX" becomes "FEDEX".
//   2. Split into runs on anything not a letter, digit, space or hyphen (commas, semicolons,
//      slashes, line breaks).
//   3. Within a run, split on spaces / hyphens. A carrier word sets the carrier for the pieces
//      after it (to the next carrier word or the run's end) and is not a number itself.
//   4. Pieces between carrier words that aren't all valid numbers on their own but match a
//      known format when joined are one number written with spaces; otherwise each piece is
//      its own.
//   5. A tracking number: a known carrier format, or 8–35 letters / digits with at least 6
//      digits. Anything else ("BI-FACIAL CHAMBERS") is a note, not a number, and is dropped.
//
// Then, for the panel: duplicates go (the same number typed twice is one shipment), and the
// carrier is the typed word if there is one, else the one the number's format says. A number
// whose carrier can't be told is still shown, without a link.
//
// Pure: no I/O, safe in client components.

export type Carrier = "ups" | "fedex" | "dhl" | "usps";

export type TrackingNumber = {
  number: string;
  /** The carrier word typed before it, else the one its format matches; null when neither. */
  carrier: Carrier | null;
};

export const CARRIER_LABEL: Record<Carrier, string> = { ups: "UPS", fedex: "FedEx", dhl: "DHL", usps: "USPS" };

/** The carrier a number's format alone points to; null when no known format matches. */
export function formatCarrier(token: string): Carrier | null {
  if (/^1Z[0-9A-Z]{16}$/.test(token)) return "ups";
  if (/^9[2-5][0-9]{20}$/.test(token)) return "usps";
  if (/^[0-9]{12}$/.test(token)) return "fedex"; // Express
  if (/^[0-9]{15}$/.test(token)) return "fedex"; // Ground
  if (/^[0-9]{10}$/.test(token)) return "dhl"; // Express; most overseas vendors
  return null;
}

const CARRIER_WORDS: Record<string, Carrier> = { UPS: "ups", DHL: "dhl", FEDEX: "fedex", FEDX: "fedex", USPS: "usps" };

const isTracking = (token: string) =>
  formatCarrier(token) != null || (/^[0-9A-Z]{8,35}$/.test(token) && token.replace(/[^0-9]/g, "").length >= 6);

/** Every tracking number in a field's text, in the order typed, each once. */
export function parseTrackingNumbers(raw: string | null | undefined): TrackingNumber[] {
  if (!raw || !raw.trim()) return [];
  const out: TrackingNumber[] = [];
  const seen = new Set<string>();
  const emit = (group: string[], hint: Carrier | null) => {
    // Rule 4: a number written with spaces.
    const joined = group.join("");
    const pieces =
      group.length > 1 && formatCarrier(joined) != null && group.some((g) => formatCarrier(g) == null) ? [joined] : group;
    for (const token of pieces) {
      if (!isTracking(token) || seen.has(token)) continue;
      seen.add(token);
      out.push({ number: token, carrier: hint ?? formatCarrier(token) });
    }
  };
  const text = raw.toUpperCase().replace(/FED\s+EX/g, "FEDEX");
  for (const run of text.split(/[^0-9A-Z -]+/)) {
    let hint: Carrier | null = null;
    let group: string[] = [];
    for (const piece of run.split(/[ -]+/)) {
      if (!piece) continue;
      const word = CARRIER_WORDS[piece];
      if (word) {
        emit(group, hint);
        group = [];
        hint = word;
      } else group.push(piece);
    }
    emit(group, hint);
  }
  return out;
}

/**
 * The carrier's own public tracking page for a number. Opened by the viewer's click, from their
 * browser: the app itself never sends a number anywhere.
 */
export function trackingUrl(t: TrackingNumber): string | null {
  const n = encodeURIComponent(t.number);
  switch (t.carrier) {
    case "ups":
      return `https://www.ups.com/track?tracknum=${n}`;
    case "fedex":
      return `https://www.fedex.com/fedextrack/?trknbr=${n}`;
    case "dhl":
      return `https://www.dhl.com/us-en/home/tracking/tracking-express.html?submit=1&tracking-id=${n}`;
    case "usps":
      return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`;
    default:
      return null;
  }
}

// ── Total ETO first, the Scheduler as backup (2026-12-02, by request) ─────────────────────
//
// Some POs have tracking only in the Scheduler (Vendor POs, vendor_pos.tracking), which buyers
// fill in separately from Total ETO. The two rarely overlap and, where they do, they can
// disagree, so they are not merged: Total ETO's numbers when its text has any, else the
// Scheduler's. The Scheduler keeps one row per PO per job, so its texts for a PO are read
// together and a number typed on several job rows shows once.

export type TrackingSource = "totaleto" | "scheduler";
export type PoTrackingNumbers = { numbers: TrackingNumber[]; source: TrackingSource };

/** A PO's tracking numbers: Total ETO's text first, else the Scheduler's rows; null when neither has any. */
export function pickTracking(etoText: string | null | undefined, schedulerTexts: readonly string[] = []): PoTrackingNumbers | null {
  const eto = parseTrackingNumbers(etoText);
  if (eto.length) return { numbers: eto, source: "totaleto" };
  // A line break between rows keeps one row's text from running into the next.
  const scheduler = parseTrackingNumbers(schedulerTexts.join("\n"));
  return scheduler.length ? { numbers: scheduler, source: "scheduler" } : null;
}
