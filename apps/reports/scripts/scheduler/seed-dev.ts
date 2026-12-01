// Made-up schedules for the Scheduler module's LOCAL side-by-side rig.
// Run with `npm run db:scheduler-seed-dev` from apps/reports, after the old Scheduler has booted
// once against sdc_scheduler_dev (its boot creates the tables). See docs/DEV-ENVIRONMENT.md.
//
// Covers apps/reports/docs/scheduler/SPEC.md section 11: a standard schedule built from the
// SDC_Scheduler/public/phases.js hierarchy with every predecessor type and the six anchors; a job
// with a baseline and drift; a two-machine job; an over-allocated person; a template; a Sales
// schedule; billing milestones that are ready, sent, paid, past due and past terms; a service
// request with a work order linked to a task. Job numbers 9000-9099 and invented customers only.
//
// Idempotent. It deletes and rewrites only what it owns: the projects named in PROJECTS (their
// tasks, history, comments, billing milestones and per-project settings), the roster rows named
// in ROSTER, and service requests with created_by = 'dev-seed'. Anything else in the database,
// including the old app's settings, is left alone. Task ids change on every run.
//
// Dates are laid out around the Monday of the current week, so "done", "in progress", "past due"
// and the over-allocation stay true whenever it is run. They obey the predecessors exactly as the
// old app's cascade computes them, so the first edit in either app does not move seeded dates.
//
// SAFETY: refuses any database that is not on this machine, and any scheduler database whose name
// does not end in _dev.
import "dotenv/config";
import mysql, { type Connection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const SEED_MARK = "dev-seed";

function refuse(message: string): never {
  console.error(message);
  console.error("This script only runs against the local Docker database. See docs/DEV-ENVIRONMENT.md.");
  process.exit(1);
}

function localUrl(name: string): URL | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    refuse(`Refusing to seed: ${name} is not a valid URL.`);
  }
  if (!LOCAL_HOSTS.has(url.hostname)) {
    refuse(`Refusing to seed: ${name} host is "${url.hostname}", not localhost.`);
  }
  return url;
}

const schedulerUrl = localUrl("SCHEDULER_SERVICE_DATABASE_URL");
if (!schedulerUrl) refuse("Refusing to seed: SCHEDULER_SERVICE_DATABASE_URL is not set.");
const schedulerDb = schedulerUrl.pathname.replace(/^\//, "");
if (!schedulerDb.endsWith("_dev")) {
  refuse(`Refusing to seed: the scheduler database is "${schedulerDb}", not a *_dev database.`);
}
// Optional: the Reports dev database, read only, to link roster rows to Employee ids.
const reportsUrl = localUrl("DATABASE_URL");

// ── Business days (the old app's server.js rules: Mon-Fri, no holidays, UTC days) ──────────────

function isWeekend(d: Date): boolean {
  const day = d.getUTCDay();
  return day === 0 || day === 6;
}

function addBusinessDays(date: string, n: number): string {
  if (n === 0) return date;
  const d = new Date(date + "T00:00:00Z");
  let remaining = Math.abs(n);
  const dir = n >= 0 ? 1 : -1;
  while (remaining > 0) {
    d.setUTCDate(d.getUTCDate() + dir);
    if (!isWeekend(d)) remaining--;
  }
  return d.toISOString().slice(0, 10);
}

function addCalendarDays(date: string, n: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function businessDaysBetween(from: string, to: string): number {
  // Business days after `from` up to and including `to` (0 when to <= from).
  let n = 0;
  let cur = from;
  while (cur < to) {
    cur = addBusinessDays(cur, 1);
    if (cur <= to) n++;
  }
  return n;
}

const TODAY = new Date().toISOString().slice(0, 10);
// Monday of this week: the reference every schedule is laid out from.
const MONDAY = (() => {
  const d = new Date(TODAY + "T00:00:00Z");
  const back = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
})();
const bd = (n: number) => addBusinessDays(MONDAY, n);

// ── Roster ──────────────────────────────────────────────────────────────────────────────────────
// The people from prisma/seed-dev.ts, looked up by their fixed Paylocity ids (D002...) so each row
// carries the real dev Employee.id. Placeholders have no employee, as in production.

type Person = { paylocityId: string | null; name: string; discipline: string; lead?: boolean; title: string };

const ROSTER: Person[] = [
  { paylocityId: "D002", name: "Blake DEV-PM", discipline: "pm", lead: true, title: "Project Manager" },
  { paylocityId: "D003", name: "Casey DEV-PM", discipline: "pm", title: "Project Manager" },
  { paylocityId: "D004", name: "Devon DEV-Mech", discipline: "mech", title: "Mechanical Engineer" },
  { paylocityId: "D005", name: "Emery DEV-Mech", discipline: "mech", lead: true, title: "Sr Mechanical Engineer" },
  { paylocityId: "D006", name: "Finley DEV-Controls", discipline: "controls", lead: true, title: "Controls Engineer" },
  { paylocityId: "D007", name: "Gray DEV-Controls", discipline: "controls", title: "Controls Engineer" },
  { paylocityId: "D008", name: "Harper DEV-ShopLead", discipline: "build", lead: true, title: "Build Lead" },
  { paylocityId: "D009", name: "Indy DEV-Builder", discipline: "build", title: "Machine Builder" },
  { paylocityId: "D010", name: "Jules DEV-Builder", discipline: "build", title: "Machine Builder" },
  { paylocityId: "D011", name: "Kai DEV-Electrician", discipline: "wire", lead: true, title: "Electrician" },
  { paylocityId: "D012", name: "Lane DEV-Electrician", discipline: "wire", title: "Electrician" },
  { paylocityId: null, name: "ME Placeholder", discipline: "mech", title: "" },
  { paylocityId: null, name: "CE Placeholder", discipline: "controls", title: "" },
  { paylocityId: null, name: "Build Placeholder", discipline: "build", title: "" },
];

const PERSON_EMAIL = (name: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".")}@dev.local`;

// Who fills each seat on a schedule. Seats are the assignee slots of the standard schedule.
type Seat = "pm" | "mech1" | "mech2" | "ctl1" | "ctl2" | "build1" | "build2" | "wire1";
type Crew = Record<Seat, string>;

const PLACEHOLDER_CREW: Crew = {
  pm: "",
  mech1: "ME Placeholder",
  mech2: "ME Placeholder",
  ctl1: "CE Placeholder",
  ctl2: "CE Placeholder",
  build1: "Build Placeholder",
  build2: "Build Placeholder",
  wire1: "",
};

// ── The standard schedule ───────────────────────────────────────────────────────────────────────
// Sections, departments and sub-departments are the keys in SDC_Scheduler/public/phases.js.
// Predecessors cover FS (bare and typed), SS, FF and SF, with lags in days and weeks.

type PredType = "FS" | "SS" | "FF" | "SF";
type Pred = { key: string; type?: PredType; lag?: string };
type Line = {
  key: string;
  name: string;
  group: string | null;
  dept: string | null;
  sub: string | null;
  seat: Seat | null;
  dur: number; // 0 = milestone
  preds?: Pred[];
  anchor?: string;
  durLink?: string;
  shopOrTest?: boolean; // repeated per machine on a multi-machine job
};

const STANDARD: Line[] = [
  // 05 KICKOFF
  { key: "po", name: "Receipt of PO", group: "kickoff", dept: null, sub: null, seat: null, dur: 0, anchor: "receipt_of_po" },
  { key: "kick", name: "Internal kickoff meeting", group: "kickoff", dept: null, sub: null, seat: "pm", dur: 2, preds: [{ key: "po", type: undefined }] },
  // 10 DESIGN & BUILD / ENGINEERING
  { key: "mconcept", name: "Mechanical concept", group: "design_build", dept: "engineering", sub: "mech", seat: "mech1", dur: 10, preds: [{ key: "kick", type: "FS" }] },
  { key: "mdetail", name: "Mechanical detail design", group: "design_build", dept: "engineering", sub: "mech", seat: "mech2", dur: 20, preds: [{ key: "mconcept", type: "SS", lag: "+1w" }] },
  { key: "mrel", name: "Mech Release 1", group: "design_build", dept: "engineering", sub: "mech", seat: null, dur: 0, anchor: "mech_release_1", preds: [{ key: "mdetail", type: "FF" }] },
  { key: "schem", name: "Electrical schematics", group: "design_build", dept: "engineering", sub: "controls", seat: "ctl1", dur: 15, preds: [{ key: "mconcept", type: "SS", lag: "+5d" }] },
  { key: "plc", name: "PLC and HMI programming", group: "design_build", dept: "engineering", sub: "controls", seat: "ctl2", dur: 20, preds: [{ key: "schem", type: "FS", lag: "+2d" }] },
  { key: "review", name: "Design Review", group: "design_build", dept: "engineering", sub: "general", seat: null, dur: 0, preds: [{ key: "mconcept", type: "FS" }] },
  // 10 DESIGN & BUILD / PROCUREMENT
  { key: "longlead", name: "Order Long Lead Items", group: "design_build", dept: "procurement", sub: null, seat: "pm", dur: 5, preds: [{ key: "mrel", type: "FS" }] },
  { key: "parts", name: "Receive commercial parts", group: "design_build", dept: "procurement", sub: null, seat: null, dur: 15, preds: [{ key: "longlead", type: "FS" }] },
  // 10 DESIGN & BUILD / SHOP
  { key: "mbuild", name: "Mechanical build", group: "design_build", dept: "shop", sub: "build", seat: "build1", dur: 20, preds: [{ key: "mrel", type: "FS", lag: "+1w" }], shopOrTest: true },
  { key: "panel", name: "Control panel build", group: "design_build", dept: "shop", sub: "wire", seat: "wire1", dur: 10, preds: [{ key: "schem", type: "FS" }], shopOrTest: true },
  { key: "wiring", name: "Machine wiring", group: "design_build", dept: "shop", sub: "wire", seat: "wire1", dur: 10, preds: [{ key: "mbuild", type: "FF", lag: "-1w" }], shopOrTest: true },
  { key: "power", name: "Machine Power-Up", group: "design_build", dept: "shop", sub: "wire", seat: null, dur: 0, anchor: "machine_power_up", preds: [{ key: "wiring", type: "FS" }], shopOrTest: true },
  // 40 MACHINE TESTING
  { key: "test1", name: "Test Engineer 1", group: "machine_testing", dept: "engineering", sub: null, seat: "ctl1", dur: 15, preds: [{ key: "power", type: "FS" }], shopOrTest: true },
  { key: "test2", name: "Test Engineer 2", group: "machine_testing", dept: "engineering", sub: null, seat: "mech1", dur: 15, preds: [{ key: "test1", type: "SS", lag: "+1w" }], durLink: "test1", shopOrTest: true },
  { key: "debug", name: "Shop debug support", group: "machine_testing", dept: "shop", sub: null, seat: "build2", dur: 10, preds: [{ key: "power", type: "FS" }], shopOrTest: true },
  { key: "fat", name: "FAT", group: "machine_testing", dept: "engineering", sub: null, seat: null, dur: 0, anchor: "fat", preds: [{ key: "test1", type: "FF", lag: "-1w" }], shopOrTest: true },
  // 50 TEARDOWN & INSTALL
  { key: "teardown", name: "Teardown and crate", group: "teardown_install", dept: "teardown", sub: null, seat: "build1", dur: 5, preds: [{ key: "fat", type: "FS" }], shopOrTest: true },
  { key: "ship", name: "Ship Machine", group: "teardown_install", dept: "teardown", sub: null, seat: null, dur: 0, anchor: "ship_machine", preds: [{ key: "teardown", type: "FS" }], shopOrTest: true },
  { key: "siteready", name: "Confirm customer site readiness", group: "teardown_install", dept: "install", sub: "shop", seat: "pm", dur: 3, preds: [{ key: "install", type: "SF", lag: "-1d" }], shopOrTest: true },
  { key: "install", name: "Mechanical install on site", group: "teardown_install", dept: "install", sub: "shop", seat: "build2", dur: 5, preds: [{ key: "ship", type: "FS", lag: "+1w" }], shopOrTest: true },
  { key: "commission", name: "Commissioning", group: "teardown_install", dept: "install", sub: "engineering", seat: "ctl1", dur: 5, preds: [{ key: "install", type: "SS", lag: "+2d" }], shopOrTest: true },
  { key: "sat", name: "SAT", group: "teardown_install", dept: "install", sub: "engineering", seat: null, dur: 0, anchor: "sat", preds: [{ key: "commission", type: "FF" }], shopOrTest: true },
];

// ── In-memory rows and the old app's cascade ────────────────────────────────────────────────────

type Row = {
  key: string; // unique within the project, e.g. "mbuild" or "M2:mbuild"
  name: string;
  group: string | null;
  dept: string | null;
  sub: string | null;
  assignee: string | null;
  dur: number;
  milestone: boolean;
  anchor: string | null;
  preds: Pred[];
  durLink: string | null;
  machine: string | null;
  start: string | null;
  end: string | null;
  locked: boolean;
  allocation: number;
  progress: number | null; // null = derive from today
  baselineStart: string | null;
  baselineEnd: string | null;
  notes: string | null;
};

function lagDays(lag: string | undefined): number {
  if (!lag) return 0;
  const m = lag.replace(/\s+/g, "").match(/^([+-]\d+(?:\.\d+)?)([dw])?$/i);
  if (!m) throw new Error(`bad lag "${lag}"`);
  const n = Number(m[1]);
  return Math.round((m[2] ?? "d").toLowerCase() === "w" ? n * 5 : n);
}

// server.js computeDatesFromPreds, over keys instead of ids.
function datesFromPreds(row: Row, byKey: Map<string, Row>): { start: string; end: string } | null {
  let start: string | null = null;
  let end: string | null = null;
  for (const p of row.preds) {
    const pred = byKey.get(p.key);
    if (!pred) throw new Error(`${row.key}: unknown predecessor ${p.key}`);
    if (!pred.start || !pred.end) continue;
    const lag = lagDays(p.lag);
    let cStart: string | null = null;
    let cEnd: string | null = null;
    switch (p.type ?? "FS") {
      case "FS": cStart = addBusinessDays(pred.end, 1 + lag); break;
      case "SS": cStart = addBusinessDays(pred.start, lag); break;
      case "FF": cEnd = addBusinessDays(pred.end, lag); break;
      case "SF": cEnd = addBusinessDays(pred.start, lag); break;
    }
    if (cStart && (!start || cStart > start)) start = cStart;
    if (cEnd && (!end || cEnd > end)) end = cEnd;
  }
  const dur = row.milestone ? 1 : Math.max(1, row.dur);
  if (start && !end) end = row.milestone ? start : addBusinessDays(start, dur - 1);
  if (end && !start) start = row.milestone ? end : addBusinessDays(end, -(dur - 1));
  return start && end ? { start, end } : null;
}

// server.js cascadeSchedule: up to 50 passes; locked rows keep their dates.
function cascade(rows: Row[]): void {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  for (let pass = 0; pass < 50; pass++) {
    let changed = false;
    for (const r of rows) {
      if (r.locked) continue;
      if (r.preds.length) {
        const next = datesFromPreds(r, byKey);
        if (next && (next.start !== r.start || next.end !== r.end)) {
          r.start = next.start;
          r.end = next.end;
          changed = true;
        }
      } else if (r.start && !r.milestone && r.dur > 0) {
        const end = addBusinessDays(r.start, r.dur - 1);
        if (end !== r.end) {
          r.end = end;
          changed = true;
        }
      }
    }
    if (!changed) return;
  }
  throw new Error("cascade did not settle in 50 passes");
}

function standardRows(opts: {
  poDate: string;
  crew: Crew;
  machines?: string[]; // first gets the whole schedule; the others repeat the shop and test lines
  durations?: Partial<Record<string, number>>;
}): Row[] {
  const machines = opts.machines ?? [null as unknown as string];
  const rows: Row[] = [];
  machines.forEach((machine, i) => {
    const prefix = i === 0 ? "" : `${machine}:`;
    const own = new Set(STANDARD.filter((l) => i === 0 || l.shopOrTest).map((l) => l.key));
    for (const line of STANDARD) {
      if (!own.has(line.key)) continue;
      const assignee = line.seat ? opts.crew[line.seat] || null : null;
      rows.push({
        key: prefix + line.key,
        name: line.name,
        group: line.group,
        dept: line.dept,
        sub: line.sub,
        assignee,
        dur: opts.durations?.[line.key] ?? line.dur,
        milestone: line.dur === 0,
        anchor: line.anchor ?? null,
        // A later machine's lines follow its own copies; links to lines it does not repeat
        // (engineering) point at the first machine's.
        preds: (line.preds ?? []).map((p) => ({ ...p, key: own.has(p.key) ? prefix + p.key : p.key })),
        durLink: line.durLink ? prefix + line.durLink : null,
        machine: machine ?? null,
        start: line.key === "po" ? opts.poDate : null,
        end: line.key === "po" ? opts.poDate : null,
        locked: false,
        allocation: line.dur === 0 ? 100 : 90,
        progress: null,
        baselineStart: null,
        baselineEnd: null,
        notes: null,
      });
    }
  });
  // A later machine's build starts two weeks after the first machine's (SS +2w).
  for (const machine of machines.slice(1)) {
    const build = rows.find((r) => r.key === `${machine}:mbuild`)!;
    build.preds = [{ key: "mbuild", type: "SS", lag: "+2w" }];
  }
  return rows;
}

function progressFor(row: Row): number {
  if (row.progress != null) return row.progress;
  if (!row.start || !row.end) return 0;
  if (row.end < TODAY) return 100;
  if (row.start > TODAY || row.milestone) return 0;
  const span = businessDaysBetween(row.start, row.end) + 1;
  const done = businessDaysBetween(row.start, TODAY);
  return Math.max(5, Math.min(95, Math.round(((done / span) * 100) / 5) * 5));
}

// ── Projects ────────────────────────────────────────────────────────────────────────────────────

type Financial = {
  name: string;
  percent: number;
  trigger: string | null; // predecessors text: an anchor alias ("PO", "FAT", "Ship") or "#<line key>"
  machine?: string | null;
  sent?: string | null; // sent_at
  paid?: string | null; // paid_at
  invoiceNo?: string;
};

type ProjectSeed = {
  name: string;
  jobNumber: string | null;
  workspace: string;
  isTemplate?: boolean;
  customer: string | null;
  contractValue: number | null;
  poNumber?: string | null;
  poDate: string | null;
  rows: Row[];
  financials?: Financial[];
};

const P_STANDARD = "9001_DEV Custom Assembly Cell";
const P_MACHINES = "9003_DEV Hybrid Tester";
const P_DRIFT = "9004_DEV Packaging Station";
const P_CLOSED = "9006_DEV Finished Cell";
const P_SALES = "9050_DEV Sales Quote Indexing Table";
const P_TEMPLATE = "DEV_Standard_Template";
const PROJECT_NAMES = [P_STANDARD, P_MACHINES, P_DRIFT, P_CLOSED, P_SALES, P_TEMPLATE];

function buildProjects(): ProjectSeed[] {
  // 9001: the standard schedule, mid design. Devon is on its detail design at the same time as
  // 9004's, which is the over-allocation.
  const standard = standardRows({
    poDate: bd(-20),
    crew: {
      pm: "Blake DEV-PM", mech1: "Emery DEV-Mech", mech2: "Devon DEV-Mech", ctl1: "Finley DEV-Controls",
      ctl2: "Gray DEV-Controls", build1: "Harper DEV-ShopLead", build2: "Indy DEV-Builder", wire1: "Kai DEV-Electrician",
    },
  });
  cascade(standard);

  // 9004: baseline taken when detail design was 20 days; it is now 30, so everything after it has
  // slipped two weeks. Nobody has ticked Receipt of PO, so its billing milestone is past due.
  // Controls and one shop seat are still unstaffed.
  const driftCrew: Crew = {
    pm: "Casey DEV-PM", mech1: "Devon DEV-Mech", mech2: "Devon DEV-Mech", ctl1: "CE Placeholder",
    ctl2: "CE Placeholder", build1: "Jules DEV-Builder", build2: "Build Placeholder", wire1: "Lane DEV-Electrician",
  };
  const baseline = standardRows({ poDate: bd(-30), crew: driftCrew });
  cascade(baseline);
  const drift = standardRows({ poDate: bd(-30), crew: driftCrew, durations: { mdetail: 30 } });
  cascade(drift);
  drift.forEach((r, i) => {
    r.baselineStart = baseline[i].start;
    r.baselineEnd = baseline[i].end;
  });
  drift.find((r) => r.key === "po")!.progress = 0;
  // Behind as well as late: half the progress the calendar says.
  for (const r of drift) {
    if (r.milestone || r.key === "po") continue;
    const p = progressFor(r);
    if (p > 0 && p < 100) r.progress = Math.max(5, Math.round(p / 10) * 5);
  }

  // 9003: two machines. M2 repeats the shop, test and install lines, its build two weeks behind.
  // Not staffed yet beyond the PM.
  const machines = standardRows({
    poDate: bd(-15),
    machines: ["M1", "M2"],
    crew: { ...PLACEHOLDER_CREW, pm: "Blake DEV-PM" },
  });
  cascade(machines);

  // 9006: delivered last year; every line done. The service visit below lands on this schedule.
  const closed = standardRows({
    poDate: bd(-260),
    crew: {
      pm: "Casey DEV-PM", mech1: "Emery DEV-Mech", mech2: "Emery DEV-Mech", ctl1: "Finley DEV-Controls",
      ctl2: "Finley DEV-Controls", build1: "Harper DEV-ShopLead", build2: "Indy DEV-Builder", wire1: "Kai DEV-Electrician",
    },
  });
  cascade(closed);
  closed.forEach((r) => (r.progress = 100));

  // Sales: pre-quote, placeholders only, PO expected in six weeks.
  const sales = standardRows({ poDate: bd(30), crew: PLACEHOLDER_CREW });
  cascade(sales);

  // Template: the same lines on placeholders.
  const template = standardRows({ poDate: MONDAY, crew: PLACEHOLDER_CREW });
  cascade(template);
  template.forEach((r) => (r.progress = 0));

  return [
    {
      name: P_STANDARD, jobNumber: "9001", workspace: "Active", customer: "Acme DEV Co", contractValue: 1_200_000,
      poNumber: "DEV-PO-9001", poDate: bd(-20), rows: standard,
      financials: [
        // PO ticked on the schedule, invoice not sent yet: "ready".
        { name: "Receipt of PO", percent: 30, trigger: "PO" },
        { name: "Major Commercials", percent: 40, trigger: "#mrel" },
        { name: "Acceptance at SDC (FAT)", percent: 20, trigger: "FAT" },
        { name: "Acceptance at Customer (SAT)", percent: 10, trigger: "Ship" },
      ],
    },
    {
      name: P_MACHINES, jobNumber: "9003", workspace: "Active", customer: "Globex DEV", contractValue: 2_000_000,
      poNumber: "DEV-PO-9003", poDate: bd(-15), rows: machines,
      financials: [
        // Sent 45 days ago on Net 30, not paid: past terms.
        { name: "Receipt of PO", percent: 30, trigger: "PO", sent: addCalendarDays(TODAY, -45), invoiceNo: "DEV-INV-9003-1" },
        { name: "Major Commercials", percent: 40, trigger: "#mrel" },
        { name: "Acceptance at SDC (FAT)", percent: 20, trigger: "FAT", machine: "M1" },
        { name: "Acceptance at Customer (SAT)", percent: 10, trigger: "Ship", machine: "M1" },
        { name: "Acceptance at SDC (FAT)", percent: 20, trigger: "#M2:fat", machine: "M2" },
        { name: "Acceptance at Customer (SAT)", percent: 10, trigger: "#M2:ship", machine: "M2" },
      ],
    },
    {
      name: P_DRIFT, jobNumber: "9004", workspace: "Active", customer: "Initech DEV", contractValue: 800_000,
      poNumber: "DEV-PO-9004", poDate: bd(-30), rows: drift,
      financials: [
        // PO date has passed but nobody ticked Receipt of PO: past due, not invoiceable.
        { name: "Receipt of PO", percent: 30, trigger: "PO" },
        { name: "Major Commercials", percent: 40, trigger: "#mrel" },
        { name: "Acceptance at SDC (FAT)", percent: 20, trigger: "FAT" },
        { name: "Acceptance at Customer (SAT)", percent: 10, trigger: "Ship" },
      ],
    },
    {
      name: P_CLOSED, jobNumber: "9006", workspace: "Closed", customer: "Initech DEV", contractValue: 650_000,
      poNumber: "DEV-PO-9006", poDate: bd(-260), rows: closed,
      financials: [
        { name: "Receipt of PO", percent: 30, trigger: "PO", sent: addCalendarDays(bd(-260), 3), paid: addCalendarDays(bd(-260), 30), invoiceNo: "DEV-INV-9006-1" },
        { name: "Major Commercials", percent: 40, trigger: "#mrel", sent: addCalendarDays(bd(-200), 0), paid: addCalendarDays(bd(-200), 28), invoiceNo: "DEV-INV-9006-2" },
        { name: "Acceptance at SDC (FAT)", percent: 20, trigger: "FAT", sent: addCalendarDays(bd(-120), 0), paid: addCalendarDays(bd(-120), 30), invoiceNo: "DEV-INV-9006-3" },
        // Three paid; the last sent ten days ago, within terms.
        { name: "Acceptance at Customer (SAT)", percent: 10, trigger: "Ship", sent: addCalendarDays(TODAY, -10), invoiceNo: "DEV-INV-9006-4" },
      ],
    },
    { name: P_SALES, jobNumber: "9050", workspace: "Sales", customer: "Umbrella DEV", contractValue: null, poDate: null, rows: sales },
    { name: P_TEMPLATE, jobNumber: null, workspace: "default", isTemplate: true, customer: null, contractValue: null, poDate: null, rows: template },
  ];
}

// ── Over-allocation self-check (app.js computeOverAllocatedTasks, without allocation splits) ──

function overAllocated(projects: ProjectSeed[]): Map<string, { from: string; to: string; peak: number }> {
  const placeholder = (n: string) => /placeholder/i.test(n);
  const load = new Map<string, Map<string, number>>();
  for (const p of projects) {
    if (p.isTemplate || p.workspace !== "Active") continue;
    for (const r of p.rows) {
      if (!r.assignee || placeholder(r.assignee) || r.milestone || !r.start || !r.end) continue;
      if (progressFor(r) >= 100 || r.allocation <= 0) continue;
      const days = load.get(r.assignee) ?? new Map<string, number>();
      for (let d = r.start; d <= r.end; d = addCalendarDays(d, 1)) days.set(d, (days.get(d) ?? 0) + r.allocation);
      load.set(r.assignee, days);
    }
  }
  const out = new Map<string, { from: string; to: string; peak: number }>();
  for (const [who, days] of load) {
    const over = [...days].filter(([, a]) => a > 100).sort(([a], [b]) => a.localeCompare(b));
    if (over.length) out.set(who, { from: over[0][0], to: over[over.length - 1][0], peak: Math.max(...over.map(([, a]) => a)) });
  }
  return out;
}

// ── Database ────────────────────────────────────────────────────────────────────────────────────

async function employeeIds(): Promise<Map<string, { id: number; name: string }>> {
  const out = new Map<string, { id: number; name: string }>();
  if (!reportsUrl) {
    console.warn("DATABASE_URL is not set: roster rows get no employee_id.");
    return out;
  }
  let conn: Connection | null = null;
  try {
    conn = await mysql.createConnection({ uri: reportsUrl.toString() });
    const ids = ROSTER.map((p) => p.paylocityId).filter((x): x is string => !!x);
    const [rows] = await conn.query<RowDataPacket[]>(
      "SELECT id, paylocityId, name FROM Employee WHERE paylocityId IN (?)",
      [ids],
    );
    for (const r of rows) out.set(String(r.paylocityId), { id: Number(r.id), name: String(r.name) });
  } catch (e) {
    console.warn(`Could not read dev employees (${e instanceof Error ? e.message : e}): roster rows get no employee_id.`);
  } finally {
    await conn?.end();
  }
  return out;
}

async function clearOwnRows(conn: Connection): Promise<void> {
  const names = PROJECT_NAMES;
  const [svc] = await conn.query<RowDataPacket[]>("SELECT id FROM service_requests WHERE created_by = ?", [SEED_MARK]);
  if (svc.length) {
    const ids = svc.map((r) => Number(r.id));
    await conn.query("DELETE FROM service_history WHERE service_request_id IN (?)", [ids]);
    // Work orders, attachments, quotes and reports go with it (ON DELETE CASCADE).
    await conn.query("DELETE FROM service_requests WHERE id IN (?)", [ids]);
  }
  await conn.query("DELETE FROM task_comments WHERE project IN (?)", [names]);
  await conn.query("DELETE FROM task_history WHERE project IN (?)", [names]);
  await conn.query("DELETE FROM tasks WHERE project IN (?)", [names]);
  await conn.query("DELETE FROM project_financials WHERE project IN (?)", [names]);
  await conn.query("DELETE FROM project_financials_seed WHERE project IN (?)", [names]);
  const keys = names.flatMap((n) => [`project_quote:${n}`, `project_estimate:${n}`, `project_notes:${n}`]);
  await conn.query("DELETE FROM settings WHERE `key` IN (?)", [keys]);
  await conn.query("DELETE FROM projects WHERE name IN (?)", [names]);
  await conn.query("DELETE FROM team_members WHERE name IN (?)", [ROSTER.map((p) => p.name)]);
}

async function insertRoster(conn: Connection, employees: Map<string, { id: number; name: string }>): Promise<number> {
  let linked = 0;
  const sortByDiscipline = new Map<string, number>();
  for (const p of ROSTER) {
    const emp = p.paylocityId ? employees.get(p.paylocityId) : undefined;
    if (emp) linked++;
    const sort = (sortByDiscipline.get(p.discipline) ?? 0) + 1;
    sortByDiscipline.set(p.discipline, sort);
    const placeholder = /placeholder/i.test(p.name);
    await conn.query(
      `INSERT INTO team_members (name, discipline, active, sort_order, is_lead, employee_id, email, title)
       VALUES (?, ?, 1, ?, ?, ?, ?, ?)`,
      [p.name, p.discipline, sort, p.lead ? 1 : 0, emp?.id ?? null, placeholder ? null : PERSON_EMAIL(p.name), p.title || null],
    );
  }
  return linked;
}

function predText(pred: Pred, ids: Map<string, number>): string {
  const id = ids.get(pred.key);
  if (id == null) throw new Error(`no id for ${pred.key}`);
  // A bare id means FS, as the old app accepts; every other predecessor names its type.
  if (!pred.type) return String(id) + (pred.lag ? ` ${pred.lag}` : "");
  return `${id}${pred.type}${pred.lag ? ` ${pred.lag}` : ""}`;
}

async function insertProject(conn: Connection, p: ProjectSeed): Promise<Map<string, number>> {
  await conn.query(
    `INSERT INTO projects (name, status, is_template, job_number, workspace, customer, customer_manually_edited,
                           contract_value, po_number, po_start_date, billable)
     VALUES (?, 'active', ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    [p.name, p.isTemplate ? 1 : 0, p.jobNumber, p.workspace, p.customer, p.contractValue, p.poNumber ?? null,
     p.poDate, p.isTemplate ? null : 1],
  );

  // Priority: a dense 1..N queue per assignee over open, non-milestone lines (compactPrioritiesForAssignee).
  const queue = new Map<string, number>();
  const ids = new Map<string, number>();
  let sort = 0;
  for (const r of p.rows) {
    const progress = progressFor(r);
    let priority: number | null = 1;
    if (r.assignee) {
      if (r.milestone || progress >= 100) priority = null;
      else {
        priority = (queue.get(r.assignee) ?? 0) + 1;
        queue.set(r.assignee, priority);
      }
    }
    const [res] = await conn.query<ResultSetHeader>(
      `INSERT INTO tasks (name, project, phase_group, department, sub_department, assignee, start_date, end_date,
                          duration_days, is_milestone, progress, allocation, priority, notes, sort_order, anchor_key,
                          baseline_start_date, baseline_end_date, dates_locked, completed_on, machine, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [r.name, p.name, r.group, r.dept, r.sub, r.assignee, r.start, r.end, r.dur, r.milestone ? 1 : 0, progress,
       r.allocation, priority, r.notes, ++sort, r.anchor, r.baselineStart, r.baselineEnd, r.locked ? 1 : 0,
       progress >= 100 ? r.end : null, r.machine],
    );
    ids.set(r.key, res.insertId);
  }
  // Predecessors and duration links name ids, so they are written once every row has one.
  for (const r of p.rows) {
    const preds = r.preds.map((x) => predText(x, ids)).join(", ") || null;
    const link = r.durLink ? ids.get(r.durLink) ?? null : null;
    if (preds || link) {
      await conn.query("UPDATE tasks SET predecessors = ?, duration_link_task_id = ? WHERE id = ?", [preds, link, ids.get(r.key)]);
    }
  }

  // Billing milestones, plus the "already seeded" claims so the old app does not add its defaults.
  // amount stays NULL: the app derives it from percent x contract value, split across machines
  // (portalCalc.js milestoneAmounts), and a typed amount would bypass that rule.
  let fSort = 0;
  for (const f of p.financials ?? []) {
    const trigger = f.trigger?.startsWith("#") ? `#${ids.get(f.trigger.slice(1))}` : f.trigger;
    await conn.query(
      `INSERT INTO project_financials (project, name, percent, amount, due_date, paid, predecessors, sort_order, machine,
                                       sent, sent_at, paid_at, terms_days, invoice_no)
       VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      [p.name, f.name, f.percent, f.paid ? 1 : 0, trigger, fSort++, f.machine ?? null, f.sent ? 1 : 0,
       f.sent ?? null, f.paid ?? null, f.invoiceNo ?? null],
    );
  }
  if (p.financials?.length) {
    const scopes = new Set(p.financials.map((f) => f.machine ?? ""));
    for (const m of scopes) await conn.query("INSERT IGNORE INTO project_financials_seed (project, machine) VALUES (?, ?)", [p.name, m]);
  }
  return ids;
}

async function insertService(conn: Connection): Promise<void> {
  // A running machine on the delivered 9006 job, with one on-site visit booked next week. The work
  // order's task is shaped as routes/service.js syncWorkOrderTask writes it, on the job's schedule.
  const requestNo = `SR-${TODAY.slice(0, 4)}-9001`;
  const [req] = await conn.query<ResultSetHeader>(
    `INSERT INTO service_requests (request_no, company_name, requestor_name, requestor_email, requestor_phone,
        machine_serial, job_number, urgency, service_details, location_type, department_needed, warranty,
        po_received, po_received_at, po_number, po_amount, resource_assigned, current_status, source, created_by,
        machine_type)
     VALUES (?, 'Initech DEV', 'Pat DEV-Customer', 'pat.dev-customer@example.invalid', '555-0100',
        'DEV-9006-M1', '9006', 'urgent_running', 'Indexer jams about once a shift. Machine still running.',
        'onsite', 'controls', 'non_warranty', 1, ?, 'DEV-SPO-9006', 4800, 'Finley DEV-Controls', 'scheduled',
        'internal', ?, 'sdc')`,
    [requestNo, addCalendarDays(TODAY, -3), SEED_MARK],
  );
  const woNo = `${requestNo}-WO1`;
  const start = bd(7);
  const end = bd(8);
  const [wo] = await conn.query<ResultSetHeader>(
    `INSERT INTO service_work_orders (service_request_id, wo_no, task_date, end_date, employee_name, employee_email,
        location_type, task_description, sdc_contact_name, sdc_contact_email, budgeted_hours, status, created_by)
     VALUES (?, ?, ?, ?, 'Finley DEV-Controls', ?, 'onsite', 'Diagnose indexer jams and adjust sensor timing',
        'Casey DEV-PM', ?, 16, 'open', ?)`,
    [req.insertId, woNo, start, end, PERSON_EMAIL("Finley DEV-Controls"), PERSON_EMAIL("Casey DEV-PM"), SEED_MARK],
  );
  const [[m]] = await conn.query<RowDataPacket[]>("SELECT COALESCE(MAX(sort_order), 0) AS m FROM tasks WHERE project = ?", [P_CLOSED]);
  const [task] = await conn.query<ResultSetHeader>(
    `INSERT INTO tasks (name, project, department, assignee, start_date, end_date, duration_days, allocation, progress,
                        notes, sort_order, dates_locked, version)
     VALUES (?, ?, 'service', 'Finley DEV-Controls', ?, ?, 2, 100, 0, ?, ?, 1, 1)`,
    [`Service ${woNo}: Diagnose indexer jams and adjust sensor timing`, P_CLOSED, start, end,
     `Service Work Order ${woNo} (${requestNo}) — Initech DEV`, Number(m.m) + 1],
  );
  await conn.query("UPDATE service_work_orders SET task_id = ? WHERE id = ?", [task.insertId, wo.insertId]);
  await conn.query(
    "INSERT INTO service_history (service_request_id, work_order_id, action, detail, changed_by) VALUES (?, ?, 'created', ?, ?)",
    [req.insertId, wo.insertId, `Work order ${woNo} created by the dev seed.`, SEED_MARK],
  );
}

async function main() {
  const projects = buildProjects();
  // Exactly one person is over-allocated, on purpose: Devon, on 9001's and 9004's detail design.
  const over = overAllocated(projects);
  if (over.size !== 1 || !over.has("Devon DEV-Mech")) {
    throw new Error(`seed layout over-allocates [${[...over.keys()].join(", ")}], expected only Devon DEV-Mech; fix the crews or dates`);
  }

  const employees = await employeeIds();
  const conn = await mysql.createConnection({ uri: schedulerUrl!.toString(), timezone: "Z" });
  try {
    await conn.beginTransaction();
    await clearOwnRows(conn);
    const linked = await insertRoster(conn, employees);
    for (const p of projects) await insertProject(conn, p);
    await insertService(conn);
    await conn.commit();

    console.log(`Seeded ${schedulerDb} (week of ${MONDAY}):`);
    for (const p of projects) console.log(`  ${p.name.padEnd(38)} ${String(p.rows.length).padStart(3)} lines  ${p.isTemplate ? "template" : p.workspace}`);
    console.log(`  roster: ${ROSTER.length} rows, ${linked} linked to dev Employee ids${linked ? "" : " (none found: run npm run db:seed-dev first)"}`);
    for (const [who, s] of over) console.log(`  over-allocated: ${who}, ${s.from} to ${s.to}, peak ${s.peak}%`);
    console.log("  service: 1 request, 1 work order linked to a task on " + P_CLOSED);
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    await conn.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
