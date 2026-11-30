import "server-only";
import { withTotalEto, describeTotalEtoFailure } from "@/lib/totaleto-connection";
import { devFakeEtoEnabled } from "@/lib/dev-fake-eto";
import { parseTrackingNumbers, type TrackingNumber } from "@/lib/tracking-numbers";

// ── A PO's tracking numbers, from Total ETO (2026-11-30) ──────────────────────────────────
//
// Total ETO keeps no tracking field of its own; the buyers who record tracking type it into the
// PO header's unlabeled Custom2 (tblPurchaseOrderHeader.PurchaseOrderHeaderCustom2: 247 of the
// 4,255 POs dated 2026, as of 2026-11-24, per tools/data-warehouse/INBOUND-TRACKING-PLAN.md).
// Read live, one PO at a time, when a PO panel opens (Job Details > Procurement, Open POs,
// Build Readiness), the way that panel already reads the PO's BOM. The Scheduler's own tracking
// column (vendor_pos.tracking) is not read here (2026-11-30, by request: Total ETO only).
//
// The text is parsed into numbers here (tracking-numbers.ts), so only numbers leave the server.

export type PoTracking = { ok: true; numbers: TrackingNumber[] } | { ok: false; error: string };

export async function getPoTracking(poNumber: string): Promise<PoTracking> {
  // The fake feed's PO numbers aren't integers ("T90012"): seeded by their digits.
  if (devFakeEtoEnabled()) return { ok: true, numbers: parseTrackingNumbers(fakeTrackingText(Number(poNumber.replace(/\D/g, "")) || 0)) };
  // Total ETO's PO number is tblPurchaseOrderHeader.PurchaseOrderID, an integer.
  const po = /^\d{1,10}$/.test(poNumber.trim()) ? Number(poNumber.trim()) : NaN;
  if (!Number.isSafeInteger(po) || po <= 0) return { ok: true, numbers: [] };
  try {
    const result = await withTotalEto(
      (pool) =>
        pool
          .request()
          .input("po", po)
          .query(
            `SELECT POH.PurchaseOrderHeaderCustom2 AS Tracking
               FROM tblPurchaseOrderHeader POH WITH (NOLOCK)
              WHERE POH.PurchaseOrderID = @po`,
          ),
      { requestTimeout: 15_000, feed: "po_panel.tracking" },
    );
    const text = (result.recordset[0] as { Tracking: string | null } | undefined)?.Tracking ?? null;
    return { ok: true, numbers: parseTrackingNumbers(text) };
  } catch (error) {
    console.error(`[po-tracking] PO ${po} failed: ${describeTotalEtoFailure(error)}`);
    return { ok: false, error: "Could not read tracking from Total ETO." };
  }
}

// Dev (SDC_DEV_FAKE_ETO): made-up numbers in the shapes buyers type, so the panel shows each
// case. Most POs have none, as in Total ETO. Not real shipments.
const FAKE_TEXT = [
  "1Z999AA10123456784, 1Z999AA10123456784",
  "DHL 1234567890 DHL 2345678901",
  "1Z 999 AA1 01 2345 6784",
  "123456789012",
  "BI-FACIAL CHAMBERS",
];
function fakeTrackingText(po: number): string | null {
  return po % 3 === 0 ? FAKE_TEXT[Math.floor(po / 3) % FAKE_TEXT.length] : null;
}
