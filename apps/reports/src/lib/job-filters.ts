// A job must have a real Type to ever be imported or shown — Custom, Duplicate,
// Hybrid, Service, or T&M. Jobs with no Type (e.g. TotalETO has no Type field at
// all) are noise and must never appear in any list, count, dashboard, or export.
//
// "T&M" (time & materials) added 2026-08-03, by request. This list is the ONE
// place types are declared — the Projects Type dropdown, the Type filter, the
// new-project validator and the type-gate on every job query all read it — so
// adding it here is the whole change. Note the gate widens with it: any job
// already stored as T&M (which was previously unreachable noise) becomes visible
// app-wide from this commit on. That is the intent.
export const VALID_JOB_TYPES = ["Custom", "Duplicate", "Hybrid", "Service", "T&M"] as const;

export const validJobTypeFilter = { type: { in: [...VALID_JOB_TYPES] } };

// ── The one definition of "an active job" (2026-08-28) ──────────────────────
//
// Status Active AND a valid project type. Exported as a single constant because
// two places now have to agree exactly: the Dashboard's charts
// (dashboard-overview.ts) and the inline drill-through those charts open
// (dashboard-job-drill.ts). A bar that says 12 must open a table of 12, and the
// way to guarantee that is for both to spell "active" with the same object
// rather than with two identical-looking literals that can drift apart.
export const ACTIVE_JOB_WHERE = { status: "Active", ...validJobTypeFilter } as const;

/**
 * The label for jobs with no customer on file. Shared, because the Dashboard's
 * customer chart groups into this bucket and the drill-through has to resolve
 * the same label back to "customer IS NULL OR ''" — two spellings of it and the
 * bucket would open an empty table.
 */
export const NO_CUSTOMER = "No customer set";

// The job lifecycle, in order. Declared here rather than derived from whatever
// distinct values happen to be in the database, which is how it used to work:
// the Status dropdown listed only statuses already in use, so a new one could
// never be picked in the first place.
//
// "HeadStart" — we intend to start, but there is no PO yet. Deliberately its own
// state rather than an Active job with a flag: it changes what the job means to
// every reader (no PO, so no billing, and a missing Start Date is expected
// rather than a data error).
export const JOB_STATUSES = ["Active", "HeadStart", "Complete"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

// What the Projects grid shows when nobody has chosen a Status filter. HeadStart
// is included on purpose: a manager who sets a job to HeadStart and watches the
// row vanish from the default view would reasonably conclude the app lost it.
export const DEFAULT_VISIBLE_STATUSES: JobStatus[] = ["Active", "HeadStart"];

// A HeadStart job has no PO, so no hours can be booked against it and it has no
// ETC to plan — it stays out of the Monthly ETC month below (status: "Active"
// only). That also leaves the ENG/SHOP totals the team signed off untouched.
// If HeadStart work does start getting booked, this is the line to revisit.

// The one job universe the Monthly ETC month operates on — the grid, seeding,
// pruning, and submission must all use this same filter, or entries get seeded
// for jobs the grid never renders and the month can never be submitted.
// `billable: true` added 2026-08-03, by request: an Active NON-billable job must
// never appear on the Monthly ETC grid. Internal work (SDC Showroom, Non-Billable,
// Team Initiatives, Spare Parts, StateLogic…) is not planned job-by-job, so it was
// only ever noise on a sheet about billable estimates — and it fed the Engineering
// and Shop totals the team signs off.
//
// The stored flag is enough on its own: isSdcCustomer forces billable=false on
// save, and no SDC-customer job is currently stored as billable (checked
// 2026-08-03), so there is no second rule to keep in step here.
//
// This is the ONE universe the month operates on, so excluding them here excludes
// them from seeding, pruning and submission too — which is the point. Two
// consequences worth knowing: pruneStaleEntries will delete their existing
// unsubmitted rows on the next Refresh (215.5 July hours across 1083/4000/6000/
// 7000), and those hours then surface on the "Hours off the grid" KPI card, which
// is exactly what that card is for. The punch rows in JobHoursDetail are untouched,
// so the Projects grid and Job Hour Details still count them.
// ── Eligibility vs lifecycle (2026-08-10) ───────────────────────────────────
//
// The two halves of the rule above, separated, because a SUBMITTED month must
// re-apply one of them and must NOT re-apply the other.
//
// ELIGIBILITY (here) — non-billable and HeadStart. These say the job was never a
// Monthly ETC project in the first place: internal work (SDC Showroom, 4000
// Non-Billable, 7000 Team Initiatives, the Spare Parts buckets) is not planned
// job-by-job, and a HeadStart job has no PO to bill against. Nothing about the
// passage of time makes such a job retroactively belong on a month's grid, so
// this half applies to EVERY month, submitted ones included.
//
// LIFECYCLE (etcActiveJobFilter below) — `status: "Active"` and `completeDate`.
// These move on their own as work finishes. A job that was legitimately on July's
// grid and COMPLETED in August is still part of July's history, so re-applying
// this half to a closed month would erase real submitted work — the exact
// regression getEtcMonthJobWhere's entries-based branch exists to prevent.
//
// Splitting them is what lets a locked month keep its completed jobs while still
// excluding the ones that never qualified. See getEtcMonthJobWhere.
export const etcEligibleJobFilter = { billable: true, status: { not: "HeadStart" }, ...validJobTypeFilter };

// The one job universe the LIVE Monthly ETC month operates on — the grid, seeding,
// pruning and submission all use this. Eligibility PLUS lifecycle: `status: "Active"`
// deliberately overrides the `not: "HeadStart"` above with the stricter test.
export const etcActiveJobFilter = { ...etcEligibleJobFilter, status: "Active", completeDate: null };

// ── A job is not on a month's grid before its Start Date's month (2026-12-04) ──
//
// etcActiveJobFilter says nothing about WHEN, so a job entered ahead of time (Start
// Date in December, status Active) was seeded into November and rendered there —
// its hours and parts dollars sat in November's totals and a Left to Purchase nobody
// should have been asked about blocked the November submit. Standard Fees was already
// right: newProjectsEnteringMonth keys on Start Date, so the two disagreed.
//
// startedByMonthFilter(month) is that rule for ONE month: "has started by the end of
// `month`". A job stays in when ANY of these holds:
//   - it has NO Start Date (startsInMonth's rule: no date means no known first month,
//     so it carries forward like any other);
//   - its Start Date is before the 1st of the next month (it started this month or
//     earlier, exactly as before);
//   - it already has CONFIRMED ETC entries in an EARLIER month (isConfirmedEntry:
//     submittedAt stamped, or not needsReview; an unsubmitted stray row is not history —
//     review on #363, 2026-12-04) (review, 2026-12-04). Real history
//     outranks a Start Date that was typed or moved later — jobs 1159 and 1160 had rows
//     before their July Start Date. Dropping such a job would prune its open-month rows
//     and, in its Start Date month, reopen it at its QUOTE instead of its carried
//     balance (priorEtcForMonth's startsThisMonth rule). It is kept on the grid instead.
// A job entered ahead of time has no earlier entries, so it is still held back.
//
// `keepConfirmedInMonth` adds a fourth: the job has a CONFIRMED row in `month` itself
// (isConfirmedEntry: submittedAt stamped, or not needsReview). Used only for a month
// that is open but no longer the newest (getEtcMonthJobWhere), where submitted work must
// never be hidden — a reopened month flips needsReview back on every row, but its
// submittedAt stays, which is how this tells real history from an unsubmitted stray.
//
// UTC on purpose, like monthOfDate in lib/etc.ts: Start Dates are stored as UTC
// midnight, so "before the 1st of next month, UTC" is the month boundary. Written out
// here rather than imported from lib/etc.ts, which imports this module.
export type StartedByClause =
  | { startDate: null }
  | { startDate: { lt: Date } }
  | { etcEntries: { some: { month: { lt: string }; OR: ({ submittedAt: { not: null } } | { needsReview: false })[] } } }
  | { etcEntries: { some: { month: string; OR: ({ submittedAt: { not: null } } | { needsReview: false })[] } } };

export function startedByMonthFilter(month: string, opts: { keepConfirmedInMonth?: boolean } = {}) {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) throw new Error(`${JSON.stringify(month)} is not a valid month.`);
  // Month index Number(m[2]) is the month AFTER the 1-indexed one; December rolls to January.
  const endExclusive = new Date(Date.UTC(Number(m[1]), Number(m[2]), 1));
  const or: StartedByClause[] = [
    { startDate: null },
    { startDate: { lt: endExclusive } },
    { etcEntries: { some: { month: { lt: month }, OR: [{ submittedAt: { not: null } }, { needsReview: false }] } } },
  ];
  if (opts.keepConfirmedInMonth) {
    or.push({ etcEntries: { some: { month, OR: [{ submittedAt: { not: null } }, { needsReview: false }] } } });
  }
  // AND-wrapped so a caller that spreads this and adds an OR of its own cannot
  // silently replace the start-date rule.
  return { AND: [{ OR: or }] };
}

// The live-month filter for ONE month: the lifecycle rules plus startedByMonthFilter.
// Only the live (open, newest) month uses this; a locked month is entries-based and
// left alone (whatever was submitted stays submitted).
export function etcActiveJobFilterForMonth(month: string) {
  return { ...etcActiveJobFilter, ...startedByMonthFilter(month) };
}

// SDC's own internal projects are never billable to an outside customer — this
// overrides whatever the Billable dropdown is set to, both when saving and for
// any job already in the database. "SDC" and "Steven Douglas Corp." are the
// same company (SDC = Steven Douglas Corporation), so both spellings count —
// they get the same non-billable rule and the same light-blue row highlight.
export function isSdcCustomer(customer: string | null | undefined): boolean {
  const normalized = (customer ?? "").trim().toUpperCase();
  return normalized === "SDC" || normalized.startsWith("STEVEN DOUGLAS");
}

// A Job Id with leading zeros ("00114") from an older export, unpadded to
// match how the app itself stores the Id ("114") — joining raw makes every
// older job look like it has no hours/rows. Was two byte-identical copies
// (job-hours-source.ts's normalizePbiJobId, paylocity-workbook.ts's
// normalizeJobNumber, the latter's own comment admitting as much); this is
// the one definition both now import. Deliberately NOT merged with
// job-cost-inventory-sync.ts's own, differently-named normalizeJobId()
// — that one takes `unknown`, round-trips through Number(), and returns null
// for anything non-numeric, which is a real behavioral difference, not just
// a naming one, so it stays separate rather than being papered over.
export function normalizeJobNumber(raw: string): string {
  return raw.trim().replace(/^0+(?=\d)/, "");
}

// Job Ids are stored as strings but are (almost always) numbers — a plain
// string sort puts "10000" before "979". Sort numerically like the sheet did,
// falling back to string comparison for any non-numeric Id.
export function compareJobIds(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return a.localeCompare(b);
}
