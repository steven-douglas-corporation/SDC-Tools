# Invoicing — discovery

What the old Scheduler's **Invoicing** tab does today, written so the module can rebuild it without
reading the old code again. Step A of the build (see [../SPEC.md](../SPEC.md) and
[../PARITY.md](../PARITY.md)). One file per tab, all in this shape, so the component plan (step B)
can line them up. Money rules are summarised in SPEC section 7 ("Money") and the permission in
section 6 (`scheduler:money`); this file has the detail behind them.

- **Old code** (under `SDC_Scheduler/`):
  - `public/index.html` 97–103 (sidebar button `data-view="invoicing"`), 603–609 (`#view-invoicing`
    with three hosts: `#invoicing-filters`, `#invoicing-buckets`, `#dept-project-rollup`).
  - `public/app.js`:
    - ~372–425 `api.financials` (list, create, update, remove, seed, claimSeed).
    - ~1,037–1,056 `finPredDisplay`, `finPredParse` (trigger text: line number ↔ `#<taskId>`).
    - ~9,931–10,004 `_pdashFinAbbrev`, `_pdashFinOrder`, `_pdashFinMonth`, `finMoney`, `finMoneyText`,
      `_pdashDaysToWeeks`, `_pdashFinMonthControls`.
    - ~10,019–10,082 `loadPlannerStatuses`, `projectIsInactive`, `_pdashRerender`,
      `_deptSelectedProjects` (the project picker's list).
    - ~10,084–10,217 `renderInvoicingPage`, `financialHasTrigger`, `invoiceTermsDays`,
      `financialAnchorTask`, `financialDueDate`, `financialTriggerLabel`, `invoiceStatus`.
    - ~10,219–10,536 `renderInvoiceBuckets` (the five cards and their actions).
    - ~10,538–11,228 `renderDeptProjectRollup` (filters, Financial Milestones month grid, Key
      Milestones strips, Completed Jobs; it calls `renderInvoiceBuckets` at its end).
    - ~11,230–11,995 `renderDashboard`: an older copy of the same page for a `dashboard` view that
      `setView` now redirects to `team` (~34,680). **Dead code; do not port.**
    - ~24,585–24,724 `loadFinancialsForProject` (auto-seed, trigger self-heal, date override),
      `resolveFinancialTrigger`, `computeFinancialTriggerDate`, `addBusinessDaysClient`.
    - ~25,165–25,207 `syncFinancialsFromAnchor`, `syncAnchorFromFinancial`: **defined, never
      called** (see rule I12).
    - ~25,343–25,579 `_deleteFinancialMilestone`, `mountFinancialsEditor` (the editor on the
      Project Release panel), `_seedMachineFinancials`, `_seedFinancialsFromRelease`.
    - ~34,052 `todayISO` (UTC date); ~34,262–34,280 (redraw on every task load and when Reports
      job statuses land); ~34,736 `setView`.
  - `routes/financials.js` (252 lines, all of it): `archiveOrphanedMilestones`, `qtyFromName`,
    `attachMilestoneMoney`, the six routes.
  - `lib/moneyAccess.js` (76 lines): `canSeeMoney`, `hideMoney`, `forgetMoneyAccess`.
  - `public/portalCalc.js` ~405–480 (`resolveFinancialTrigger`, `finAnchorFromName`,
    `financialDueDate`: the portal's copies), ~527–578 (`finBaseMachine`, `finProjectMachines`,
    `financialAnchorTaskForMoney`, `portalMoney`), ~630–670 (`milestoneAmounts`).
  - `db.js` ~107–190 (`project_financials`, its added columns, the orphan archive, the
    `project_financials_seed` table and backfill), ~800–805 (`default_financial_milestones`).
  - Other writers of `project_financials`: `routes/tasks.js` ~415 (task delete strips `#<id>` from
    triggers), `routes/projects.js` ~605 (rename), ~648 (delete), ~1,177 (schedule import in
    replace mode), ~1,769 (machine delete archives that machine's rows).
  - Styles: `public/styles.css` ~11,841–12,160 (`#view-invoicing`, `.inv-*`), ~16,396–16,482,
    ~18,617–18,710 (`.fm-*` month grid); about 330 rules in all.
- **Checked against:** Rev 13.40 (top entry of `public/release-notes.js`, 2026-11-30), on
  2026-12-01, by reading code, plus `GET /api/financials` and `GET /api/settings` on the local
  rig (4003, sign-in off). No browser session was used. `GET /api/financials?project=…` was
  deliberately **not** called: it writes (rule M6).
- **Size:** about 1,450 lines of browser code behind the tab (rollup, cards, loaders, helpers),
  about 330 CSS rules, and about 420 lines of server code (route, money access, the money and
  trigger functions in `portalCalc.js`). Rebuild: **L** (the five cards, the month grid and the
  strips are three separate pieces; the money and status rules are small but need parity tests).

**This repository is public:** no customer names, people's names, prices or secrets, even if the
old code's comments contain them. Say "a customer", "an engineer". All dollar figures below are
made up.

---

## 1. Purpose

The billing page. It lists every customer payment milestone (Receipt of PO, Major Commercials,
FAT, SAT, change quotes) on every active job, sorted into what is past due, ready to invoice,
sent and waiting for payment, paid, or not wired to the schedule at all. It also shows each job's
key schedule milestones next to its payment milestones, and a month-by-month calendar of what
bills when. Used day to day by finance (marking invoices sent and paid, invoice numbers, Net
terms), by PMs (wiring triggers, chasing past-due items) and by the ELT (dollars by month).

## 2. What is on screen

Top to bottom, inside `#view-invoicing`. The whole page is one function
(`renderDeptProjectRollup`) whose output is split across the three hosts.

**a. Filter bar** (`#invoicing-filters`)

- **Projects picker** (`details.pdash-picker`): summary "Projects: **all** / **none** / *name* /
  **N of M**". Panel: Select all, Clear, then one checkbox per project. The list is every project
  with at least one task, minus templates, minus workspaces Sales / On Hold / Test
  (`projectWorkOff`), minus jobs Reports marks not Active (`projectIsInactive`), minus jobs whose
  every milestone is paid (they go to Completed Jobs). Sorted by name. The panel stays open across
  the redraw each tick causes (`state._pdashPickerOpen`).
- A separator, then **From** / **To** month inputs and **Clear** (`_pdashFinMonthControls`). The
  same three controls appear again above the month grid; both copies drive the same setting.

**b. Status cards** (`#invoicing-buckets`, `renderInvoiceBuckets`), side by side, each with a
title, a count, a one-line sub-title, a column header (Milestone / Amt / date label / action
label) and a list. Click the header to collapse or expand.

| Card | Tone | Sub-title | Date column | Action column |
| --- | --- | --- | --- | --- |
| Past due | red | trigger date passed, not checked off on the schedule | Due | none |
| Ready to invoice | green | checked off on the schedule — send it | Due | Sent (blank checkbox) |
| Sent | blue | awaiting payment · below the line: past terms, unpaid | Sent | Paid (blank checkbox) |
| Paid in full | done | invoiced and paid | none | none |
| No trigger | gray | no trigger set — each PM should wire theirs | Date | none |

One **row** (`itemHtml`), left to right:

| Part | Width class | Shows |
| --- | --- | --- |
| Project | wide text, ellipsis | project name; click opens the schedule |
| Milestone name | wide text | name or "(unnamed)", a machine chip if `machine` is set, and on Paid in full "Inv # …" |
| Trigger | small muted line under the name | "↳ line 12" or "↳ line PO, FAT"; "(no such line)" after a reference that resolves to nothing (`financialTriggerLabel`) |
| Amt | number | "30%" and/or a **typed** amount "$12,000", joined by " · ". The computed dollars are never shown on the cards |
| Date | date `MM/DD/YY` | due date (Past due, Ready, No trigger); sent date on Sent ("—" if never recorded); empty on Paid in full. Tooltip carries the other date |
| Actions | small | Ready: Sent checkbox. Sent: "Net [30]" number input, "+ Inv #" / "# 10452" button, Paid checkbox, ↩ undo-sent button |

Card specifics:

- **Sent** is two lists: "📨 Awaiting payment N", then "⏰ Sent, not paid — past terms N" in a
  shaded zone. The count is both together.
- **No trigger** is grouped by PM (`<details>` per PM, "👤 name N"). Every active,
  non-placeholder roster member with discipline `pm` gets a group even with zero rows; groups with
  rows first, then clear ones, then "No PM assigned" last; rows inside sorted by project name.
- **Paid in full** has its own Job select ("All jobs" + each job with a paid row, numeric sort),
  From / To month inputs over `paid_at`, and a Clear button that appears only when one is set.
  "Nothing paid in that range" when the filter empties it. Its count is the filtered count.
- Order inside each card: by due date, oldest first, undated last. Paid in full: newest
  `paid_at` first.
- **Empty / loading:** while any selected project's milestones are still loading, a card with no
  rows shows "…" as its count and "Loading N projects…"; once loaded, "Nothing here 🎉".

**c. 💲 Financial Milestones** (section in `#dept-project-rollup`): heading, sub-title
"Invoiceable payment events across selected projects.", and a **± Variance** toggle that in fact
controls the Key Milestones strips below (see quirks).

Controls row: From / To / Clear; **$ Amount / % Share / Both** (ELT only); **Expand all**,
**Collapse all**; **Search job #** box with ✕ and a match note ("1 match", "3 matches · Enter for
next", "No match in this view").

The **month grid** (`table.fm-grid`, fixed layout, its own scroll box up to 70% of the window,
sticky header):

| Column | Width | Shows |
| --- | --- | --- |
| Project (row header) | 250 px | project name, plus a "no $" flag when the job has no sales price (ELT only); click opens the schedule |
| One per month | 205 px each | empty, or a summary: ▸ caret, the month's dollars (ELT) or summed percent (everyone else), "N events". Click (or Enter / Space) opens the list: one line per milestone with a status dot, "30% PO · M1", date, and dollars (ELT) |
| Job total | 136 px, ELT only | sum of every non-duplicate milestone's dollars on the job, whatever the month range |
| Left to invoice | 136 px, ELT only | the same, unpaid milestones only |

- Month headers read "Dec '26"; past months darker, the current month blue with a "now" tag.
- Footer row "All jobs — per month": per month, total dollars (bold), "$X paid" under it, and
  "N events". Non-ELT: "N events" only.
- Cell tone: red left bar when any event is overdue, green when all are paid.
- Event status (`evStatus`): Paid; "Sent — awaiting payment"; "Invoice now" (not sent, date
  passed); Upcoming.
- Rows ordered by each job's earliest event in view, then name.
- On open it scrolls to the current month; the scroll spot is kept across redraws until From / To
  change. Click-and-drag pans both ways (4 px threshold; the click that ends a drag is swallowed).
- Empty: "Pick at least one project to see financial milestones." / "No financial milestones [in
  the selected month range] for the selected projects."

**d. 🚦 Key Milestones**: sub-title "PO → Mech 1 → Power-Up → FAT → Ship → SAT, per project —
grouped by PM, click a PM to expand", a legend (Key milestone ◆, Payment $, Complete / paid,
On track, Behind / past due, No date yet), then one collapsible group per PM ("👤 name N
projects", "No PM assigned" last; closed by default). Each project is one row: name, then a track
with six anchor diamonds at fixed positions (PO 9%, Mech 1 26%, Power 44%, FAT 61%, Ship 77%,
SAT 92%) and up to four $ circles (PO 14%, MC 35%, FAT 66%, SAT 97%). Anchor: ✓ when done, ! when
overdue, date under it, "—" when the schedule has no such anchor. $ circle: label "30% PO", month
"May '26" under it, class paid / sent / no date / overdue / upcoming. With ± Variance on, an anchor
whose date differs from its baseline shows both dates (baseline struck through) and a chip:
"trending 1.5W late" (hollow, still open) or "✓ 2W early" (solid, done). Click any item to open
that schedule.

**e. ✓ Completed Jobs** (only when there are some): collapsed `<details>` "N — every financial
milestone paid", one clickable job name per line.

**Remembered between visits**

| What | Where |
| --- | --- |
| Selected projects (`null` = all, `[]` = none) | `localStorage.sdcDashboardProjects` (shared with the old Departments rollup) |
| Month range | `localStorage.sdcDashboardFinMonthFrom` / `…To` (`'any'` = cleared) |
| $ / % / Both | `localStorage.sdcFinMoneyMode` (`amt` default) |
| ± Variance | `localStorage.sdcDeptShowVariance` (`'1'` = on) |
| Page scroll | `localStorage.sdcScroll_invoicing` (`_SCROLL_VIEWS`) |
| Card open state, PM group open state, open month cells, grid scroll, grid search, Paid in full filters | in memory for the visit only (`_invCardOpen`, `_invPmOpen`, `_stripPmOpen`, `_finOpen`, `_fmView`, `_fmSearch`, `_invPaid*`) |

## 3. Actions

| Action | How | Effect | Endpoint | Tables / settings written | Role needed |
| --- | --- | --- | --- | --- | --- |
| Pick projects | Picker checkboxes, Select all, Clear | Rescopes every section. Select all **removes** the key (so new jobs join automatically); Clear stores `[]` | none | `localStorage.sdcDashboardProjects` | any |
| Month range | From / To month inputs (either copy), Clear | Changes the grid's months. Does not touch the cards | none | `localStorage.sdcDashboardFinMonth*` | any |
| Collapse / expand a card | Click card header | Toggles; remembered for the visit | none | none | any |
| Mark sent | Tick the blank box on a Ready row | Prompt "Invoice number" (required; Cancel unticks). Then saves, reloads that project's milestones, redraws the page | `PUT /api/financials/:id` `{sent:1, sent_at:<today UTC>, invoice_no}` | `project_financials` | editor |
| Edit invoice number | Click "+ Inv #" / "# n" on a Sent row | Prompt prefilled; saves only if changed and non-empty | `PUT …` `{invoice_no}` | `project_financials` | editor |
| Set Net terms | Number input on a Sent row, on change | Clamped 1–365; blank or 0 → 30 | `PUT …` `{terms_days}` | `project_financials` | editor |
| Mark paid | Tick the box on a Sent row | No confirmation | `PUT …` `{paid:1, paid_at:<today UTC>}` | `project_financials` | editor |
| Undo sent | ↩ on a Sent row | No confirmation; clears the invoice number too | `PUT …` `{sent:0, sent_at:null, invoice_no:null}` | `project_financials` | editor |
| Undo paid | (none) | A handler for `data-inv-unpay` exists but no button renders it; nothing else in the app un-pays either | none | none | n/a |
| Filter Paid in full | Job select, From / To, Clear | View only | none | none | any |
| Open a schedule | Click a project name (card row, grid row, strip item, Completed Jobs row) | Adds the tab, sets the active project and workspace, shows the Schedule | none | `sessionStorage` tabs | any |
| Open / close a month cell | Click the cell summary, Enter, Space | Class toggle only, no redraw | none | none | any |
| Expand all / Collapse all | Buttons | Every month cell | none | none | any |
| $ / % / Both | Segmented buttons (ELT only) | Class switch, no redraw | none | `localStorage.sdcFinMoneyMode` | `scheduler:money` |
| Search job # | Type; Enter = next match; Esc / ✕ clears | Highlights and scrolls to matching rows; hides nothing. Digits match the start of the name or job number; text matches anywhere in the name | none | none | any |
| Pan the grid | Drag | Scrolls months and jobs | none | none | any |
| ± Variance | Toggle in the Financial Milestones heading | Redraws the Key Milestones strips with baseline dates and chips | none | `localStorage.sdcDeptShowVariance` | any |
| Open a PM group | Click summary | Remembered for the visit | none | none | any |
| (implicit) Seed milestones | Opening the page | Every selected project that returns no rows is seeded once from `default_financial_milestones` (rule S1) | `POST /api/financials/seed` | `project_financials`, `project_financials_seed` | editor (a viewer's call fails, see section 10) |
| (implicit) Archive orphans | Opening the page | Each per-project read archives that project's orphan-machine rows (rule M6) | `GET /api/financials?project=` | `project_financials.archived_at/_reason` | any, even a share link |

After any card action: `saveAndRefresh` disables the control, PUTs, re-reads that one project
(`loadFinancialsForProject`) and redraws the whole page. A failure shows a toast "Save failed" /
"financials.update failed" and re-enables the control. No undo beyond the ↩ button.

## 4. Rules

Browser rules are marked **(browser)**; they are the ones most at risk of being missed.

**Status of one milestone**

- **I1. Lifecycle** (`invoiceStatus`, app.js, **browser**). In this order:
  1. No working trigger (I2) → `notrigger`, whatever its sent / paid flags.
  2. `paid` → `paid`.
  3. `sent` → `pastpay` if today (UTC) is **after** `sent_at + terms` days, else `sent`. No
     `sent_at` → always `sent`.
  4. Trigger satisfied (I3) → `ready`.
  5. Due date (I4) before today → `pastdue`.
  6. Otherwise `pending` (not on any card; month grid and strips only).

  Example, today 2026-12-01: a FAT milestone whose FAT anchor is 100% → Ready. An SAT milestone
  triggered by Ship, Ship not done, due 2026-11-20 → Past due. A PO invoice sent 2026-10-17 with
  Net 30 → late from 2026-11-17 → "Sent, not paid — past terms".
- **I2. Has a trigger** (`financialHasTrigger`, **browser**): it has predecessor text or a
  `sync_to_anchor`. If the project's tasks have not loaded, the text is taken at its word.
  Otherwise **every** comma-separated reference must resolve to a task on that project (I5), or
  the synced anchor must exist. "Major Commercials" from the default seed has no trigger, so it
  sits in No trigger until a PM wires it.
- **I3. Trigger satisfied** (in `invoiceStatus`): with predecessors, **every** referenced task
  must be satisfied: a milestone task (`is_milestone` or duration 0) at 100%, a task with duration
  as soon as it is **started** (progress > 0). With only `sync_to_anchor`, the anchor at 100%.
  Example: MC triggered by "Mech Release 1" (a 5-day task) at 10% → Ready.
- **I4. Due date** (`financialDueDate`, app.js, **browser**): the predecessor trigger's date (I5),
  else the synced anchor's live `end_date` (or `start_date`), else the stored `due_date`.
- **I5. Trigger syntax and date** (`resolveFinancialTrigger`, app.js; a copy in `portalCalc.js`).
  `<ref>[FS|SS|FF|SF][±N[d|w]]`; FS is the default; `w` = 5 business days. `<ref>` is an anchor
  alias (`PO`, `Receipt of PO`, `Receipt`, `Power-Up`/`Power Up`/`Powerup`/`PU`/`Machine
  Power-Up`, `FAT`, `Ship`/`Ship Machine`, `SAT`, case-insensitive), a task id `#482`, or a legacy
  bare line number. FS/FF read the target's end, SS/SF its start; the shift is lag + 1 for FS,
  lag otherwise, in Monday–Friday days (`addBusinessDaysClient`). Example: "FAT +1w" with FAT
  ending Friday 2026-03-06 → 6 business days → Monday 2026-03-16. "Ship" with Ship ending Friday
  2026-06-12 → Monday 2026-06-15. Note: unlike task predecessors, FF here shifts from the end
  without the +1, and SF/SS both read the start.
- **I6. Stored trigger format** (`finPredParse` / `finPredDisplay` / the self-heal in
  `loadFinancialsForProject`, **browser**): the editor shows line numbers but stores `#<taskId>`
  upper-cased (`"#7FF +2W"`). A legacy bare line number is rewritten to `#id` (one PUT per row)
  the next time that project's milestones load **while it is the active project**, and only if the
  line maps to a task on that same project.
- **I7. Base machine** (`finBaseMachine`, portalCalc.js): a milestone with no `machine` belongs to
  the machine literally named `M1`, else the first machine in natural sort order. Used to pick
  the synced anchor on multi-machine jobs (`financialAnchorTaskForMoney`).

**Money**

- **M1. Dollars** (`milestoneAmounts`, portalCalc.js, run on the **server** in
  `attachMilestoneMoney`). Per project, over its non-archived rows:
  - A typed `amount > 0` wins → `kind 'exact'`.
  - No sales price (`projects.contract_value`) or no percent → `null`.
  - "Job-level" rows (name matches `receipt of po` or `major commercials`, or
    `sync_to_anchor = 'receipt_of_po'`): only the first row with a given (name, percent) counts;
    repeats → `kind 'dup'`, amount 0.
  - `stored` = sum of percents of the counted, untyped rows. If machines > 1 **and** stored >
    100.5, every non-job-level row is divided by the machine count → `kind 'split'` (shown with
    "~"). Otherwise percent × price → `'calc'`.

  Example (made-up price $1,000,000, two machines): PO 30% $300,000; MC 40% $400,000; FAT M1 20%
  ~$100,000; SAT M1 10% ~$50,000; FAT M2 ~$100,000; SAT M2 ~$50,000. Stored = 130 > 100.5, so FAT
  and SAT split; the six add up to $1,000,000. With one set of four (stored 100) on a job sold as
  four, nothing is split.
- **M2. Machine count** (`attachMilestoneMoney` + `qtyFromName`): the largest of (distinct
  machines on its milestone rows, distinct machines on its tasks, the quantity in the project
  name). Name rule: `qty[:\s]*(?\s*N` with 2 ≤ N ≤ 20, ignoring ranges. "Cell QTY (4)" → 4;
  "QTY (4 - 2)" → 0; "Inserts (Qty 100)" → 0.
- **M3. Who sees dollars** (`canSeeMoney`, lib/moneyAccess.js, **server**). Share link or
  customer portal → no. Sign-in off → yes (so the local rig always shows dollars). Otherwise yes
  only when the signed-in user's `users.reports_user_id` points to a Reports `User` with role
  `ELT` and active. Any failure is no. Cached 60 s per user. Without it the server blanks
  `amount` and `money_amount`, sets `money_kind = 'hidden'` (keeping `'dup'`), and **ignores**
  `amount` on POST and PUT (`hideMoney`).
- **M4. Grid money mode** (**browser**): if any loaded row is `'hidden'`, the grid is percent
  only: no mode switch, no Job total / Left to invoice, cell summary = summed percent of the
  cell's events, footer = event counts. ELT in "% Share" sees event counts in the summary and the
  percent on each event line; "Both" shows both.
- **M5. "no $" flag** (**browser**): a job is priceless when any non-dup row with a percent has a
  null amount. Its cells, Job total and Left to invoice show "—".
- **M6. Orphan archive** (`archiveOrphanedMilestones`, **server**, on every
  `GET /api/financials?project=` and `POST /api/financials/reconcile`, and once at boot in
  `db.js`): rows that name a machine, where that (project, machine) has no tasks, in a project that
  has tasks, get `archived_at = NOW(), archived_reason = 'orphan-machine'`. Machine delete
  (`routes/projects.js`) archives with `'machine-deleted:<machine>'`. Archived rows are left out of
  every read unless `include_archived=1`; nothing in the UI asks for them.

**Seeding** (how milestones first appear)

- **S1. Default seed** (`POST /api/financials/seed`, called from `loadFinancialsForProject` when a
  project's list is empty, at most once per project per page load): if the project has no rows and
  the `(project, '')` claim can be inserted into `project_financials_seed`, insert
  `default_financial_milestones` with `sort_order` 0..n. Default: Receipt of PO 30% (trigger `PO`),
  Major Commercials 40% (none), Acceptance at SDC (FAT) 20% (`FAT`), Acceptance at Customer (SAT)
  10% (`Ship`).
- **S2. Claim** (`POST /api/financials/claim-seed`): `INSERT IGNORE` of `(project, machine)`;
  first caller with no rows in that scope gets `allowed: true`; anyone later, or a scope that
  already has rows, gets `false`. So a milestone set a user emptied is never re-created. Boot
  backfills a claim for every scope that already has rows.
- **S3. From the Project Release** (`_seedFinancialsFromRelease`, Project Release panel, not this
  tab): if the project has no rows and the claim succeeds, one row per parsed release milestone
  (label, percent, `sync_to_anchor` from the label).
- **S4. Extra machines** (`_seedMachineFinancials`): machine 2+ gets a copy of the base machine's
  names and percents, with blank triggers and dates, once (claim per machine).
- **S5. Change quotes** (Project Release panel): a "→ milestone" button creates
  "`<CQ#> — <desc>`" with the typed amount, no percent, due on the approval date.
- **S6. Copy and clean-up elsewhere:** duplicating a schedule copies its milestones; rename
  moves them and their claims; delete and "replace" import delete them and their claims; deleting a
  task strips `#<id>` from every milestone trigger in the same transaction.

**Page scope and grouping**

- **P1. Projects in scope** (`_deptSelectedProjects`, **browser**): see section 2a. "Inactive"
  comes from Reports via `GET /api/planner/jobs` (job number from `projects.job_number`, else the
  leading digits of the name); a job Reports does not know stays in.
- **P2. Completed Jobs** (**browser**): a project whose loaded rows are non-empty and **all**
  `paid` leaves the picker, the cards, the grid and the strips, and is listed under Completed Jobs.
- **P3. PM** = `settings.project_leads[project].pm` (a name).
- **P4. Month grid window** (**browser**): rows with a `due_date` (after the client override in
  I8), minus `'dup'`. First month = From, else the earliest month of an **unpaid** event if that is
  before this month, else this month. Last month = To, else the latest event month. At most 60
  months. Example, today 2026-12-01, earliest unpaid event in Sep 2026, latest in Jun 2027 → Sep
  2026 to Jun 2027, scrolled to Dec.
- **I8. The grid's date** (`loadFinancialsForProject`, **browser**): after each load, a row whose
  predecessor trigger resolves has its in-memory `due_date` replaced by the trigger date. Rows
  driven only by `sync_to_anchor` keep their stored `due_date`. Rows with no date are left off the
  grid (the cards still list them).
- **I9. Strip abbreviation** (`_pdashFinAbbrev`): name or trigger → PO / MC / FAT / SAT
  (`/\bpo\b|receipt of po|down payment/`, `/major commercial|mid payment|\bmc\b/`,
  `/\bfat\b|acceptance at sdc/`, `/\bsat\b|acceptance at customer/` or a trigger starting "ship");
  anything else gets the first 4 letters and is **left off** the strip.
- **I10. Strip anchor state** (**browser**): done = progress ≥ 100; shown date = `completed_on`
  when done, else `start_date || end_date`; overdue = not done and that date before today;
  slip = shown date − baseline end (or start) in calendar days, shown in weeks rounded to the
  nearest half, minimum 0.5W (`_pdashDaysToWeeks`).
- **I11. Two "todays"**: cards and Sent / Paid stamps use the UTC date (`todayISO`); the grid and
  strips use the browser's local midnight. Between 7 pm and midnight Eastern they disagree.
- **I12. Anchor ↔ milestone sync: retired.** Rev 13.1 made the schedule anchor ✓ and the
  milestone's checkbox mirror each other (`syncFinancialsFromAnchor`,
  `syncAnchorFromFinancial`, writing `paid`). Neither function has a caller at Rev 13.40, and the
  editor says "Invoicing lifecycle owns sent/paid now — no anchor mirroring" (~25,501). Today the
  link is one-way and read-only: ticking the anchor done makes the milestone **Ready** (I3);
  ticking Sent or Paid never changes the schedule. The module must not revive the mirror.

## 5. Data

- **Reads**
  - `GET /api/financials?project=<name>` once per selected project on first render (lazy, all in
    parallel; one redraw when the last lands), and again after every card action for that project.
    Response: every `project_financials` column plus `money_amount` and `money_kind`.
  - `GET /api/tasks` (already in memory) for triggers, anchors, machines; the page redraws after
    every task load (`loadTasks`).
  - `GET /api/settings`: `project_leads`, `default_financial_milestones` (server side, seed).
  - `team_members` (in memory) for the PM roster on the No trigger card.
  - `GET /api/planner/jobs` once per boot (Reports job statuses).
  - Server: `projects.contract_value` (never sent to the browser), task machine counts.
- **Writes:** `PUT /api/financials/:id` (`sent`, `sent_at`, `invoice_no`, `paid`, `paid_at`,
  `terms_days`, and the trigger self-heal's `predecessors`); `POST /api/financials/seed`; the
  archive `UPDATE` inside the GET. Writable fields: `FIN_FIELDS` in `routes/financials.js`
  (`name, percent, amount, due_date, paid, predecessors, sync_to_anchor, sort_order, machine,
  sent, sent_at, paid_at, terms_days, invoice_no, archived_at, archived_reason`); `invoice_no` is
  trimmed to 64 characters.
- **Table** `project_financials`: `id`, `project` (name), `name`, `percent` DOUBLE, `amount`
  DOUBLE, `due_date` VARCHAR(32), `paid` 0/1, `predecessors` TEXT, `sync_to_anchor`, `sort_order`
  DOUBLE, `created_at`, `machine` VARCHAR(32), `sent` 0/1, `sent_at`, `paid_at` (both
  `YYYY-MM-DD` strings), `terms_days` INT (NULL = 30), `invoice_no` VARCHAR(64), `archived_at`
  DATETIME, `archived_reason`. `project_financials_seed`: `(project, machine)` UNIQUE,
  `claimed_at`. **No `updated_at`, no `version`, no history:** sent / paid changes are not audited.
- **Live updates:** none. The financial routes emit no socket event, and `state.financials` is
  never cleared, so another person's Sent or Paid tick is not seen until a reload or until this
  browser happens to re-read that project. Task saves (`tasks:updated`) do redraw the page, so
  Ready / Past due follow the schedule live.
- **Joins by name:** `project_financials.project` = project name; `machine` = the task machine
  name; PM = a name in `settings.project_leads`; No-trigger PM roster = `team_members.name`.
  Reports status joins by job number.

## 6. Who sees what

- **Viewer:** sees the whole page and every control. Every write is refused by the server
  (`requireRole('editor')`), so a tick fails with a toast. The automatic seed POST also fails
  for a viewer and sets `state._financialsApiBroken` (section 10). No client-side role gate.
- **Editor / admin:** same page, writes work. No admin-only part.
- **Dollars:** ELT only, enforced on the server (rule M3). Non-ELT editors cannot set or change
  `amount`. On the cards only the **typed** amount is ever shown, so for everyone but the ELT a
  change-quote milestone (amount, no percent) shows an empty Amt.
- **Customers:** share links and portal sessions may call `GET /api/financials` (in
  `SHARE_GET_PATHS` / `CUSTOMER_GET_PATHS`), scoped to their project(s) server-side, always without
  dollars. The portal's Money section uses `portalMoney` (status paid / invoiced / upcoming), not
  this tab. The Invoicing page itself is not reachable from the portal.
- Module: `scheduler:view` to see, `scheduler:edit` to tick, `scheduler:money` for dollars
  (SPEC section 6). The amounts must be blanked by the service, not by the page.

## 7. Links to other tabs and screens

- **Out:** every project name (cards, grid, strips, Completed Jobs) opens that project's Schedule.
  Nothing links to the Project Release panel, where triggers are fixed, even though Past due and
  No trigger both say the fix is there.
- **In:** sidebar "Invoicing" button; the pinned **Invoicing** tab beside Departments in the
  project tab strip (`.project-tab.is-inv`, ~14,712).
- **Shared data with:** the Project Release panel and the standalone "Financial milestones"
  modal (both edit the same rows with `mountFinancialsEditor` / `openFinancialsModal`: %,
  Description, Trigger, Date; delete warns harder when `paid` is set); the Schedule's "$
  Financial" Gantt overlay (`drawFinancialOverlay`); the toolbar Financials button's "needs
  attention" state (`refreshFinancialsButtonState`); the customer portal's Money grid. (The
  read-only AI tool server, `mcp/sdc-db-server.mjs`, does not read milestones.) The Departments
  tab used to host the strips and calendar; it no longer does.

## 8. Reuse candidates

| Pattern | Also on | Existing Reports piece |
| --- | --- | --- |
| **Milestone money and status engine**: `milestoneAmounts`, `qtyFromName`, `invoiceStatus`, `financialHasTrigger`, `financialDueDate`, `resolveFinancialTrigger`, `finBaseMachine` | Project Release panel, Gantt $ overlay, customer portal, Projects (contract value) | Goes in `service/engine/financials.ts` (SPEC section 3). Trigger parsing should share `service/engine/predecessors.ts` and `business-days.ts`, but note the FS/FF difference in I5 |
| Money gate: blank amounts server-side, refuse writes | every money view | `current-actor.ts` `canSeeMoney` (already built on `scheduler:money`); `lib/cash-flow-access.ts` is the same idea for Cash Flow |
| Status card board: tinted cards, count, collapsible, grouped sub-lists, row with a checkbox action | Service Log, Shop Parts, Vendor POs (inferred) | `components/ui/ListCard.tsx` (`ListCard`, `ListCardGrid`), `ui/StatusBadge.tsx`, `ui/EmptyState.tsx` |
| Month grid: one row per job, one column per month, expandable cells, sticky header and totals row, drag to pan, search-and-scroll | Key Dates (projects.md), Departments | `components/DragScroll.tsx` (drag pan); `CashFlowLeftToInvoiceSplit.tsx` and `CashFlowClient.tsx` (jobs × months money tables, no expandable cells) |
| Month range From / To + Clear | Paid in full, Departments | `components/MonthYearSelect.tsx` (one month), `LeftToInvoiceCutoffPicker.tsx` |
| Two- or three-way switch ($ / % / Both) | Departments, Projects | `components/ui/Segmented.tsx` |
| Multi-select project picker with Select all / Clear | Departments | none exact (see projects.md section 8) |
| Prompt for a value before an action (invoice number) | many | no prompt component; `components/ConfirmSubmit.tsx` confirms only. A small dialog with one input is needed |
| Key-milestone strip (six anchors at fixed positions plus $ markers, baseline chips) | Projects, Execution Summary (inferred) | none; `modules/tracker/components/DueDateTimeline.tsx` is the closest |
| Toasts on failure | everywhere | `components/ui/Toast.tsx` |
| Open schedule from a name | every tab | the shared "open schedule" action (projects.md) |

## 9. Overlap with Reports today

- **Customer invoicing in Total ETO.** Reports' Cash Flow (`lib/cash-flow-totaleto.ts`
  `fetchArForecastRows`, `lib/cash-flow-drill.ts`) already reads `tblARSalesTerms`: each job's
  sales-term payment schedule, whether each term has been invoiced (`ARTReleased`), and the real
  invoice's number, date, due date and amount. That is the system of record for what this tab
  tracks by hand (Sent, invoice number, Net terms; and the dollars). It is ELT-only
  (`cash-flow:view`). The module should **not** replace the tab with it while both apps run (the
  old app's users tick Sent here, and Reports has no "ready to invoice from the schedule"), but a
  read-only "Total ETO says invoiced on …, invoice #…" beside each milestone, or a mismatch flag,
  is the obvious later step. Owner's call (section 12).
- **"Left to invoice" means two different things.** Here it is customer billing not yet paid
  (receivable). In Reports (`lib/left-to-invoice.ts`, Monthly ETC, Cash Flow's "Left to Invoice
  Split") it is supplier purchase orders not yet invoiced to SDC (payable). Rename one in the
  module (for example "Left to bill" or "Not yet paid") so the two never sit side by side with the
  same label.
- **Project Release.** Reports stores the parsed release with its milestone list
  (`ProjectRelease.milestones` JSON, `components/ProjectReleasePanel.tsx`), the same source the
  old app seeds from (S3). When the module ports seeding, it can read the release from Reports
  instead of the old app's `project_quote:<name>` setting.
- **Job status.** The "inactive jobs drop out" rule already reads Reports' job status over HTTP;
  in the module it is an in-process read of `Job`.
- **Sales price.** `projects.contract_value` lives only in the Scheduler. Reports' job contract
  figures come from Total ETO. Not merged; noted for stage 5.
- Nothing in Reports shows the per-milestone status (ready / sent / paid) or the key-milestone
  strips today.

## 10. Quirks and bugs

| What | Where | Keep while both apps run, or fix? |
| --- | --- | --- |
| A GET writes: every per-project read archives orphan-machine rows, even from a share link | `GET /api/financials`, `archiveOrphanedMilestones` | Keep (the old app relies on it); the module's read should call the same archive, or leave it to the old app |
| Opening the page seeds default milestones into every selected project that has none and no claim (on the local rig, every seeded job without milestones) | `loadFinancialsForProject` → `POST /seed` | Keep the rule; the module must not seed on a read path; seed on an explicit action. Watch for it on the side-by-side rig |
| A viewer opening the page triggers a refused seed POST, which sets `state._financialsApiBroken`, so the Project Release editor then says "the server needs to be restarted" | `api.financials.seed` | Fix |
| No way to undo Paid: the `data-inv-unpay` handler has no button, and the editors have no paid column | `renderInvoiceBuckets` | Fix (an "Undo paid" for editors) |
| Anchor ↔ milestone mirror is dead code; release note 13.1 still describes it | `syncFinancialsFromAnchor`, `syncAnchorFromFinancial` | Do not port. Keep the old behaviour (no mirror) |
| A no-trigger milestone that is paid stays under No trigger forever and never reaches Paid in full | `invoiceStatus` order | Keep (deliberate in the code comments); confirm with the owner |
| Paid in full never shows a fully paid job's payments, because fully paid jobs are removed from scope before the cards are built | P2 | Fix (or say so on the card) |
| The month grid dates sync-only milestones by the stored `due_date`, the cards by the live anchor date, so the two can disagree | I4 vs I8 | Fix in the module (one due-date function) after parity is shown |
| The portal's due date also guesses from the name (`finAnchorFromName`); the staff app does not, so a portal date can exist where Invoicing shows "—" | `portalCalc.financialDueDate` vs app.js | Fix (one function) |
| Alias triggers (`FAT`, `Ship`) pick the first such anchor on the project, ignoring the milestone's machine (inferred from the code) | `resolveFinancialTrigger` | Keep; flag on multi-machine jobs |
| Dup marking runs only when the job has a sales price; with no price, repeated PO / MC rows are not marked and a non-ELT percent sum counts them twice | `milestoneAmounts` | Fix |
| Cards show only typed amounts; computed dollars appear only on the grid | `itemHtml` `fmtAmt` | Ask (ELT may want dollars on the cards) |
| A non-ELT editor creating a change-quote milestone loses its amount (server drops it), leaving a row with no percent and no amount | `POST /api/financials` | Keep the rule; the module should tell the person why |
| Sent / paid dates and the past-terms check use the UTC date; the grid uses local time | I11 | Keep (same as `completed_on`, SPEC section 13) |
| Net terms: 0 or blank silently becomes 30 | `invoiceTermsDays` | Keep |
| No history for sent / paid / invoice number changes; no `version` check, last write wins | `routes/financials.js` | Keep while both run; add history in the module's own log |
| No live refresh of milestones between browsers | section 5 | Fix in the module (emit a change signal; the old app has no `financials` event) |
| ± Variance sits in the Financial Milestones heading but changes the Key Milestones strips | `renderDeptProjectRollup` | Fix (move it) |
| Strip $ circles and the grid use only PO / MC / FAT / SAT; any other milestone (change quotes) is absent from the strip | I9 | Keep |
| Raw `<input type="month">`, raw number input and raw checkboxes, against the old app's own UX rule | filters, Sent card | Fix (use Reports components) |
| `renderDashboard` (~760 lines) is unreachable | app.js ~11,230 | Do not port |
| Comments disagree with code (Paid in full "also lists no-trigger rows"; "No 'paid' card") | `CARDS` | Code wins |

## 11. Parity checklist

On the rig, both apps on `sdc_scheduler_dev`. Sign-in is off on 4003, so the old app always shows
dollars; to check the percent-only view, turn sign-in on or compare the module as a non-ELT user
against the rules in section 4. `settings.project_leads` is empty in the seed, so every PM group
reads "No PM assigned" unless leads are set.

- [ ] The picker lists the same jobs as the old app (no templates, no Sales / On Hold / Test, no
  fully paid jobs); "all" when nothing was ever picked.
- [ ] Each seeded milestone lands on the same card in both apps (9001, 9003, 9004, 9006 on the
  seed), with the same count per card.
- [ ] A milestone whose anchor is 100% is on Ready; one whose duration-task trigger is at 1% is on
  Ready; one past its date with the trigger open is on Past due, with no checkbox.
- [ ] Major Commercials with no trigger is on No trigger, under its PM.
- [ ] A reference to a deleted line shows "(no such line)" and puts the row on No trigger.
- [ ] Ticking Sent asks for an invoice number; Cancel leaves it on Ready; saving moves it to Sent
  with today's date and "# n".
- [ ] A sent row past `sent_at` + Net days is under "Sent, not paid — past terms"; changing Net to
  a larger number moves it back to Awaiting payment.
- [ ] ↩ moves a Sent row back to Ready and clears its invoice number.
- [ ] Ticking Paid moves it to Paid in full, newest first; Paid in full's job and month filters
  narrow it.
- [ ] A job with every milestone paid (9006 once its SAT is paid) moves to Completed Jobs and
  leaves the picker.
- [ ] Ready / Past due change when the anchor's % changes in either app, without a reload.
- [ ] Ticking a milestone Sent or Paid does not change the schedule, and ticking the FAT anchor
  done does not tick the milestone (I12).
- [ ] Month grid: same months, same first month (earliest unpaid or this month), scrolled to now;
  same dollars per cell and per month; "~" on split amounts (9003); no repeated PO / MC on a
  multi-machine job; Job total and Left to invoice unchanged by From / To.
- [ ] A job with no sales price shows "—" and "no $".
- [ ] As a non-ELT user: no dollars anywhere, no $ / % / Both, no Job total / Left to invoice,
  cells show summed percent; the API response has no `amount` or `money_amount`.
- [ ] $ / % / Both and the month range are remembered across visits.
- [ ] Search "900" highlights matching rows and Enter steps through them.
- [ ] Key Milestones: same six anchors and four $ markers per job, same states; ± Variance shows
  the same chips ("trending 1.5W late").
- [ ] A viewer can see the page and cannot change anything.
- [ ] A milestone on a deleted machine is gone from every section in both apps.

## 12. Open questions

1. **Total ETO as the source for sent / invoice number / paid.** Total ETO already knows which
   sales terms were invoiced and the invoice number. Should the module show that beside the
   manual ticks (and flag mismatches), and eventually replace the ticks? Who in finance owns the
   answer?
2. **Dollars on the cards.** Should ELT users see the computed dollars on the status cards, not
   only on the grid?
3. **Who may mark Sent / Paid.** Today any editor can. Should it be finance (or `scheduler:money`)
   only?
4. **Undo Paid** and correcting a sent or paid date: add them, and for whom?
5. **Paid no-trigger milestones.** Should a milestone that was paid without a trigger reach Paid
   in full (and let its job reach Completed Jobs), or stay on No trigger as today?
6. **`scheduler:money` vs "role is ELT".** The old app checks the Reports role literally; the
   module uses a permission another role could be granted. Is that intended?
7. **Seeding.** Should the module seed default milestones only from an explicit action (or from
   the Project Release), rather than when a page is opened?
8. **Wording.** Rename "Left to invoice" on this page so it is not confused with Reports' supplier
   "Left to Invoice"?
9. **Fully paid jobs.** Should Paid in full include jobs that have moved to Completed Jobs?
