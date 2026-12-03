"use server";

import { assertActionPermission } from "@/lib/require-permission";
import { getPoBomContext, getRequiredDates, type PoBomContext, type RequiredDates } from "@/lib/open-po-bom";
import { getReceivedDates, type ReceivedDates } from "@/lib/open-po-receipts";
import { getTrackedPos, type TrackedPos } from "@/lib/po-tracking";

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

/** Open POs' PO panel: where this PO's parts sit in the BOM. Asked on click, one PO at a time. */
export async function loadPoBomContext(poNumber: string, jobIds: string[]): Promise<PoBomContext> {
  await assertActionPermission("open-pos:view");
  const po = String(poNumber ?? "").trim().slice(0, 32);
  const jobs = (Array.isArray(jobIds) ? jobIds : []).map((j) => String(j).trim()).filter(Boolean).slice(0, 50);
  return getPoBomContext(po, jobs);
}
