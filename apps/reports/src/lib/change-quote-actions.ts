"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { syncJobPricingToScheduler } from "@/lib/scheduler-pricing-sync";
import { auth } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { hasPermission, type AppRole } from "@/lib/permissions";
import { recordChanges, classifyChange, type CellChange } from "@/lib/change-log";
import { SECTIONS, restrictedSectionPermission } from "@/lib/sections";
import { sectionName } from "@/lib/off-grid-hours";
import { assertProjectsEditable } from "@/lib/projects-edit-mode";
import {
  cleanDraft,
  planApply,
  planReverse,
  planColumnAmount,
  planColumnEdit,
  planEdit,
  planRecordExisting,
  unrecordedCents,
  type ColumnPlan,
  allInCents,
  type CqInput,
  type CqStatus,
  type PlanResult,
} from "@/lib/change-quotes";

// ── Change quotes on the Projects tab ───────────────────────────────────────
//
// See lib/change-quotes.ts for the model. In short: the grid's totals
// (EstimatedHours.quotedHours, Job.costQuoted) stay the totals; a change quote
// records what it contributed, and applying one adds it to the totals in ONE
// transaction. Every write here goes through assertProjectsEditable (Edit Mode +
// projects:edit) FIRST, exactly like saveQuotedHours — the panel being read-only
// in the browser is a convenience, this is the control.

export type ChangeQuoteView = {
  id: number;
  label: string;
  note: string | null;
  quoteDate: string | null;
  /** Cents. null when never entered, or when the viewer lacks projects:pricing. */
  amountCents: number | null;
  partsCents: number;
  status: CqStatus;
  addedToTotals: boolean;
  appliedAt: string | null;
  appliedByEmail: string | null;
  hours: Record<string, number>;
};

export type ChangeQuotePanelData = {
  job: { pk: number; jobId: string; jobName: string; status: string };
  /** Whether this viewer may see/enter dollar amounts (projects:pricing). */
  canSeePricing: boolean;
  /** The sections this viewer may see — restricted pools are left out entirely. */
  sections: { code: string; name: string; phase: string }[];
  /** The grid's current totals, by section. */
  totals: Record<string, number>;
  /** The grid's Parts Cost Quoted, in cents; null if never entered. */
  partsTotalCents: number | null;
  /** The grid's hand-typed Change Quote column, cents — only for viewers with projects:pricing. */
  gridChangeQuoteCents: number | null;
  /** The grid's Sales Price, cents — only for viewers with projects:pricing. */
  salesCents: number | null;
  quotes: ChangeQuoteView[];
};

export type ChangeQuoteResult =
  | { ok: true; data: ChangeQuotePanelData; message?: string }
  | { ok: false; error: string };

export type JobOption = { pk: number; jobId: string; jobName: string; status: string; draftCount: number; appliedCount: number };

/** One saved, not-yet-applied change quote — for "what did I leave unfinished?" before any job is picked. */
export type DraftSummary = {
  id: number;
  jobPk: number;
  jobId: string;
  jobName: string;
  label: string;
  /** Hours across the sections this viewer may see. */
  hours: number;
  partsCents: number;
  /** null without projects:pricing. */
  amountCents: number | null;
  createdAt: string;
  createdByEmail: string | null;
};

// ── helpers ─────────────────────────────────────────────────────────────────

async function sessionRole(): Promise<AppRole | undefined> {
  const session = await auth();
  if (!session?.user) throw new Error("You need to be signed in to use change quotes.");
  return session.user.role as AppRole;
}

function allowedSections(role: AppRole | undefined) {
  return SECTIONS.filter((s) => {
    const permission = restrictedSectionPermission(s.code);
    return permission === null || hasPermission(role, permission);
  });
}

const toCents = (d: Prisma.Decimal | number | null | undefined): number | null => (d === null || d === undefined ? null : Math.round(Number(d) * 100));
const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
// Hours are stored to 2dp; round after arithmetic so 40.33 + 70 can't land as 110.33000000000001.
const round2 = (n: number) => Math.round(n * 100) / 100;

async function buildPanel(jobPk: number, role: AppRole | undefined): Promise<ChangeQuotePanelData> {
  const canSeePricing = hasPermission(role, "projects:pricing");
  const sections = allowedSections(role);
  const allowed = new Set(sections.map((s) => s.code));
  const job = await prisma.job.findUnique({
    where: { id: jobPk },
    select: {
      id: true,
      jobId: true,
      jobName: true,
      status: true,
      costQuoted: true,
      changeQuote: true,
      salesPrice: true,
      estimatedHours: { select: { section: true, quotedHours: true } },
      changeQuotes: { include: { hours: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    },
  });
  if (!job) throw new Error("That job no longer exists.");
  const totals: Record<string, number> = {};
  for (const e of job.estimatedHours) if (allowed.has(e.section)) totals[e.section] = Number(e.quotedHours);
  return {
    job: { pk: job.id, jobId: job.jobId, jobName: job.jobName, status: job.status },
    canSeePricing,
    sections: sections.map((s) => ({ code: s.code, name: s.name, phase: s.phase })),
    totals,
    partsTotalCents: toCents(job.costQuoted),
    gridChangeQuoteCents: canSeePricing ? toCents(job.changeQuote) : null,
    salesCents: canSeePricing ? toCents(job.salesPrice) : null,
    quotes: job.changeQuotes.map((q) => ({
      id: q.id,
      label: q.label,
      note: q.note,
      quoteDate: iso(q.quoteDate),
      amountCents: canSeePricing ? toCents(q.amount) : null,
      partsCents: toCents(q.partsCost) ?? 0,
      status: q.status === "Applied" ? "Applied" : "Draft",
      addedToTotals: q.addedToTotals,
      appliedAt: q.appliedAt ? q.appliedAt.toISOString() : null,
      appliedByEmail: q.appliedByEmail,
      hours: Object.fromEntries(q.hours.filter((h) => allowed.has(h.section)).map((h) => [h.section, h.hours])),
    })),
  };
}

// Returns the panel data on success so the client never has to guess the new state.
// Errors are RETURNED (these messages are written for a manager to read) — the same
// reason saveQuotedHours returns them: a throw would replace the page with an error
// boundary and lose whatever else was on screen.
async function run(jobPk: number, role: AppRole | undefined, work: () => Promise<string | undefined>): Promise<ChangeQuoteResult> {
  try {
    const message = await work();
    return { ok: true, data: await buildPanel(jobPk, role), message };
  } catch (err) {
    if (!(err instanceof ExpectedError)) console.error("[change-quote-actions] failed:", err);
    return { ok: false, error: err instanceof Error ? err.message : "That didn't save." };
  }
}

// Thrown for conditions a manager can fix; anything else is logged as unexpected.
class ExpectedError extends Error {}
const fail = (msg: string): never => {
  throw new ExpectedError(msg);
};

function toCqInput(q: { status: string; addedToTotals: boolean; partsCost: Prisma.Decimal; hours: { section: string; hours: number }[] }): CqInput {
  return {
    hours: Object.fromEntries(q.hours.map((h) => [h.section, h.hours])),
    partsCents: toCents(q.partsCost) ?? 0,
    status: q.status === "Applied" ? "Applied" : "Draft",
    addedToTotals: q.addedToTotals,
  };
}

// ── reads ───────────────────────────────────────────────────────────────────

/** Jobs for the panel's picker. Same visibility as the grid itself (projects:view). */
export async function listChangeQuoteJobs(): Promise<JobOption[]> {
  const role = await sessionRole();
  if (!hasPermission(role, "projects:view")) return [];
  const jobs = await prisma.job.findMany({
    select: { id: true, jobId: true, jobName: true, status: true, changeQuotes: { select: { status: true } } },
  });
  return jobs
    .map((j) => ({
      pk: j.id,
      jobId: j.jobId,
      jobName: j.jobName,
      status: j.status,
      draftCount: j.changeQuotes.filter((q) => q.status !== "Applied").length,
      appliedCount: j.changeQuotes.filter((q) => q.status === "Applied").length,
    }))
    .sort((a, b) => a.jobId.localeCompare(b.jobId, undefined, { numeric: true }));
}

/** Every saved draft across all jobs, newest first. */
export async function listDraftChangeQuotes(): Promise<DraftSummary[]> {
  const role = await sessionRole();
  if (!hasPermission(role, "projects:view")) return [];
  const canSeePricing = hasPermission(role, "projects:pricing");
  const allowed = new Set(allowedSections(role).map((s) => s.code));
  const rows = await prisma.jobChangeQuote.findMany({
    where: { status: { not: "Applied" } },
    include: { hours: true, job: { select: { jobId: true, jobName: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  return rows.map((q) => ({
    id: q.id,
    jobPk: q.jobId,
    jobId: q.job.jobId,
    jobName: q.job.jobName,
    label: q.label,
    hours: q.hours.filter((h) => allowed.has(h.section)).reduce((a, h) => a + h.hours, 0),
    partsCents: toCents(q.partsCost) ?? 0,
    amountCents: canSeePricing ? toCents(q.amount) : null,
    createdAt: q.createdAt.toISOString(),
    createdByEmail: q.createdByEmail,
  }));
}

export async function loadChangeQuotes(jobPk: number): Promise<ChangeQuoteResult> {
  try {
    const role = await sessionRole();
    if (!hasPermission(role, "projects:view")) return { ok: false, error: "You don't have permission to view Projects." };
    return { ok: true, data: await buildPanel(jobPk, role) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Couldn't load change quotes." };
  }
}

// ── create / edit a Draft ───────────────────────────────────────────────────

export type SaveChangeQuoteInput = {
  jobPk: number;
  /** Omit to create. Editing an Applied one moves the grid totals by the difference. */
  id?: number;
  label: string;
  note: string;
  amount: string;
  partsCost: string;
  quoteDate: string;
  hours: Record<string, string>;
};

export async function saveChangeQuote(input: SaveChangeQuoteInput): Promise<ChangeQuoteResult> {
  let role: AppRole | undefined;
  try {
    await assertProjectsEditable();
    role = await sessionRole();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Not allowed." };
  }
  return run(input.jobPk, role, async () => {
    const canSeePricing = hasPermission(role, "projects:pricing");
    const allowed = new Set(allowedSections(role).map((s) => s.code));
    const cleaned = cleanDraft(input, allowed);
    if (!cleaned.ok) return fail(cleaned.error);
    const v = cleaned.value;
    const email = (await auth())?.user?.email ?? null;
    const hourRows = Object.entries(v.hours).map(([section, hours]) => ({ section, hours }));

    try {
      if (input.id === undefined) {
        const created = await prisma.jobChangeQuote.create({
          data: {
            jobId: input.jobPk,
            label: v.label,
            note: v.note,
            quoteDate: v.quoteDate ? new Date(`${v.quoteDate}T00:00:00Z`) : null,
            // Without projects:pricing the amount field isn't shown, so nothing arrives; ignore it regardless.
            amount: canSeePricing && v.amountCents !== null ? v.amountCents / 100 : null,
            partsCost: v.partsCents / 100,
            createdByEmail: email,
            hours: { create: hourRows },
          },
        });
        await logAudit({ action: "changeQuote.create", entityType: "JobChangeQuote", entityId: created.id, summary: `Created change quote ${v.label} on job ${input.jobPk}` });
        return `${v.label} saved as a draft.`;
      }

      const existing = await prisma.jobChangeQuote.findFirst({ where: { id: input.id, jobId: input.jobPk } });
      if (!existing) return fail("That change quote no longer exists.");
      if (existing.status !== "Draft") {
        // An APPLIED line is corrected in place: the totals move by the difference, in the
        // same transaction that rewrites the line. No reverse-and-re-apply.
        const edit = await prisma.$transaction(async (tx) => {
          const gone = "This change quote was reversed by someone else while you were editing. Reload to see it.";
          const cq = await tx.jobChangeQuote.findFirst({ where: { id: input.id, jobId: input.jobPk }, include: { hours: true } });
          if (!cq || cq.status !== "Applied") return fail(gone);
          // Hours in a section this viewer can't see were never on their screen: keep them as they are.
          const hidden = cq!.hours.filter((h) => !allowed.has(h.section));
          const nextHours: Record<string, number> = { ...Object.fromEntries(hidden.map((h) => [h.section, h.hours])), ...v.hours };
          // Same for the amount when the viewer can't see pricing.
          const nextAmount = canSeePricing ? v.amountCents : toCents(cq!.amount);
          if (nextAmount !== null && v.partsCents > nextAmount) return fail("Parts cost can't be more than the change quote amount.");
          const { jobNumber, totals, columnCents, salesCents } = await readTotals(tx, input.jobPk, allowed);
          const plan = planEdit(totals, toCqInput(cq!), { hours: nextHours, partsCents: v.partsCents });
          if (!plan.ok) return fail(plan.error);
          // A line recorded as already in the grid explains money the column holds; it can't be
          // edited up past what the column has left unexplained.
          if (!cq!.addedToTotals && (nextAmount ?? 0) > (toCents(cq!.amount) ?? 0)) {
            const room = await unexplained(tx, input.jobPk, columnCents, input.id);
            if ((nextAmount ?? 0) > room) return fail(`The Change Quote column only has $${(Math.max(room, 0) / 100).toLocaleString("en-US")} not explained by other change quote lines. This line can't be more than that.`);
          }
          const claimed = await tx.jobChangeQuote.updateMany({
            where: { id: input.id, status: "Applied" },
            data: {
              label: v.label,
              note: v.note,
              quoteDate: v.quoteDate ? new Date(`${v.quoteDate}T00:00:00Z`) : null,
              amount: nextAmount !== null ? nextAmount / 100 : null,
              partsCost: v.partsCents / 100,
            },
          });
          if (claimed.count !== 1) return fail(gone);
          await tx.jobChangeQuoteHours.deleteMany({ where: { changeQuoteId: input.id } });
          const rows = Object.entries(nextHours).map(([section, hours]) => ({ section, hours, changeQuoteId: input.id! }));
          if (rows.length > 0) await tx.jobChangeQuoteHours.createMany({ data: rows });
          const cells = await writePlan(tx, input.jobPk, jobNumber, totals, plan);
          const column = planColumnEdit(columnCents, toCents(cq!.amount), nextAmount, cq!.addedToTotals);
          const allCells = [...cells, ...(await writeColumn(tx, role, input.jobPk, jobNumber, columnCents, salesCents, column))];
          // What changed ON THE LINE, in words, for the Audit Log. The cell changes above only cover
          // grid totals that moved; a new label, date, note or amount would otherwise leave no trace.
          const money = (c: number | null) => (c === null ? "none" : `$${(c / 100).toLocaleString("en-US")}`);
          const was: string[] = [];
          const say = (what: string, a: string, b: string) => {
            if (a !== b) was.push(`${what} ${a} → ${b}`);
          };
          say("label", cq!.label, v.label);
          say("amount", money(toCents(cq!.amount)), money(nextAmount));
          say("parts cost", money(toCents(cq!.partsCost)), money(v.partsCents));
          say("date", iso(cq!.quoteDate) ?? "none", v.quoteDate ?? "none");
          say("note", cq!.note ?? "none", v.note ?? "none");
          const prevHours: Record<string, number> = Object.fromEntries(cq!.hours.map((h) => [h.section, h.hours]));
          for (const s of [...new Set([...Object.keys(prevHours), ...Object.keys(nextHours)])].sort()) {
            say(`${sectionName(s) ?? s} hours`, String(prevHours[s] ?? 0), String(nextHours[s] ?? 0));
          }
          return { cells: allCells, jobNumber, was };
        });
        const changes = edit.cells;
        await logAudit({
          action: "changeQuote.editApplied",
          entityType: "JobChangeQuote",
          entityId: input.id,
          summary: `Edited applied change quote ${v.label} on Job ${edit.jobNumber}: ${edit.was.length > 0 ? edit.was.join("; ") : "no change"}`,
          metadata: { cells: changes.length, changes: edit.was },
        });
        await recordChanges(changes, { action: "changeQuote.editApplied" });
        revalidatePath("/quoted");
        // Correcting an applied line moves Change Quote and Total too — mirror to the Scheduler.
        if (changes.length > 0) void syncJobPricingToScheduler([input.jobPk]);
        return changes.length > 0 ? `${v.label} saved — the grid totals were adjusted to match.` : `${v.label} saved.`;
      }
      await prisma.$transaction(async (tx) => {
        // Claim by status inside the transaction so an apply that lands between the
        // read above and this write can't be edited underneath.
        const claimed = await tx.jobChangeQuote.updateMany({
          where: { id: input.id, status: "Draft" },
          data: {
            label: v.label,
            note: v.note,
            quoteDate: v.quoteDate ? new Date(`${v.quoteDate}T00:00:00Z`) : null,
            // Keep the stored amount when the viewer can't see it, rather than blanking it.
            ...(canSeePricing ? { amount: v.amountCents !== null ? v.amountCents / 100 : null } : {}),
            partsCost: v.partsCents / 100,
          },
        });
        if (claimed.count !== 1) return fail("This change quote was applied by someone else while you were editing. Reload to see it.");
        await tx.jobChangeQuoteHours.deleteMany({ where: { changeQuoteId: input.id } });
        if (hourRows.length > 0) await tx.jobChangeQuoteHours.createMany({ data: hourRows.map((h) => ({ ...h, changeQuoteId: input.id! })) });
      });
      await logAudit({ action: "changeQuote.update", entityType: "JobChangeQuote", entityId: input.id, summary: `Updated change quote ${v.label} on job ${input.jobPk}` });
      return `${v.label} saved.`;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return fail(`This job already has a change quote labelled "${v.label}".`);
      throw err;
    }
  });
}

// ── apply / reverse ─────────────────────────────────────────────────────────

type Tx = Prisma.TransactionClient;

async function readTotals(tx: Tx, jobPk: number, allowed: ReadonlySet<string>) {
  const job = await tx.job.findUnique({ where: { id: jobPk }, select: { jobId: true, costQuoted: true, changeQuote: true, salesPrice: true, estimatedHours: { select: { section: true, quotedHours: true } } } });
  if (!job) return fail("That job no longer exists.");
  const hours: Record<string, number> = {};
  for (const e of job!.estimatedHours) hours[e.section] = Number(e.quotedHours);
  return { jobNumber: job!.jobId, totals: { hours, partsCents: toCents(job!.costQuoted) }, columnCents: toCents(job!.changeQuote), salesCents: toCents(job!.salesPrice), allowed };
}

// Writes a plan's totals and returns the cell changes to announce. Sections are
// upserted with quotedHoursManuallyEdited so the Power BI sync can't overwrite them —
// the same protection a hand-typed grid cell gets.
async function writePlan(tx: Tx, jobPk: number, jobNumber: string, before: { hours: Record<string, number>; partsCents: number | null }, plan: Extract<PlanResult, { ok: true }>): Promise<CellChange[]> {
  const changes: CellChange[] = [];
  for (const section of plan.changedSections) {
    const prev = before.hours[section] ?? 0;
    const next = round2(plan.hours[section] ?? 0);
    await tx.estimatedHours.upsert({
      where: { jobId_section: { jobId: jobPk, section } },
      update: { quotedHours: next, quotedHoursManuallyEdited: true },
      create: { jobId: jobPk, section, quotedHours: next, actualHistoricalHours: 0, estimateToCompleteHours: 0, quotedHoursManuallyEdited: true },
    });
    const previous = String(Math.round(prev));
    const now = String(Math.round(next));
    changes.push({
      tab: "Projects",
      rowRef: `Job ${jobNumber}`,
      columnName: `${sectionName(section) ?? section} Quoted Hours`,
      previousValue: previous,
      newValue: now,
      changeType: classifyChange(previous, now, { emptyIsBlank: true }),
      entityType: "EstimatedHours",
      entityId: `${jobPk}::${section}`,
      cellKey: `quoted__${jobPk}__${section}`,
    });
  }
  if (plan.partsChanged && plan.partsCents !== null) {
    await tx.job.update({ where: { id: jobPk }, data: { costQuoted: plan.partsCents / 100, costQuotedManuallyEdited: true } });
    const previous = before.partsCents === null ? null : String(before.partsCents / 100);
    const now = String(plan.partsCents / 100);
    changes.push({
      tab: "Projects",
      rowRef: `Job ${jobNumber}`,
      columnName: "Parts Cost Quoted",
      previousValue: previous,
      newValue: now,
      changeType: classifyChange(previous, now),
      entityType: "Job",
      entityId: jobPk,
      cellKey: `jobField__${jobPk}__costQuoted`,
    });
  }
  return changes;
}

// The Change Quote $ column (see planColumnAmount). Pricing data, so a viewer without
// projects:pricing can't move it — refused rather than silently skipped, because skipping
// would leave Profitability short by this change quote's amount with no sign why.
async function writeColumn(tx: Tx, role: AppRole | undefined, jobPk: number, jobNumber: string, columnBefore: number | null, salesCents: number | null, plan: ColumnPlan): Promise<CellChange[]> {
  if (!plan.ok) return fail(plan.error);
  if (!plan.changed) return [];
  if (!hasPermission(role, "projects:pricing")) return fail("This change quote has a dollar amount, and updating the Change Quote column needs the Projects pricing permission.");
  // Total (Sales Price + Change Quote) moves in the same write, so the two can never disagree.
  const totalBefore = allInCents(salesCents, columnBefore);
  const totalAfter = allInCents(salesCents, plan.nextCents);
  await tx.job.update({
    where: { id: jobPk },
    data: {
      changeQuote: plan.nextCents === null ? null : plan.nextCents / 100,
      totalPrice: totalAfter === null ? null : totalAfter / 100,
    },
  });
  const previous = columnBefore === null ? null : String(columnBefore / 100);
  const now = plan.nextCents === null ? null : String(plan.nextCents / 100);
  return [{
    tab: "Projects",
    rowRef: `Job ${jobNumber}`,
    columnName: "Change Quote",
    previousValue: previous,
    newValue: now,
    changeType: classifyChange(previous, now),
    entityType: "Job",
    entityId: jobPk,
    cellKey: `jobField__${jobPk}__changeQuote`,
  }, {
    tab: "Projects",
    rowRef: `Job ${jobNumber}`,
    columnName: "Total",
    previousValue: totalBefore === null ? null : String(totalBefore / 100),
    newValue: totalAfter === null ? null : String(totalAfter / 100),
    changeType: classifyChange(totalBefore === null ? null : String(totalBefore / 100), totalAfter === null ? null : String(totalAfter / 100)),
    entityType: "Job",
    entityId: jobPk,
    cellKey: `jobField__${jobPk}__totalPrice`,
    // Derived from the Change Quote line above: other browsers refetch it, nobody needs telling.
    system: true,
  }];
}

export async function applyChangeQuote(input: { jobPk: number; id: number }): Promise<ChangeQuoteResult> {
  let role: AppRole | undefined;
  try {
    await assertProjectsEditable();
    role = await sessionRole();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Not allowed." };
  }
  const email = (await auth())?.user?.email ?? null;
  let changes: CellChange[] = [];
  let label = "";

  const result = await run(input.jobPk, role, async () => {
    const allowed = new Set(allowedSections(role).map((s) => s.code));
    changes = await prisma.$transaction(async (tx) => {
      const cq = await tx.jobChangeQuote.findFirst({ where: { id: input.id, jobId: input.jobPk }, include: { hours: true } });
      if (!cq) return fail("That change quote no longer exists.");
      label = cq!.label;
      for (const h of cq!.hours) if (!allowed.has(h.section)) return fail(`This change quote includes ${sectionName(h.section) ?? h.section}, which you don't have access to.`);
      const { jobNumber, totals, columnCents, salesCents } = await readTotals(tx, input.jobPk, allowed);
      const plan = planApply(totals, toCqInput(cq!));
      if (!plan.ok) return fail(plan.error);
      // Claim the Draft → Applied transition first: of two concurrent applies exactly one
      // gets count === 1, so the totals can never be added twice.
      const claimed = await tx.jobChangeQuote.updateMany({
        where: { id: input.id, status: "Draft" },
        data: { status: "Applied", addedToTotals: plan.addedToTotals, appliedAt: new Date(), appliedByEmail: email },
      });
      if (claimed.count !== 1) return fail("This change quote was already applied by someone else.");
      const cells = await writePlan(tx, input.jobPk, jobNumber, totals, plan);
      return [...cells, ...(await writeColumn(tx, role, input.jobPk, jobNumber, columnCents, salesCents, planColumnAmount(columnCents, toCents(cq!.amount), "apply", plan.addedToTotals)))];
    });
    return `${label} applied — added to the totals.`;
  });

  if (result.ok) {
    await logAudit({ action: "changeQuote.apply", entityType: "JobChangeQuote", entityId: input.id, summary: `Applied change quote ${label} on job ${input.jobPk} `, metadata: { cells: changes.length } });
    await recordChanges(changes, { action: "changeQuote.apply" });
    revalidatePath("/quoted");
    // Applying moves Change Quote and Total (writeColumn above) — mirror to the Scheduler.
    void syncJobPricingToScheduler([input.jobPk]);
  }
  return result;
}

export async function reverseChangeQuote(input: { jobPk: number; id: number }): Promise<ChangeQuoteResult> {
  let role: AppRole | undefined;
  try {
    await assertProjectsEditable();
    role = await sessionRole();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Not allowed." };
  }
  let changes: CellChange[] = [];
  let label = "";

  const result = await run(input.jobPk, role, async () => {
    const allowed = new Set(allowedSections(role).map((s) => s.code));
    changes = await prisma.$transaction(async (tx) => {
      const cq = await tx.jobChangeQuote.findFirst({ where: { id: input.id, jobId: input.jobPk }, include: { hours: true } });
      if (!cq) return fail("That change quote no longer exists.");
      label = cq!.label;
      for (const h of cq!.hours) if (!allowed.has(h.section)) return fail(`This change quote includes ${sectionName(h.section) ?? h.section}, which you don't have access to.`);
      const { jobNumber, totals, columnCents, salesCents } = await readTotals(tx, input.jobPk, allowed);
      const plan = planReverse(totals, toCqInput(cq!));
      if (!plan.ok) return fail(plan.error);
      const claimed = await tx.jobChangeQuote.updateMany({
        where: { id: input.id, status: "Applied" },
        data: { status: "Draft", addedToTotals: false, appliedAt: null, appliedByEmail: null },
      });
      if (claimed.count !== 1) return fail("This change quote was already reversed by someone else.");
      const cells = await writePlan(tx, input.jobPk, jobNumber, totals, plan);
      return [...cells, ...(await writeColumn(tx, role, input.jobPk, jobNumber, columnCents, salesCents, planColumnAmount(columnCents, toCents(cq!.amount), "reverse", cq!.addedToTotals)))];
    });
    return `${label} reversed back to a draft.`;
  });

  if (result.ok) {
    await logAudit({ action: "changeQuote.reverse", entityType: "JobChangeQuote", entityId: input.id, summary: `Reversed change quote ${label} on job ${input.jobPk}` });
    await recordChanges(changes, { action: "changeQuote.reverse" });
    revalidatePath("/quoted");
    // Reversing moves Change Quote and Total back (writeColumn above) — mirror to the Scheduler.
    void syncJobPricingToScheduler([input.jobPk]);
  }
  return result;
}

// ── amounts already in the Change Quote column ──────────────────────────────
//
// See "Change Quote column amounts with no line behind them" in lib/change-quotes.ts.

/** Column amount no applied line explains, cents — optionally leaving one line out of the sum. */
async function unexplained(tx: Tx, jobPk: number, columnCents: number | null, exceptId?: number): Promise<number> {
  const applied = await tx.jobChangeQuote.findMany({ where: { jobId: jobPk, status: "Applied", ...(exceptId === undefined ? {} : { id: { not: exceptId } }) }, select: { amount: true } });
  return unrecordedCents(columnCents, applied.map((q) => toCents(q.amount)));
}

/** One job whose Change Quote column and its applied change quote lines don't add up. */
export type UnexplainedAmount = { jobPk: number; jobId: string; jobName: string; columnCents: number; linesCents: number; unexplainedCents: number };

/** Every such job, biggest gap first. Pricing data: empty without projects:pricing. */
export async function listUnexplainedChangeQuoteAmounts(): Promise<UnexplainedAmount[]> {
  const role = await sessionRole();
  if (!hasPermission(role, "projects:view") || !hasPermission(role, "projects:pricing")) return [];
  const jobs = await prisma.job.findMany({
    select: { id: true, jobId: true, jobName: true, changeQuote: true, changeQuotes: { where: { status: "Applied" }, select: { amount: true } } },
  });
  return jobs
    .map((j) => {
      const columnCents = toCents(j.changeQuote) ?? 0;
      const gap = unrecordedCents(columnCents, j.changeQuotes.map((q) => toCents(q.amount)));
      return { jobPk: j.id, jobId: j.jobId, jobName: j.jobName, columnCents, linesCents: columnCents - gap, unexplainedCents: gap };
    })
    .filter((r) => r.unexplainedCents !== 0)
    .sort((a, b) => Math.abs(b.unexplainedCents) - Math.abs(a.unexplainedCents) || a.jobId.localeCompare(b.jobId, undefined, { numeric: true }));
}

/** Draft → Applied WITHOUT touching the grid: the line explains figures the grid already holds. */
export async function recordExistingChangeQuote(input: { jobPk: number; id: number }): Promise<ChangeQuoteResult> {
  let role: AppRole | undefined;
  try {
    await assertProjectsEditable();
    role = await sessionRole();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Not allowed." };
  }
  const email = (await auth())?.user?.email ?? null;
  let summary = "";
  let label = "";

  const result = await run(input.jobPk, role, async () => {
    if (!hasPermission(role, "projects:pricing")) return fail("Recording an amount that is already in the Change Quote column needs the Projects pricing permission.");
    const allowed = new Set(allowedSections(role).map((s) => s.code));
    await prisma.$transaction(async (tx) => {
      const cq = await tx.jobChangeQuote.findFirst({ where: { id: input.id, jobId: input.jobPk }, include: { hours: true } });
      if (!cq) return fail("That change quote no longer exists.");
      label = cq!.label;
      for (const h of cq!.hours) if (!allowed.has(h.section)) return fail(`This change quote includes ${sectionName(h.section) ?? h.section}, which you don't have access to.`);
      const { jobNumber, totals, columnCents } = await readTotals(tx, input.jobPk, allowed);
      const room = await unexplained(tx, input.jobPk, columnCents);
      const plan = planRecordExisting(totals, room, toCqInput(cq!), toCents(cq!.amount));
      if (!plan.ok) return fail(plan.error);
      const claimed = await tx.jobChangeQuote.updateMany({
        where: { id: input.id, status: "Draft" },
        data: { status: "Applied", addedToTotals: false, appliedAt: new Date(), appliedByEmail: email },
      });
      if (claimed.count !== 1) return fail("This change quote was already applied by someone else.");
      const amount = toCents(cq!.amount) ?? 0;
      summary = `Recorded change quote ${label} on Job ${jobNumber} as already in the grid: $${(amount / 100).toLocaleString("en-US")} of the Change Quote column's $${((columnCents ?? 0) / 100).toLocaleString("en-US")} (grid not changed; $${((room - amount) / 100).toLocaleString("en-US")} still unexplained)`;
    });
    return `${label} recorded — it was already in the grid, so nothing was added.`;
  });

  if (result.ok) await logAudit({ action: "changeQuote.recordExisting", entityType: "JobChangeQuote", entityId: input.id, summary });
  return result;
}

/**
 * Give an APPLIED line that has no amount the money the Change Quote column already holds
 * for it. The column is not changed: the amount was typed there by hand before the line
 * existed (Job 1169: $155,300 in the column, CQ5 applied with the Amount blank). Typing the
 * amount on the line instead would ADD it to the column a second time.
 */
export async function adoptColumnAmount(input: { jobPk: number; id: number }): Promise<ChangeQuoteResult> {
  let role: AppRole | undefined;
  try {
    await assertProjectsEditable();
    role = await sessionRole();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Not allowed." };
  }
  let label = "";
  let summary = "";
  const result = await run(input.jobPk, role, async () => {
    if (!hasPermission(role, "projects:pricing")) return fail("Setting a change quote amount needs the Projects pricing permission.");
    const allowed = new Set(allowedSections(role).map((s) => s.code));
    let amount = 0;
    await prisma.$transaction(async (tx) => {
      const cq = await tx.jobChangeQuote.findFirst({ where: { id: input.id, jobId: input.jobPk } });
      if (!cq) return fail("That change quote no longer exists.");
      label = cq!.label;
      if (cq!.status !== "Applied") return fail("Apply this change quote first.");
      if (cq!.amount !== null) return fail("This change quote already has an amount. Edit it in the Amount box.");
      const { jobNumber, columnCents } = await readTotals(tx, input.jobPk, allowed);
      amount = await unexplained(tx, input.jobPk, columnCents);
      if (amount <= 0) return fail("The Change Quote column has no amount left that isn't already explained by a change quote.");
      const claimed = await tx.jobChangeQuote.updateMany({ where: { id: input.id, status: "Applied", amount: null }, data: { amount: amount / 100 } });
      if (claimed.count !== 1) return fail("This change quote was changed by someone else. Reload to see it.");
      summary = `Set change quote ${label} on Job ${jobNumber} to $${(amount / 100).toLocaleString("en-US")}, the amount already in the Change Quote column (column not changed)`;
    });
    return `${label} now carries the $${(amount / 100).toLocaleString("en-US")} that was already in the Change Quote column. The grid was not changed.`;
  });
  if (result.ok) await logAudit({ action: "changeQuote.adoptColumnAmount", entityType: "JobChangeQuote", entityId: input.id, summary });
  return result;
}

/**
 * Take a "recorded as already in the grid" line away again. Deleted outright rather than
 * returned to a Draft: a Draft could then be applied with "Apply to totals", which would add
 * figures the grid already holds. The grid is not touched.
 */
export async function removeRecordedChangeQuote(input: { jobPk: number; id: number }): Promise<ChangeQuoteResult> {
  let role: AppRole | undefined;
  try {
    await assertProjectsEditable();
    role = await sessionRole();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Not allowed." };
  }
  let label = "";
  let summary = "";
  const result = await run(input.jobPk, role, async () => {
    if (!hasPermission(role, "projects:pricing")) return fail("Removing this line needs the Projects pricing permission.");
    const cq = await prisma.jobChangeQuote.findFirst({ where: { id: input.id, jobId: input.jobPk }, include: { hours: true, job: { select: { jobId: true } } } });
    if (!cq) return fail("That change quote no longer exists.");
    label = cq!.label;
    const removed = await prisma.jobChangeQuote.deleteMany({ where: { id: input.id, status: "Applied", addedToTotals: false } });
    if (removed.count !== 1) return fail("Only a line recorded as already in the grid can be removed this way. Reverse this change quote instead.");
    const hours = cq!.hours.reduce((a, h) => a + h.hours, 0);
    summary = `Removed change quote ${label} from Job ${cq!.job.jobId} (was recorded as already in the grid: $${((toCents(cq!.amount) ?? 0) / 100).toLocaleString("en-US")}, ${hours} hours, parts $${((toCents(cq!.partsCost) ?? 0) / 100).toLocaleString("en-US")}; grid not changed)`;
    return `${label} removed. The grid was not changed.`;
  });
  if (result.ok) await logAudit({ action: "changeQuote.removeRecorded", entityType: "JobChangeQuote", entityId: input.id, summary });
  return result;
}

// ── delete a Draft ──────────────────────────────────────────────────────────

export async function deleteChangeQuote(input: { jobPk: number; id: number }): Promise<ChangeQuoteResult> {
  let role: AppRole | undefined;
  try {
    await assertProjectsEditable();
    role = await sessionRole();
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Not allowed." };
  }
  let label = "";
  const result = await run(input.jobPk, role, async () => {
    const cq = await prisma.jobChangeQuote.findFirst({ where: { id: input.id, jobId: input.jobPk } });
    if (!cq) return fail("That change quote no longer exists.");
    label = cq!.label;
    // Draft only: deleting an Applied one would leave its hours in the totals with no record of where they came from.
    const removed = await prisma.jobChangeQuote.deleteMany({ where: { id: input.id, status: "Draft" } });
    if (removed.count !== 1) return fail("Only a draft can be deleted. Reverse this change quote first.");
    return `${label} deleted.`;
  });
  if (result.ok) await logAudit({ action: "changeQuote.delete", entityType: "JobChangeQuote", entityId: input.id, summary: `Deleted draft change quote ${label} on job ${input.jobPk}` });
  return result;
}
