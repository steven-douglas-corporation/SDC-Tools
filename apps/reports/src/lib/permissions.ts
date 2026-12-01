// ── Role-based access control ────────────────────────────────────────────────
//
// Deliberately dependency-free (no React, no Prisma, no `@/` imports) — the
// same reason etc-departments.ts and sections.ts are: `tsx --test` can load it
// directly, and it needs to run from proxy.ts (Node runtime), server
// components, server actions, and client components alike without dragging
// any of those environments' assumptions into the other.
//
// ── NO HIERARCHY (2026-09-01, by request) ───────────────────────────────────
//
// This file used to read: "Hierarchy: ALL < MANAGER < SALES < ELT. Higher tiers
// inherit every lower tier's permissions." That is gone, and so are the three
// things that implemented it: ROLE_RANK, roleAtLeast(), and
// affectedRolesForCascade().
//
// Role names describe GROUPS OF USERS. They do not describe an access level.
// Every (role, permission) pair is stored and evaluated on its own, so all of
// these are now expressible, and none of them were before:
//
//   * MANAGER has Monthly ETC, SALES does not.
//   * SALES has Dashboard, MANAGER does not.
//   * PM has Monthly ETC, SALES is blocked from it.
//
// Ticking a box for one role reaches exactly one row. Nothing cascades, nothing
// is implied, and there is no "which is the lowest tier holding this" question
// left to ask — which is why roleAtLeast() was deleted rather than kept for
// convenience. It had no callers outside its own test, and any new caller would
// be reintroducing the ranking this change exists to remove.
//
// ELT is the ONE exception, and it is a wildcard rather than a rank: it passes
// for every permission, including ones added after this file was last touched.
// That is deliberate (see hasPermission) and it is not a mechanism the other
// roles route through — ALL, MANAGER, PM and SALES are independent of it and of
// each other.

export type AppRole = "ALL" | "MANAGER" | "PM" | "SALES" | "ELT";

export const ROLES: readonly AppRole[] = ["ALL", "MANAGER", "PM", "SALES", "ELT"];

/** Human labels, for every dropdown and column header that names a role. */
export const ROLE_LABELS: Record<AppRole, string> = {
  // "Basic", not "All" (2026-11-24): this is the baseline/default role — the least-privileged
  // one, and the fallback for a session with no role — but "All" read as "all access", the
  // opposite of what it grants. The stored value stays `ALL`; only the label people see changes.
  ALL: "Basic",
  MANAGER: "Managers",
  PM: "PM",
  SALES: "Sales",
  ELT: "ELT",
};

export type Permission =
  | "job-hour-details:view"
  | "job-hour-details:schedule"
  | "build-readiness:view"
  // Open POs (2026-11-06), for procurement / supply chain. Seeded to match
  // job-hour-details:view: Job Details > Procurement already shows every role
  // holding that permission the same PO money, so nobody sees more than before.
  | "open-pos:view"
  | "projects:view"
  | "projects:edit"
  // Sales Price / Change Quote / Total on the Projects grid — a narrower view
  // gate than projects:view itself, by request: only Sales and ELT should see
  // what a job sold for. Seeded ON for SALES and (nominally — see the ELT
  // comment below) ELT, OFF for ALL/MANAGER/PM. Same shape as cash-flow:view.
  | "projects:pricing"
  | "monthly-etc:view"
  | "monthly-etc:edit"
  | "monthly-etc:submit"
  | "hours:view"
  | "dashboard:view"
  // Admin > Data Management, on its own row since 2026-10-21. Until then the page rode on
  // dashboard:view, so the only way to show it to a role was to hand that role the whole
  // Dashboard. Seeded to match dashboard:view exactly (see the migration), so nobody gained or
  // lost it on deploy; widening it is a tick on /admin/permissions, not a code change.
  | "data-management:view"
  | "cash-flow:view"
  | "standards:view"
  | "standards:edit"
  | "standards:pm"
  | "standards:mfg"
  | "standards:warranty"
  | "employees:view"
  | "employees:edit"
  | "employees:hiring:assign"
  // The Employees page's Hiring tab and every hiring figure on the page, and
  // the "+ Request a hire" button (2026-10-30). Seeded so nobody's access moves
  // on deploy: view matches employees:view, request matches employees:hiring:assign.
  | "employees:hiring:view"
  | "employees:hiring:request"
  | "audit-log:view"
  | "profitability:view"
  | "users:manage"
  | "permissions:manage"
  | "tm:view"
  // ── Internal Projects (2026-11-15) ──────────────────────────────────────────
  //
  // The first module added to this app (docs/MODULES.md). Both keys ship OFF for
  // every role: only ELT sees the tracker, through its wildcard, until a pilot
  // role is ticked on /admin/permissions. That is what "hidden until ready"
  // means here — no sidebar entry and no route for anyone else.
  //
  // VIEW opens the tracker. EDIT is what lets someone create projects and tasks
  // and move them. Inside the tracker a person also needs a role on the
  // particular project (the module's own check); these two only decide who can
  // reach it at all.
  | "tracker:view"
  | "tracker:edit"
  // ── Scheduler module (2026-12-01, experimental) ─────────────────────────────
  //
  // The SDC Scheduler rebuilt as a module (docs/scheduler/SPEC.md section 6). All
  // four ship OFF for every role, like the tracker's: only ELT holds them, through
  // its wildcard. Because ELT holds everything, the SCHEDULER_EXPERIMENTAL
  // environment flag (modules/scheduler/experimental.ts) is what keeps the module
  // out of production while it is experimental, not these keys.
  //
  // VIEW reads every screen, EDIT changes tasks, team and projects, ADMIN is the
  // old app's Setup and admin settings, MONEY shows contract value and milestone
  // dollars (the old app's moneyAccess.js).
  | "scheduler:view"
  | "scheduler:edit"
  | "scheduler:admin"
  | "scheduler:money"
  // ── Feedback (2026-09-17) ─────────────────────────────────────────────────
  //
  // SUBMIT is seeded ON for every role, and that is the point rather than an
  // oversight: a data-accuracy channel nobody can reach dies. The key exists so
  // the Flag button can be REVOKED from a role, not because it starts narrow.
  //
  // VIEW and TRIAGE are MANAGER + ELT only, by request. The queue is an
  // oversight surface, not something every signed-in user needs a nav item for,
  // and this follows what cash-flow:view already does: seeded OFF for the roles
  // that do not need it, so widening it is a deliberate click on
  // /admin/permissions rather than a code change.
  //
  // ── The cost of that, stated plainly ──────────────────────────────────────
  //
  // feedback:view is also what lets a SUBMITTER read the response to their own
  // report (the /feedback page scopes a non-triager to their own rows). With it
  // off, a PM or Sales user can file but cannot see what came of it — the loop
  // is one-way for them until somebody ticks their View box. That is a
  // deliberate trade, not an oversight: see the toast in FeedbackDrawer, which
  // is worded from this same permission so it never promises a page the caller
  // cannot open.
  | "feedback:submit"
  | "feedback:view"
  | "feedback:triage";

// The shape every role's grants take. Now COMPLETE per role rather than "what
// this tier adds on top of the one below it" — that phrasing only made sense
// while hasPermission() walked a chain, and leaving the data as a delta would
// have been the hierarchy surviving in storage after being removed from code.
type OwnPermissionsShape = Record<AppRole, readonly Permission[]>;

// What ships in code, and what the app falls back to if the database is ever
// unreachable at boot (role-permissions-store.ts's loadRolePermissionsFromDb
// normally overwrites this before the first real request).
//
// These lists are the EFFECTIVE access each role held on 2026-09-01, read off
// the live RolePermission table and flattened — so removing inheritance moved
// nobody's access, including on this fallback path. Verified before writing
// them: every column of that table was already monotonic (no role held a
// permission the role "above" it lacked), which is why the flattening was a
// no-op rather than a guess.
const DEFAULT_OWN_PERMISSIONS: OwnPermissionsShape = {
  ALL: [
    "job-hour-details:view",
    "job-hour-details:schedule",
    "build-readiness:view",
    "open-pos:view",
    "monthly-etc:view",
    // Nobody checked these before they existed: every caller who could open
    // Monthly ETC could also type in it, and submission was gated only by the
    // Standard Sheet password. Seeded ON so splitting the permission apart
    // takes nothing away from anyone who has it today — see the seed
    // migration's note about tightening them deliberately rather than by
    // accident of a refactor.
    "monthly-etc:edit",
    "monthly-etc:submit",
    // Everyone can report a wrong number. Seeing the queue is MANAGER+.
    "feedback:submit",
  ],
  MANAGER: [
    "job-hour-details:view",
    "job-hour-details:schedule",
    "build-readiness:view",
    "open-pos:view",
    "monthly-etc:view",
    "monthly-etc:edit",
    "monthly-etc:submit",
    "dashboard:view",
    "employees:view",
    "employees:hiring:view",
    "hours:view",
    "projects:view",
    "tm:view",
    "data-management:view",
    "feedback:submit",
    // The role that owns the numbers is the role that sees the queue and
    // answers for them.
    "feedback:view",
    "feedback:triage",
  ],
  // NEW ROLE (2026-09-01). Project execution, and nothing else — explicitly NOT
  // seeded from MANAGER's or SALES's list, per the request. What PM gets is the
  // set named there: Monthly ETC (view + edit), Projects, Job Hour Details,
  // Build Readiness, plus the two execution views those are read alongside.
  //
  // Deliberately withheld, every one of them a single checkbox away: ETC Submit
  // (finalising a month stays with MANAGER/SALES/ELT), Standard Fees,
  // Profitability, T&M, Projects — Edit, Cash Flow, and every Administration
  // row.
  PM: [
    "job-hour-details:view",
    "job-hour-details:schedule",
    "build-readiness:view",
    "open-pos:view",
    "monthly-etc:view",
    "monthly-etc:edit",
    "projects:view",
    "dashboard:view",
    "hours:view",
    "data-management:view",
    "feedback:submit",
  ],
  SALES: [
    "job-hour-details:view",
    "job-hour-details:schedule",
    "build-readiness:view",
    "open-pos:view",
    "monthly-etc:view",
    "monthly-etc:edit",
    "monthly-etc:submit",
    "dashboard:view",
    "employees:view",
    "employees:hiring:view",
    "hours:view",
    "projects:view",
    "projects:edit",
    "projects:pricing",
    "tm:view",
    "data-management:view",
    "feedback:submit",
  ],
  // ELT's real answer is "everything", from the wildcard in hasPermission. This
  // list is never consulted for an ELT caller; it exists so the type is total
  // and so the DB seed has something honest to point at.
  ELT: [
    "employees:edit",
    "employees:hiring:assign",
    "employees:hiring:view",
    "employees:hiring:request",
    "audit-log:view",
    "users:manage",
    "permissions:manage",
    "cash-flow:view",
    "projects:pricing",
    "data-management:view",
    "feedback:view",
    "feedback:triage",
  ],
};

// ── Why globalThis, not a plain module-level `let` ──────────────────────────
//
// Found live once already for realtime-hub.ts, and the identical problem
// applies here: Next.js bundles Server Actions separately from Route
// Handlers/Server Components. A plain `let OWN_PERMISSIONS` would silently
// become two different variables in two different bundles — a write from
// the Role Permissions page's server action (a Server Action bundle) would
// be invisible to proxy.ts or a page.tsx read (a different bundle). Pinning
// to `globalThis` makes every bundle in this one Node.js process share the
// same slot, the same fix realtime-hub.ts already uses for its own state.
const g = globalThis as unknown as { __ownPermissions?: OwnPermissionsShape };
if (!g.__ownPermissions) g.__ownPermissions = DEFAULT_OWN_PERMISSIONS;

/**
 * Swaps in a freshly-loaded permission set — called by
 * role-permissions-store.ts after a DB read (boot) or a write (an ELT
 * user's save). Every hasPermission() call anywhere in this process sees the
 * new data on its very next invocation; no restart, no cache TTL.
 */
export function setOwnPermissions(next: OwnPermissionsShape): void {
  g.__ownPermissions = next;
}

/**
 * The one function every enforcement point calls — proxy.ts, page-level
 * guards, server actions, route handlers, and the sidebar's nav filter.
 *
 * ONE ROLE, ONE LOOKUP. No rank comparison and no walk across other roles: the
 * question is only ever "does THIS role hold THIS permission". A role that is
 * not in the set at all — an unrecognized claim from a stale session cookie
 * issued before the role list changed — fails closed rather than throwing.
 *
 * ELT is a wildcard and passes for ANY permission, including ones added after
 * this file was last touched, per "any future restricted feature unless
 * explicitly excluded." It is checked before the store is consulted, which is
 * what guarantees an ELT user can never lock their own role out by
 * misconfiguring the Role Permissions matrix. It grants nothing to the other
 * roles and is not a hierarchy: no other role's answer depends on it.
 */
export function hasPermission(role: AppRole | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  if (role === "ELT") return true;
  const own = g.__ownPermissions![role];
  return own !== undefined && own.includes(permission);
}

/**
 * Roles a Role Permissions matrix save can actually change — ELT is never
 * included. ELT's access comes from the wildcard in hasPermission() above,
 * unconditionally, so there is no row for it in that table and nothing for a
 * save to reach.
 */
export const EDITABLE_ROLES: readonly Exclude<AppRole, "ELT">[] = ["ALL", "MANAGER", "PM", "SALES"];

export type EditableRole = Exclude<AppRole, "ELT">;

/** Narrows an arbitrary string (a form field, a client argument) to a known editable role. */
export function isEditableRole(value: string): value is EditableRole {
  return (EDITABLE_ROLES as readonly string[]).includes(value);
}
