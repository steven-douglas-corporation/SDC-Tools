"use server";

import { assertActionPermission } from "@/lib/require-permission";
import { getPoBomContext, getRequiredDates, type PoBomContext, type RequiredDates } from "@/lib/open-po-bom";
import { getReceivedDates, type ReceivedDates } from "@/lib/open-po-receipts";
import { getTrackedPos, type TrackedPos } from "@/lib/po-tracking";
import { getOpenPoAssemblies, type OpenPoAssemblies } from "@/lib/open-po-assembly-snapshot";

/**
 * Open POs' timeline: when the BOM needs each outstanding PO line's part. Asked once, when
 * the Timeline is opened, for the lines the page already has (`pod:<id>` ids only).
 */
export async function loadOpenPoRequiredDates(lineIds: string[]): Promise<RequiredDates> {
  await assertActionPermission("open-pos:view");
  const ids = (Array.isArray(lineIds) ? lineIds : [])
    .map((id) => /^pod:(\d{1,10})$/.exec(String(id))?.[1])
    .filter((id): id is string => !!id)
    .slice(0, 20_000);
  return getRequiredDates(ids.map(Number));
}

/**
 * Open POs' timeline: when each PO line last had something received, for the green tick marking a
 * partly received PO's latest receipt. Asked once the page is up, for lines with a receipt.
 */
export async function loadOpenPoReceivedDates(lineIds: string[]): Promise<ReceivedDates> {
  await assertActionPermission("open-pos:view");
  const ids = (Array.isArray(lineIds) ? lineIds : [])
    .map((id) => /^pod:(\d{1,10})$/.exec(String(id))?.[1])
    .filter((id): id is string => !!id)
    .slice(0, 20_000);
  return getReceivedDates(ids.map(Number));
}

/**
 * Open POs' Tracking column and tracking filters: the page's POs' tracking numbers, from Total
 * ETO, else the Scheduler's Vendor POs (po-tracking.ts). Asked once the page is up, for the POs
 * it already has.
 */
export async function loadOpenPoTracking(poNumbers: string[]): Promise<TrackedPos> {
  await assertActionPermission("open-pos:view");
  const pos = (Array.isArray(poNumbers) ? poNumbers : []).map((p) => String(p).slice(0, 32)).slice(0, 20_000);
  return getTrackedPos(pos);
}

/**
 * Open POs' Split by assembly: each job's assemblies with a part on its open PO lines, and
 * their readiness figures, from the Build Readiness snapshot. Asked once the page is up, with
 * each job's ItemIDs from the lines it already has.
 */
export async function loadOpenPoAssemblies(itemsByJob: Record<string, number[]>): Promise<OpenPoAssemblies> {
  await assertActionPermission("open-pos:view");
  const clean: Record<string, number[]> = {};
  for (const [job, ids] of Object.entries(itemsByJob ?? {}).slice(0, 500)) {
    const j = String(job).trim().slice(0, 32);
    if (!j || !Array.isArray(ids)) continue;
    clean[j] = ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 20_000);
  }
  return getOpenPoAssemblies(clean);
}

/** Open POs' PO panel: where this PO's parts sit in the BOM. Asked on click, one PO at a time. */
export async function loadPoBomContext(poNumber: string, jobIds: string[]): Promise<PoBomContext> {
  await assertActionPermission("open-pos:view");
  const po = String(poNumber ?? "").trim().slice(0, 32);
  const jobs = (Array.isArray(jobIds) ? jobIds : []).map((j) => String(j).trim()).filter(Boolean).slice(0, 50);
  return getPoBomContext(po, jobs);
}
