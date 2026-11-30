"use server";

import { auth } from "@/lib/auth";
import { hasPermission } from "@/lib/permissions";
import { getPoTracking, type PoTracking } from "@/lib/po-tracking";

// The PO panel's tracking numbers, asked on open (po-tracking.ts). The panel is on three pages,
// so a role that may open any of them may ask.
const PANEL_PAGES = ["job-hour-details:view", "open-pos:view", "build-readiness:view"] as const;

export async function loadPoTracking(poNumber: string): Promise<PoTracking> {
  const session = await auth();
  if (!session?.user) throw new Error("You need to be signed in to do that.");
  if (!PANEL_PAGES.some((p) => hasPermission(session.user.role, p))) throw new Error("You don't have permission to do that.");
  return getPoTracking(String(poNumber ?? "").slice(0, 32));
}
