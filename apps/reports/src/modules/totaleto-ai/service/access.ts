import type { ToolAccess } from "./tools";

// Who gets what. Pure, so the whole rule can be read and tested in one place.
//
// This app's ELT role is all-access (docs/MODULES.md), and it is the one role that sees
// sales price, margin and customer invoicing here. That matches the Scheduler's rule
// (SDC_Scheduler/lib/moneyAccess.js) on purpose: one answer to "who sees dollars",
// read from the same User.role.

/** Which SQL login a request runs under. */
export type LoginLevel = "full" | "restricted";

export type AccessDecision = ToolAccess & { login: LoginLevel };

export function decideAccess(role: string, restrictedLoginConfigured: boolean): AccessDecision {
  if (role === "ELT") return { seesRestricted: true, mayRunAdHoc: true, login: "full" };
  // Everyone else runs under the restricted login whenever it exists, fixed tools
  // included: the fixed tools already leave the restricted columns out, and the login
  // makes SQL Server refuse them even if a tool is later written carelessly.
  //
  // Until that login exists there is nothing but this app between a free-form query and
  // the restricted figures, so the free-form tool stays closed to them.
  return { seesRestricted: false, mayRunAdHoc: restrictedLoginConfigured, login: restrictedLoginConfigured ? "restricted" : "full" };
}
