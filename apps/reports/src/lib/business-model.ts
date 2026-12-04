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
// WHERE THIS COMES FROM. The nine stages, their start and end events and their systems
// are the Job lifecycle on the "SDC Pipelines" map (SDC Brain, draft v3, 2026-11-18).
// The domains, entities and relationships are a DRAFT written from that map and from what
// the warehouse holds; nobody in the business has signed them off yet, and the page says so.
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
  /** The hours phase code people punch to in this stage, where there is one. */
  code: string | null;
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
};

export const JOB_FLOW: FlowStage[] = [
  {
    code: null,
    name: "Quote & Sale",
    starts: "RFQ received",
    ends: "Receipt of PO",
    summary: "Sales wins the job and Estimating prices it. The quoted hours become the budget every later stage is measured against.",
    teams: ["Sales", "Estimating"],
    openQuestion: "Where RFQs, quotes and sales notes are kept is not known; no sales system has been found.",
    systems: ["outlook", "total_eto", "excel", "fabric"],
    dates: [{ name: "Sales order", system: "total_eto", inWarehouse: true }],
    tables: ["dimension.customer", "fact.job_sales", "fact.estimate_to_complete"],
  },
  {
    code: "05",
    name: "Kickoff",
    starts: "Receipt of PO",
    ends: "Schedule baselined",
    summary: "The job is opened in every system: a job number in Total ETO, a schedule and payment milestones in the Scheduler, and a team.",
    teams: ["Project management", "Accounting"],
    payment: "Receipt of PO, 30%",
    systems: ["total_eto", "scheduler", "reports", "teams", "sage"],
    dates: [{ name: "Receipt of PO", system: "scheduler", inWarehouse: false }],
    tables: ["dimension.job", "fact.job_summary", "fact.billing_milestone", "fact.assignment"],
  },
  {
    code: "10",
    name: "Design: Engineering",
    starts: "Kickoff complete",
    ends: "Last station released",
    summary: "Mechanical, Controls and General Engineering work in parallel, station by station, and release each station as it is done.",
    teams: ["Mechanical Engineering", "Controls", "General Engineering"],
    openQuestion: "Station names (L2S01) may not be consistent from job to job.",
    systems: ["solidworks", "eplan", "studio5000", "teams", "excel", "total_eto", "paylocity"],
    dates: [
      { name: "Engineering pre-release", system: "total_eto", inWarehouse: true },
      { name: "Engineering release (first BOM release)", system: "total_eto", inWarehouse: true },
      { name: "Design Review, Mech Release 1 and 2", system: "scheduler", inWarehouse: false },
    ],
    tables: ["fact.job_milestone", "fact.job_hours", "dimension.assembly", "dimension.section"],
  },
  {
    code: "10",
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
  },
  {
    code: "10",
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
  },
  {
    code: "40",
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
  },
  {
    code: "50",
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
  },
  {
    code: null,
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
  },
  {
    code: "70-90",
    name: "Warranty, Service & Spares",
    starts: "Ship, or a service request",
    ends: "Warranty ends; request closed",
    summary: "Warranty work (70), paid service (80) and spare parts (90) after the machine ships. Paid service is quoted and needs the customer's PO before work is scheduled; warranty work is not quoted.",
    teams: ["Service", "Spare parts"],
    openQuestion: "Whether spare-parts orders are quoted, and whether they are tracked outside Total ETO, is not known.",
    systems: ["scheduler", "service_form", "total_eto", "paylocity"],
    dates: [{ name: "Service request and work order dates", system: "scheduler", inWarehouse: false }],
    tables: ["fact.job_hours", "fact.service_request", "fact.service_quote", "fact.work_order"],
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
