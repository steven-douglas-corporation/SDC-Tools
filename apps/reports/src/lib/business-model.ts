// ── The business behind the warehouse (2026-12-04) ───────────────────────────
//
// Two views the Warehouse Model page draws above the dimensional model:
//
//   BUSINESS FLOW      how a job moves through SDC, stage by stage, and for each stage the
//                      systems it runs in, the dates that mark it, and the warehouse tables
//                      that hold its data.
//   CONCEPTUAL MODEL   the business domains, the things in each (customer, job, PO ...)
//                      and how they relate. No columns: that is the dimensional model's job.
//
// WHERE THIS COMES FROM. Four sources, checked against each other on 2026-12-04:
//
//   Total ETO        its four releases (Sales, Engineering, Manufacturing, Shipping), the
//                    section each spec carries (10 Mechanical Design and Build, 40 Machine
//                    Testing ...), and which dates are really filled in.
//   Hours            the section people book time to in Paylocity (fact.job_hours).
//   The app code     the Scheduler's sections (10 / 40 / 50), milestone library and payment
//                    split; the Reports app's section and function tables.
//   SDC Pipelines    the Job lifecycle map (SDC Brain, draft v3, 2026-11-18): the stage
//                    names, the teams and the questions it could not answer.
//
// Each stage carries `evidence`: what the first three say about it, with counts. Where the
// sources disagree the difference is written down, not smoothed over (section 05 is one:
// "05 KICKOFF" on the Scheduler, "Project Fees and Management" in Total ETO, and booked
// across the whole job in hours). The share-drive inventory's vocabulary model was NOT used: its data
// lives outside the repo and was not on the machine this was written on.
//
// Still a DRAFT: nobody in the business has signed it off yet, and the page says so.
//
// WHAT IS NOT WRITTEN HERE. Whether a warehouse table is built. Every table below is named
// only; the page looks its status up in the warehouse's catalog, so a stage's coverage
// turns to Built by itself when the table is built. A name the catalog does not have shows
// as "not in the design", which is how the gaps (service, stations) stay visible.
//
// Unlike the dimensional model, this IS typed into the app. If it proves useful it belongs
// in the warehouse's catalog beside the model (tools/data-warehouse/catalog/model.toml),
// which is where the ROADMAP already sends columns and measures.

import type { ModelStatus, WarehouseModel } from "@/lib/warehouse-model-shape";

/** How many of a thing take part in a relationship. Drawn as crow's-foot ends (components/Cardinality.tsx). */
export type Cardinality = "one" | "many";

/**
 * The short forms this page uses, spelled out. The page shows the long form on hover
 * and lists them under the business flow, so nobody has to know them already. There is
 * no data dictionary in the app to link to yet; when the catalog gains one (ROADMAP:
 * columns and measures), these and the entity definitions below are its first entries.
 */
export const GLOSSARY: Record<string, string> = {
  RFQ: "Request for quote",
  PO: "Purchase order",
  BOM: "Bill of materials",
  ME: "Mechanical engineering",
  CE: "Controls engineering: electrical design and machine software",
  FAT: "Factory acceptance test",
  SAT: "Site acceptance test",
  AP: "Accounts payable",
};

/** Whether a system's data reaches the warehouse today. */
export type SystemFeed = "copied" | "not_yet" | "outside";

export const FEED_LABEL: Record<SystemFeed, string> = {
  copied: "In the warehouse",
  not_yet: "Not copied yet",
  outside: "Stays outside",
};

/** The systems a stage runs in. `feed` is as of 2026-12-04: see tools/data-warehouse/README.md. */
export const SYSTEMS = {
  total_eto: { name: "Total ETO", feed: "copied" },
  paylocity: { name: "Paylocity", feed: "copied" },
  scheduler: { name: "SDC Scheduler", feed: "not_yet" },
  sage: { name: "Sage", feed: "not_yet" },
  reports: { name: "SDC Reports", feed: "not_yet" },
  fabric: { name: "Microsoft Fabric", feed: "not_yet" },
  excel: { name: "Excel workbooks", feed: "not_yet" },
  service_form: { name: "Service request form", feed: "not_yet" },
  build_readiness: { name: "Build Readiness Report", feed: "outside" },
  solidworks: { name: "SolidWorks", feed: "outside" },
  eplan: { name: "EPLAN", feed: "outside" },
  studio5000: { name: "Studio 5000", feed: "outside" },
  teams: { name: "Teams (project binder)", feed: "outside" },
  outlook: { name: "Outlook", feed: "outside" },
} as const satisfies Record<string, { name: string; feed: SystemFeed }>;

export type SystemId = keyof typeof SYSTEMS;

/** A date that marks a stage, and the system that holds it. */
export type StageDate = {
  name: string;
  system: SystemId;
  /** The date is in fact.job_milestone today. */
  inWarehouse: boolean;
  note?: string;
};

export type FlowStage = {
  /**
   * The section hours are booked to in this stage, where there is one. A section is the
   * first half of the Section-Function code (10-211) and the spec number in Total ETO.
   * "Section" is the word in use: Paylocity's report column is MachineSec, the Power BI
   * hours model says Section 2,251 times and phase once, and this app's hours tables are
   * keyed by section and function. In the Scheduler "phases" are something else: its
   * colour groups (ME, CE, Engineering, Build, Wire, Testing).
   */
  section: string | null;
  name: string;
  starts: string;
  ends: string;
  summary: string;
  /** The teams that do the work, from the Pipelines map. */
  teams: string[];
  /** The payment milestone that falls due in this stage (the Scheduler's default split). */
  payment?: string;
  /** What the Pipelines map could not answer about this stage. */
  openQuestion?: string;
  systems: SystemId[];
  dates: StageDate[];
  /** Warehouse tables that hold this stage's data, with their schema: "fact.invoice". */
  tables: string[];
  /** What the systems' own data and code say about this stage. Counts are as of EVIDENCE_AS_OF. */
  evidence: string[];
  /**
   * Where the stage sits on the flow picture: the columns it spans (1 to FLOW_COLUMNS,
   * left to right is time) and its row. Stages that share columns on different rows run
   * at the same time.
   */
  lane: { from: number; to: number; row: number };
  /** Runs beside the other stages instead of taking a turn, so it gets no step number. */
  alongside?: boolean;
  /**
   * Which booked hours count as this stage's effort: the sections, and for section 10
   * (which three stages share) the side of the house. Absent where no hours are booked
   * to a job for the stage (quoting, purchasing, invoicing).
   */
  hours?: { sections: number[]; side?: "engineering" | "shop"; noLength?: boolean };
};

// ── Effort: where the hours go ───────────────────────────────────────────────
//
// A feel for effort, drawn as shares and read live from fact.job_hours, so no hour count
// is typed into this file. Two questions per stage: how much of all job time it takes,
// and who does it. The split uses the function code (the second half of 10-211).

export type WorkGroupId = "management" | "mechanical" | "controls" | "mechanical_build" | "electrical_build";

export const WORK_GROUPS: { id: WorkGroupId; label: string; side: "engineering" | "shop"; color: string }[] = [
  { id: "management", label: "Project management and admin", side: "engineering", color: "var(--sdc-muted)" },
  { id: "mechanical", label: "Mechanical engineering", side: "engineering", color: "var(--sdc-blue)" },
  { id: "controls", label: "Controls engineering", side: "engineering", color: "var(--sdc-navy)" },
  { id: "mechanical_build", label: "Mechanical build and manufacturing", side: "shop", color: "var(--sdc-yellow-text)" },
  { id: "electrical_build", label: "Electrical build", side: "shop", color: "var(--sdc-green-text)" },
];

/**
 * The group a function code belongs to, from Total ETO's hour types: 1xx administration,
 * 2xx mechanical engineering, 3xx controls engineering, 4xx the shop, and the 5xx codes
 * split between panel building and wiring (512, 513) and programming (515 to 518).
 */
export function workGroupOf(fn: number | null): WorkGroupId | null {
  if (fn === null) return null;
  if (fn === 412 || fn === 512 || fn === 513) return "electrical_build";
  if (fn >= 515 && fn <= 519) return "controls";
  if (fn >= 100 && fn < 200) return "management";
  if (fn >= 200 && fn < 300) return "mechanical";
  if (fn >= 300 && fn < 400) return "controls";
  if (fn >= 400 && fn < 500) return "mechanical_build";
  return null;
}

/** Hours summed by section and function, as the warehouse returns them. */
export type HoursRow = { section: number | null; fn: number | null; hours: number };

/** The hours the page read, with the days they span. */
export type JobHours = {
  rows: HoursRow[];
  from: string;
  to: string;
  /** For each stage (by name), one number per finished job: how many calendar days the stage ran. */
  lengths: Record<string, number[]>;
};

// ── Length: how long a stage runs ────────────────────────────────────────────
//
// An ESTIMATE, and the page says so. The warehouse has no start and finish date for most
// stages (those are in the Scheduler, not copied yet), so a stage's length on one job is
// read off its time bookings: the calendar days from the day 10% of the stage's hours
// were booked to the day 90% were. Dropping the first and last tenth keeps one early or
// late timesheet line from stretching the answer. lib/warehouse-model.ts says which jobs
// count. When the Scheduler's dates are in the warehouse, replace this with them.

/** Fewer finished jobs than this and no length is shown: a median of three means little. */
export const MIN_JOBS_FOR_LENGTH = 5;

export type StageLength = { jobs: number; min: number; median: number; average: number; max: number };

/** Minimum, median, average and maximum of the jobs' lengths, in whole days. Null under MIN_JOBS_FOR_LENGTH. */
export function stageLength(days: number[] | undefined): StageLength | null {
  if (!days || days.length < MIN_JOBS_FOR_LENGTH) return null;
  const d = [...days].sort((a, b) => a - b);
  const mid = d.length / 2;
  const median = d.length % 2 ? d[Math.floor(mid)] : (d[mid - 1] + d[mid]) / 2;
  return {
    jobs: d.length,
    min: d[0],
    median: Math.round(median),
    average: Math.round(d.reduce((t, x) => t + x, 0) / d.length),
    max: d[d.length - 1],
  };
}

/** Days as people say them: "16 days", "about 4 months". */
export function sayDays(days: number): string {
  if (days < 60) return `${days} days`;
  return `about ${Math.round(days / 30.4)} months`;
}

export type StageEffort = {
  /** This stage's part of all hours booked to jobs, 0 to 1. */
  share: number;
  /** Who did it: each group's part of the stage's hours, largest first, zero groups left out. */
  groups: { id: WorkGroupId; label: string; color: string; share: number }[];
};

/** A stage's effort, or null where the stage has no hours rule or no hours were booked. */
export function stageEffort(stage: FlowStage, rows: HoursRow[]): StageEffort | null {
  const rule = stage.hours;
  if (!rule) return null;
  const all = rows.reduce((t, r) => t + r.hours, 0);
  const byGroup = new Map<WorkGroupId, number>();
  let total = 0;
  for (const r of rows) {
    if (r.section === null || !rule.sections.includes(r.section)) continue;
    const g = workGroupOf(r.fn);
    if (!g) continue;
    if (rule.side && WORK_GROUPS.find((w) => w.id === g)!.side !== rule.side) continue;
    byGroup.set(g, (byGroup.get(g) ?? 0) + r.hours);
    total += r.hours;
  }
  if (total <= 0 || all <= 0) return null;
  const groups = WORK_GROUPS.filter((w) => (byGroup.get(w.id) ?? 0) > 0)
    .map((w) => ({ id: w.id, label: w.label, color: w.color, share: byGroup.get(w.id)! / total }))
    .sort((a, b) => b.share - a.share);
  return { share: total / all, groups };
}

/** A share as people say it: "31%", and "under 1%" in place of a misleading "0%". */
export function sharePercent(share: number): string {
  const pct = Math.round(share * 100);
  return pct < 1 ? "under 1%" : `${pct}%`;
}

/** Width of the flow picture's grid, in columns. */
export const FLOW_COLUMNS = 15;

/** What each row of the flow picture is, top to bottom. A stage's `lane.row` counts from 1. */
export const FLOW_LANES = ["Main line", "Purchasing", "Shop", "Billing"];

/**
 * Stages that share a section and overlap, drawn with one band around them. Columns and
 * rows are the same grid the stages' lanes use.
 */
export const FLOW_BANDS: { label: string; from: number; to: number; rowFrom: number; rowTo: number }[] = [
  { label: "Section 10: Design & Build", from: 5, to: 9, rowFrom: 1, rowTo: 3 },
];

/** The day the counts in each stage's `evidence` were read from the warehouse. */
export const EVIDENCE_AS_OF = "2026-12-04";

/**
 * The sections, as SDC named them on Total ETO specs. Hours are booked to the same numbers.
 * Not stages: 05 runs the length of a job, and 10 covers design, purchasing and build.
 */
export const SECTIONS: { number: string; name: string; note?: string }[] = [
  { number: "05", name: "Project Fees and Management", note: "Total ETO's name. The Scheduler labels it 05 Kickoff; hours are booked to it for the length of the job" },
  { number: "10", name: "Mechanical Design and Build", note: "Called Complete Design and Build in hours; covers design, purchasing and build" },
  { number: "30", name: "Controls Design", note: "A spec in Total ETO; controls hours are booked to section 10" },
  { number: "40", name: "Machine Testing" },
  { number: "50", name: "Teardown and Install" },
  { number: "70", name: "Warranty" },
  { number: "80", name: "Service" },
  { number: "90", name: "Spare Parts" },
];

export const JOB_FLOW: FlowStage[] = [
  {
    section: null,
    name: "Quote & Sale",
    starts: "RFQ received",
    ends: "Receipt of PO",
    summary: "Sales wins the job and Estimating prices it. The quoted hours become the budget every later stage is measured against.",
    teams: ["Sales", "Estimating"],
    openQuestion: "Where RFQs, quotes and sales notes are kept is not known; no sales system has been found.",
    systems: ["outlook", "total_eto", "excel", "fabric"],
    dates: [{ name: "Sales order", system: "total_eto", inWarehouse: true }],
    tables: ["dimension.customer", "fact.job_sales", "fact.estimate_to_complete"],
    evidence: [
      "Total ETO only knows a job once it is sold: 487 of its 621 projects are marked Sold and the other 134 have no status. Its Proposal, Quoted, Lost and Dead statuses are never used, so quotes and lost jobs are not in it.",
      "Sales Release, the first of Total ETO's four releases, is the sales order date. All 487 sold jobs have one.",
      "Total ETO does hold 2,712 RFQs (2024 to 2026), but they are requests SDC sends to vendors. They belong to Procurement, not to this stage.",
      "Sales and Quoting is an hours function (112), so time spent quoting can be measured.",
      "The Scheduler is the only system found that holds a job before it is sold: it keeps pre-quote schedules in a Sales group, apart from Active, Test, On Hold and Closed.",
    ],
    lane: { from: 1, to: 2, row: 1 },
  },
  {
    section: "05",
    name: "Kickoff",
    starts: "Receipt of PO",
    ends: "Schedule baselined",
    summary: "The job is opened in every system: a job number in Total ETO, a schedule and payment milestones in the Scheduler, and a team.",
    teams: ["Project management", "Accounting"],
    payment: "Receipt of PO, 30%",
    systems: ["total_eto", "scheduler", "reports", "teams", "sage"],
    dates: [{ name: "Receipt of PO", system: "scheduler", inWarehouse: false }],
    tables: ["dimension.job", "fact.job_summary", "fact.billing_milestone", "fact.assignment"],
    evidence: [
      "The Scheduler has this stage as a section, 05 Kickoff: everything before Mechanical Engineering starts, such as Receipt of PO, PO processing and information gathering.",
      "Section 05 means something wider elsewhere. Total ETO names spec 05 Project Fees and Management (79 projects), and hours are booked to it across the whole job, not only at the start. So 05 is kickoff on the schedule and project management in hours and costing.",
      "No system records a kickoff date. The nearest are the sales order in Total ETO and Receipt of PO in the Scheduler.",
      "Receipt of PO, 30% is the first of the Scheduler's four default payment milestones.",
      "The same job number is not yet in every system: of 749 jobs known to the warehouse, 621 are in Total ETO, 254 have hours in Paylocity and 126 are in both.",
    ],
    hours: { sections: [5] },
    lane: { from: 3, to: 4, row: 1 },
  },
  {
    section: "10",
    name: "Design: Engineering",
    starts: "Kickoff complete",
    ends: "Last station released",
    summary: "Mechanical, Controls and General Engineering work in parallel, station by station, and release each station as it is done.",
    teams: ["Mechanical Engineering", "Controls Engineering (electrical design and machine software)", "General Engineering"],
    openQuestion: "Station names (L2S01) may not be consistent from job to job.",
    systems: ["solidworks", "eplan", "studio5000", "teams", "excel", "total_eto", "paylocity"],
    dates: [
      { name: "Engineering pre-release", system: "total_eto", inWarehouse: true },
      { name: "Engineering release (first BOM release)", system: "total_eto", inWarehouse: true },
      { name: "Design Review, Mech Release 1 and 2", system: "scheduler", inWarehouse: false },
    ],
    tables: ["fact.job_milestone", "fact.job_hours", "dimension.assembly", "dimension.section"],
    evidence: [
      "Engineering Release is Total ETO's second release. 463 jobs have a first BOM release; only 18 have a pre-release.",
      "Total ETO splits design into two specs, 10 Mechanical Design and Build (98 projects) and 30 Controls Design (72 projects). Hours do not: nothing is booked to section 30, so controls time sits in section 10 under the controls functions (311 to 313).",
      "Section 10 holds most of the time on a job. Design, purchasing and build all book to it, so the function code, not the section, says which of the three stages the time belongs to.",
      "Controls engineering is two kinds of work done by the same engineers: electrical design (control system design and drawings) and machine software. More of their named time goes to software than to design, and the largest part goes to a general code that does not say which.",
      "The Scheduler files this under 10 Design & Build, Engineering, split into Mechanical, Controls and General Engineering. Its milestone library puts Design Review, Mech Release 1 and Mech Release 2 here.",
      "Planned engineering release dates are not kept in Total ETO: no spec has one.",
    ],
    hours: { sections: [10], side: "engineering" },
    lane: { from: 5, to: 7, row: 1 },
  },
  {
    section: "10",
    name: "Procurement",
    starts: "First release (long-lead items earlier)",
    ends: "All parts received",
    summary: "Purchasing orders long-lead items early, then commercial parts from each release. Vendor invoices are entered against the POs.",
    teams: ["Purchasing", "Accounting (AP)"],
    payment: "Major Commercials, 40%",
    openQuestion: "Which is the source of truth for vendor POs: Total ETO or the Scheduler?",
    systems: ["total_eto", "scheduler", "sage"],
    dates: [
      { name: "First purchase order", system: "total_eto", inWarehouse: true },
      { name: "First parts received", system: "total_eto", inWarehouse: true, note: "Used as Manufacturing Release" },
      { name: "Order Long Lead Items, Order Commercial Parts", system: "scheduler", inWarehouse: false },
    ],
    tables: ["dimension.vendor", "fact.part_purchase", "fact.job_milestone"],
    evidence: [
      "463 jobs have a first purchase order and 451 have a first receipt. The first receipt is what the warehouse uses as Manufacturing Release, Total ETO's third release.",
      "Purchasing asks vendors for prices in Total ETO: 2,712 vendor RFQs, 1,439 in 2025 and 1,206 so far in 2026.",
      "Purchasing runs beside design, not after it. On all 96 jobs whose BOM releases span 30 days or more, the first purchase order and the first receipt both came before the last release.",
      "The Scheduler agrees: Procurement sits between Engineering and Shop inside 10 Design & Build, and its milestone library has Order Long Lead Items and Order Commercial Parts.",
      "Major Commercials, 40% is the second default payment milestone.",
    ],
    lane: { from: 6, to: 8, row: 2 },
  },
  {
    section: "10",
    name: "Build & Wire",
    starts: "Parts and prints ready",
    ends: "Machine Power-Up",
    summary: "The shop makes parts, builds the machine mechanically, then wires it.",
    teams: ["Manufacturing", "Mechanical build", "Electrical build"],
    openQuestion: "Build start and build complete are not recorded anywhere known.",
    systems: ["total_eto", "scheduler", "build_readiness", "eplan", "paylocity"],
    dates: [
      { name: "Manufacturing begin", system: "total_eto", inWarehouse: true, note: "Rarely filled in Total ETO" },
      { name: "Machine Power-Up", system: "scheduler", inWarehouse: false },
    ],
    tables: ["fact.job_hours", "fact.job_milestone"],
    evidence: [
      "Build has no date of its own. Manufacturing begin is filled on 2 jobs in Total ETO, and planned manufacturing release on 3.",
      "Hours are the only measure of build: the shop functions (411 mechanical assembly, 412 electrical assembly, 413 welding, 414 part manufacturing) booked to section 10.",
      "The Scheduler files this under 10 Design & Build, Shop, split into Build and Wire. Build and Wire are also two of its six phases, the colour groups ME, CE, Engineering, Build, Wire and Testing.",
      "Total ETO has 292 process schedules for made and outsourced parts (weld, machine, paint, plating). They are not in the warehouse yet.",
    ],
    hours: { sections: [10], side: "shop" },
    lane: { from: 7, to: 9, row: 3 },
  },
  {
    section: "40",
    name: "Machine Testing / FAT",
    starts: "Machine Power-Up",
    ends: "FAT signed off",
    summary: "Engineering debugs the machine and the shop supports. The customer accepts it at SDC (FAT).",
    teams: ["Engineering debug", "Shop support"],
    payment: "FAT, 20%",
    openQuestion: "Where test plans and punch lists are kept is not known.",
    systems: ["studio5000", "scheduler", "paylocity"],
    dates: [
      { name: "First Part Full Auto", system: "scheduler", inWarehouse: false },
      { name: "FAT", system: "scheduler", inWarehouse: false },
    ],
    tables: ["fact.job_hours"],
    evidence: [
      "Section 40, Machine Testing, in Total ETO (77 projects), in hours and in the Scheduler (40 Machine Testing, split into Engineering and Shop). The three agree.",
      "No test or FAT date is in Total ETO. First Part Full Auto and FAT are Scheduler milestones.",
      "Acceptance at SDC (FAT), 20% is the third default payment milestone.",
    ],
    hours: { sections: [40] },
    lane: { from: 10, to: 11, row: 1 },
  },
  {
    section: "50",
    name: "Teardown, Ship & Install",
    starts: "FAT signed off",
    ends: "Site acceptance (SAT)",
    summary: "The machine is torn down, shipped, reinstalled and accepted at the customer.",
    teams: ["Teardown and ship", "Install"],
    payment: "SAT, 10%",
    openQuestion: "Whether SAT is recorded as a date, and not only as a payment milestone, is not confirmed.",
    systems: ["scheduler", "total_eto", "paylocity", "studio5000"],
    dates: [
      { name: "Packing slip shipped", system: "total_eto", inWarehouse: true, note: "Parts orders only; no project has one" },
      { name: "Ship Machine", system: "scheduler", inWarehouse: false },
      { name: "SAT", system: "scheduler", inWarehouse: false },
    ],
    tables: ["fact.job_milestone", "fact.job_hours", "fact.expense"],
    evidence: [
      "Section 50, Teardown and Install, in Total ETO (88 projects), in hours and in the Scheduler, where Ship Machine sits between Teardown (shop only) and Install (shop, then engineering).",
      "Section 60 was also Teardown and Install or Documentation on 19 projects in 2024 and 2025. It is not used in 2026.",
      "Shipping Release is Total ETO's fourth and last release. 317 jobs have a shipped packing slip.",
      "Acceptance at Customer (SAT), 10% is the last default payment milestone.",
    ],
    hours: { sections: [50] },
    lane: { from: 12, to: 13, row: 1 },
  },
  {
    section: null,
    name: "Invoice & Closeout",
    starts: "Payment milestone reached",
    ends: "Paid in full",
    summary: "Each payment milestone is invoiced as it is reached, and the job's final margin is measured against the quote.",
    teams: ["Accounting", "Project management"],
    systems: ["total_eto", "scheduler", "sage", "reports"],
    dates: [
      { name: "First and last customer invoice", system: "total_eto", inWarehouse: true },
      { name: "Final billing complete", system: "total_eto", inWarehouse: true, note: "Rarely filled in Total ETO" },
    ],
    tables: ["fact.invoice", "fact.job_summary", "fact.billing_milestone", "fact.job_ledger"],
    evidence: [
      "332 jobs have at least one customer invoice in Total ETO.",
      "Total ETO does not mark a job closed: final billing complete is filled on no spec, and its accounting and closing release dates are planned dates nobody fills in. The Scheduler's Closed group is the only closed marker found.",
      "Invoicing runs beside the work, not after it. The Scheduler's four payment milestones fall due from Receipt of PO to SAT, and on 13 of the 22 jobs with a long design period and an invoice, the first invoice came before the last BOM release.",
    ],
    lane: { from: 3, to: 13, row: 4 },
    alongside: true,
  },
  {
    section: "70-90",
    name: "Warranty, Service & Spares",
    starts: "Ship, or a service request",
    ends: "Warranty ends; request closed",
    summary: "Warranty work (70), paid service (80) and spare parts (90) after the machine ships. Paid service is quoted and needs the customer's PO before work is scheduled; warranty work is not quoted.",
    teams: ["Service", "Spare parts"],
    openQuestion: "Whether spare-parts orders are quoted, and whether they are tracked outside Total ETO, is not known.",
    systems: ["scheduler", "service_form", "total_eto", "paylocity"],
    dates: [{ name: "Service request and work order dates", system: "scheduler", inWarehouse: false }],
    tables: ["fact.job_hours", "fact.service_request", "fact.service_quote", "fact.work_order"],
    evidence: [
      "Three sections, each a spec on the job in Total ETO: 70 Warranty (123 projects), 80 Service (148) and 90 Spare Parts (126).",
      "Time is booked to all three. Warranty and service take nearly all of it, on many jobs each; spare parts take very little.",
      "Spare parts are also sold as their own single-spec jobs: 213 Total ETO projects have one spec, numbered 1 and described Spare Parts.",
      "Total ETO has a change order feature and it is empty (0 change orders). Changes to a job's budget are kept as change quotes in SDC Reports.",
    ],
    hours: { sections: [70, 80, 90], noLength: true }, // open-ended: not a stage with a length
    lane: { from: 14, to: 15, row: 1 },
  },
];

// ── Conceptual model ─────────────────────────────────────────────────────────

export type Entity = {
  name: string;
  /** What it is, in a sentence. */
  definition: string;
  /** The system of record. */
  system: SystemId;
  /** Where it lives in the warehouse, with its schema; empty when it has no home yet. */
  tables: string[];
};

export type Domain = { name: string; entities: Entity[] };

export const DOMAINS: Domain[] = [
  {
    name: "Sales",
    entities: [
      { name: "Customer", definition: "A company SDC builds for or bills.", system: "total_eto", tables: ["dimension.customer"] },
      { name: "Quote", definition: "The price and the hours by section that SDC offered for a job.", system: "total_eto", tables: ["fact.estimate_to_complete"] },
      { name: "Sales order", definition: "The customer's order that turns a quote into a job.", system: "total_eto", tables: ["fact.job_milestone", "fact.job_sales"] },
      { name: "Change quote", definition: "Extra budget a customer approves on top of the original quote: hours by section plus a parts cost. Kept in SDC Reports beside the job's total.", system: "reports", tables: [] },
    ],
  },
  {
    name: "Project",
    entities: [
      { name: "Job", definition: "One machine or parts order for one customer. The same number in Total ETO, the Scheduler and Paylocity.", system: "total_eto", tables: ["dimension.job", "fact.job_summary"] },
      { name: "Spec", definition: "A section of a job in Total ETO that costs and dates are tracked against.", system: "total_eto", tables: ["dimension.section"] },
      { name: "Schedule milestone", definition: "A dated event on a job: a release, Power-Up, FAT, ship.", system: "scheduler", tables: ["dimension.milestone", "fact.job_milestone"] },
      { name: "Station", definition: "A unit of the machine that is designed, released and programmed on its own.", system: "teams", tables: [] },
      { name: "Stage", definition: "Where a job is in its lifecycle, worked out from the milestones that have happened.", system: "total_eto", tables: ["dimension.lifecycle", "fact.job_summary"] },
    ],
  },
  {
    name: "Engineering",
    entities: [
      { name: "Assembly", definition: "A designed group of parts within a spec.", system: "total_eto", tables: ["dimension.assembly"] },
      { name: "Part", definition: "An item that is bought or made.", system: "total_eto", tables: ["dimension.part"] },
      { name: "BOM release", definition: "Engineering releasing a spec's bill of materials to be bought and built.", system: "total_eto", tables: ["fact.job_milestone"] },
    ],
  },
  {
    name: "Purchasing",
    entities: [
      { name: "Vendor", definition: "A company SDC buys from.", system: "total_eto", tables: ["dimension.vendor"] },
      { name: "Purchase order", definition: "An order to a vendor; each line buys parts for one job and spec.", system: "total_eto", tables: ["fact.part_purchase"] },
      { name: "Receiver", definition: "The record of parts arriving against a PO line.", system: "total_eto", tables: ["fact.part_purchase"] },
      { name: "Vendor invoice", definition: "What the vendor billed, against a PO line or straight to the job (an extra cost).", system: "total_eto", tables: ["fact.part_purchase"] },
    ],
  },
  {
    name: "People",
    entities: [
      { name: "Employee", definition: "A person on the roster, with their position, supervisor and team over time.", system: "paylocity", tables: ["dimension.employee"] },
      { name: "Team", definition: "The group a person works in, worked out from their position family and reporting line.", system: "reports", tables: [] },
      { name: "Hours", definition: "Time a person punched to a job, phase and function.", system: "paylocity", tables: ["fact.job_hours"] },
      { name: "Assignment", definition: "A Scheduler task given to a person on a job.", system: "scheduler", tables: ["fact.assignment"] },
      { name: "Expense", definition: "A paid travel or job expense.", system: "paylocity", tables: ["fact.expense"] },
    ],
  },
  {
    name: "Delivery",
    entities: [
      { name: "Shipment", definition: "A packing slip shipped to the customer.", system: "total_eto", tables: ["fact.job_milestone"] },
      { name: "Acceptance", definition: "The customer signing off the machine: FAT at SDC, SAT on site.", system: "scheduler", tables: [] },
    ],
  },
  {
    name: "Billing",
    entities: [
      { name: "Payment milestone", definition: "A share of the job's price that falls due at an event (PO, Major Commercials, FAT, SAT).", system: "scheduler", tables: ["fact.billing_milestone"] },
      { name: "Customer invoice", definition: "What SDC billed the customer.", system: "total_eto", tables: ["fact.invoice"] },
      { name: "Ledger entry", definition: "A cost or revenue line in accounting, including costs that never pass through Total ETO.", system: "sage", tables: ["fact.job_ledger"] },
    ],
  },
  {
    name: "Service",
    entities: [
      { name: "Service request", definition: "A customer asking for help with a machine after it ships.", system: "scheduler", tables: ["fact.service_request"] },
      { name: "Service quote", definition: "The price offered for paid service work. Warranty work is not quoted.", system: "scheduler", tables: ["fact.service_quote"] },
      { name: "Work order", definition: "One piece of service work, assigned to a person.", system: "scheduler", tables: ["fact.work_order"] },
    ],
  },
];

/**
 * How the entities relate, with how many of each: "one Job is split into many Spec".
 *
 * Checked against the warehouse on 2026-12-04 where the data is there: a sales order opens
 * exactly one job; a purchase order's lines cover many specs and jobs; a customer invoice
 * can cover several jobs (17 of 286 do); a packing slip can cover more than one spec. The
 * rest are a draft from how the systems are built, like the entities themselves.
 */
export type Relationship = { from: string; fromCard: Cardinality; verb: string; toCard: Cardinality; to: string };

export const RELATIONSHIPS: Relationship[] = [
  { from: "Customer", fromCard: "one", verb: "places", toCard: "many", to: "Sales order" },
  { from: "Quote", fromCard: "many", verb: "is offered to", toCard: "one", to: "Customer" },
  { from: "Sales order", fromCard: "one", verb: "opens", toCard: "one", to: "Job" },
  { from: "Quote", fromCard: "one", verb: "sets the budget for", toCard: "one", to: "Job" },
  { from: "Change quote", fromCard: "many", verb: "adds budget to", toCard: "one", to: "Job" },
  { from: "Job", fromCard: "one", verb: "is split into", toCard: "many", to: "Spec" },
  { from: "Job", fromCard: "one", verb: "is made up of", toCard: "many", to: "Station" },
  { from: "Job", fromCard: "one", verb: "passes", toCard: "many", to: "Schedule milestone" },
  { from: "Schedule milestone", fromCard: "many", verb: "moves the job into", toCard: "one", to: "Stage" },
  { from: "Spec", fromCard: "one", verb: "is built from", toCard: "many", to: "Assembly" },
  { from: "Assembly", fromCard: "many", verb: "is made of", toCard: "many", to: "Part" },
  { from: "BOM release", fromCard: "many", verb: "releases the parts of", toCard: "one", to: "Spec" },
  { from: "Purchase order", fromCard: "many", verb: "is placed with", toCard: "one", to: "Vendor" },
  { from: "Purchase order", fromCard: "many", verb: "buys parts for", toCard: "many", to: "Spec" },
  { from: "Receiver", fromCard: "many", verb: "records delivery against", toCard: "one", to: "Purchase order" },
  { from: "Vendor invoice", fromCard: "many", verb: "bills", toCard: "one", to: "Purchase order" },
  { from: "Vendor invoice", fromCard: "many", verb: "comes from", toCard: "one", to: "Vendor" },
  { from: "Employee", fromCard: "many", verb: "belongs to", toCard: "one", to: "Team" },
  { from: "Employee", fromCard: "one", verb: "punches", toCard: "many", to: "Hours" },
  { from: "Hours", fromCard: "many", verb: "are booked to", toCard: "one", to: "Job" },
  { from: "Assignment", fromCard: "many", verb: "gives work on a job to", toCard: "one", to: "Employee" },
  { from: "Expense", fromCard: "many", verb: "is charged to", toCard: "one", to: "Job" },
  { from: "Shipment", fromCard: "many", verb: "ships", toCard: "many", to: "Spec" },
  { from: "Acceptance", fromCard: "many", verb: "signs off", toCard: "one", to: "Job" },
  { from: "Payment milestone", fromCard: "many", verb: "falls due on", toCard: "one", to: "Schedule milestone" },
  { from: "Customer invoice", fromCard: "many", verb: "bills", toCard: "one", to: "Customer" },
  { from: "Customer invoice", fromCard: "many", verb: "is raised for", toCard: "many", to: "Job" },
  { from: "Ledger entry", fromCard: "many", verb: "posts cost or revenue to", toCard: "one", to: "Job" },
  { from: "Service request", fromCard: "many", verb: "is raised by", toCard: "one", to: "Customer" },
  { from: "Service request", fromCard: "many", verb: "is about a machine from", toCard: "one", to: "Job" },
  { from: "Service quote", fromCard: "many", verb: "prices", toCard: "one", to: "Service request" },
  { from: "Work order", fromCard: "many", verb: "carries out", toCard: "one", to: "Service request" },
  { from: "Work order", fromCard: "many", verb: "is assigned to", toCard: "one", to: "Employee" },
];

// ── Looked up in the catalog ─────────────────────────────────────────────────

/** A warehouse table's status, or "missing" when the design does not have it at all. */
export type Coverage = ModelStatus | "missing";

export const COVERAGE_LABEL: Record<Coverage, string> = {
  built: "Built",
  planned: "Planned",
  proposed: "Proposed",
  missing: "Not in the design",
};

/** Looks a table up in the model the page read from the catalog. */
export function coverageOf(model: WarehouseModel, table: string): Coverage {
  const found = model.facts.find((t) => t.name === table) ?? model.dimensions.find((t) => t.name === table);
  return found ? found.status : "missing";
}

/** Every entity name, for checking the relationships point at real entities. */
export const entityNames = (): string[] => DOMAINS.flatMap((d) => d.entities.map((e) => e.name));

/** One status for an entity: built once any of its tables is, missing when it has none in the design. */
export function entityCoverage(model: WarehouseModel, tables: string[]): Coverage {
  const all = tables.map((t) => coverageOf(model, t));
  for (const c of ["built", "planned", "proposed"] as const) if (all.includes(c)) return c;
  return "missing";
}

/** How many of a stage's tables are built: the strip's "2 of 4". */
export function builtCount(model: WarehouseModel, tables: string[]): number {
  return tables.filter((t) => coverageOf(model, t) === "built").length;
}
