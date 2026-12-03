import "server-only";
import { withTotalEto, describeTotalEtoFailure } from "@/lib/totaleto-connection";
import { devFakeEtoEnabled } from "@/lib/dev-fake-eto";
import { fetchSchedulerPoTracking } from "@/lib/scheduler-db";
import { pickTracking, type PoTrackingNumbers, type TrackingNumber, type TrackingSource } from "@/lib/tracking-numbers";

// ── POs' tracking numbers: Total ETO, then the Scheduler (2026-11-30, 2026-12-02) ──────────
//
// Total ETO keeps no tracking field of its own; the buyers who record tracking type it into the
// PO header's unlabeled Custom2 (tblPurchaseOrderHeader.PurchaseOrderHeaderCustom2). Few POs
// have it filled in (about 6% of those dated 2026, as of 2026-11-24).
//
// The Scheduler's Vendor POs page (vendor_pos.tracking) is the backup (2026-12-02, by request:
// some POs have tracking only there). For each PO, Total ETO's numbers when its text has any,
// else the Scheduler's (pickTracking); the Scheduler is only asked about POs Total ETO had
// nothing for. If the Scheduler can't be read, Total ETO's numbers still show and
// `schedulerOk` is false; if Total ETO can't be read, nothing is shown (an error), so a PO is
// never listed from the backup alone while the main source is down.
//
// Read live: for one PO when a PO panel opens (Job Details > Procurement, Open POs, Build
// Readiness), and for every PO on Open POs once that page is up (its Tracking column and
// filters). The text is parsed into numbers here (tracking-numbers.ts), so only numbers leave
// the server.

export type TrackedPos =
  | { ok: true; byPo: Record<string, PoTrackingNumbers>; schedulerOk: boolean }
  | { ok: false; error: string };

export type PoTracking =
  | { ok: true; numbers: TrackingNumber[]; source: TrackingSource | null; schedulerOk: boolean }
  | { ok: false; error: string };

/** The PO panel: one PO's numbers, by the same rules as Open POs. */
export async function getPoTracking(poNumber: string): Promise<PoTracking> {
  const res = await getTrackedPos([poNumber], { feed: "po_panel.tracking", requestTimeout: 15_000 });
  if (!res.ok) return res;
  const t = res.byPo[poNumber];
  return { ok: true, numbers: t?.numbers ?? [], source: t?.source ?? null, schedulerOk: res.schedulerOk };
}

const CHUNK = 900;
const trackedSql = (ids: number[]) => `
  SELECT POH.PurchaseOrderID, POH.PurchaseOrderHeaderCustom2 AS Tracking
    FROM tblPurchaseOrderHeader POH WITH (NOLOCK)
   WHERE POH.PurchaseOrderID IN (${ids.join(",")})
     AND NULLIF(LTRIM(RTRIM(POH.PurchaseOrderHeaderCustom2)), '') IS NOT NULL`;

export async function getTrackedPos(
  poNumbers: readonly string[],
  opts: { feed: string; requestTimeout: number } = { feed: "open_pos.tracking", requestTimeout: 30_000 },
): Promise<TrackedPos> {
  // The fake feed's PO numbers aren't integers ("T90012"): seeded by their digits.
  if (devFakeEtoEnabled()) return fakeTrackedPos(poNumbers);

  // The page's PO number as Total ETO's integer PurchaseOrderID, and back.
  const byId = new Map<number, string>();
  for (const p of poNumbers) {
    const t = p.trim();
    if (!/^\d{1,10}$/.test(t)) continue;
    const n = Number(t);
    if (Number.isSafeInteger(n) && n > 0) byId.set(n, p);
  }
  const ids = [...byId.keys()];
  if (!ids.length) return { ok: true, byPo: {}, schedulerOk: true };

  // 1. Total ETO's text, for every PO.
  const etoText = new Map<string, string>();
  try {
    for (let i = 0; i < ids.length; i += CHUNK) {
      const result = await withTotalEto((pool) => pool.request().query(trackedSql(ids.slice(i, i + CHUNK))), opts);
      for (const r of result.recordset as { PurchaseOrderID: number; Tracking: string | null }[]) {
        const po = byId.get(r.PurchaseOrderID);
        if (po != null && r.Tracking) etoText.set(po, r.Tracking);
      }
    }
  } catch (error) {
    console.error(`[po-tracking] tracking for ${ids.length} POs failed: ${describeTotalEtoFailure(error)}`);
    return { ok: false, error: "Could not read tracking from Total ETO." };
  }

  // 2. The Scheduler, for the POs Total ETO has no number for.
  const byPo: Record<string, PoTrackingNumbers> = {};
  const missing: string[] = [];
  for (const po of byId.values()) {
    const t = pickTracking(etoText.get(po));
    if (t) byPo[po] = t;
    else missing.push(po);
  }
  const scheduler = missing.length ? await fetchSchedulerPoTracking(missing) : new Map<string, string[]>();
  for (const po of missing) {
    const t = pickTracking(null, scheduler?.get(po.trim()) ?? []);
    if (t) byPo[po] = t;
  }
  return { ok: true, byPo, schedulerOk: scheduler != null };
}

// Dev (SDC_DEV_FAKE_ETO): made-up numbers in the shapes buyers type, so the panel and Open POs
// show each case. Most POs have none in either. Not real shipments.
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
// The Scheduler's, on other POs (and some Total ETO already has, where Total ETO wins), as one
// text per job row: a number typed on two rows, and a row with a note only.
const FAKE_SCHEDULER_ROWS = [["FEDEX 987654321098"], ["1Z999AA19876543210", "1Z999AA19876543210"], ["DHL 5678901234", "CALL VENDOR"]];
function fakeSchedulerRows(po: number): string[] {
  return po % 4 === 0 ? FAKE_SCHEDULER_ROWS[Math.floor(po / 4) % FAKE_SCHEDULER_ROWS.length] : [];
}
function fakeTrackedPos(poNumbers: readonly string[]): TrackedPos {
  const byPo: Record<string, PoTrackingNumbers> = {};
  for (const p of poNumbers) {
    const n = Number(p.replace(/\D/g, "")) || 0;
    const t = pickTracking(fakeTrackingText(n), fakeSchedulerRows(n));
    if (t) byPo[p] = t;
  }
  return { ok: true, byPo, schedulerOk: true };
}
