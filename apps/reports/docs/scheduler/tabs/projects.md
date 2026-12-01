# Projects — discovery

What the old Scheduler's **Projects** tab does today, written so the module can rebuild it without
reading the old code again. Step A of the build (see [../SPEC.md](../SPEC.md) and
[../PARITY.md](../PARITY.md)). One file per tab, all in this shape, so the component plan (step B)
can line them up. Favorites and Recents share most of this page's parts: see
[favorites.md](favorites.md) and [recents.md](recents.md).

- **Old code** (all under `SDC_Scheduler/`):
  - `public/index.html` 25–36 (sidebar button `data-view="projects"`), 247–249 (`#view-projects`).
  - `public/app.js`:
    - ~9,558–9,736: `loadProjectTabs`, `saveProjectTabs`, `toggleFavoriteProject`,
      `recordRecentProject`, `isTemplateProject`, `WORKSPACES`, `wsLabel`, `projectWorkOff`,
      `projectWorkspace`, `setProjectWorkspace`, `_persistWorkspaceToServer`.
    - ~10,019–10,082: `loadPlannerStatuses`, `projectPlannerStatus`, `projectIsInactive`,
      `_deptSelectedProjects`.
    - ~13,397–13,701: `renderProjectsPage` (list, search, customer filter, List / By customer,
      workspace sections, row actions).
    - ~13,703–13,879: `KEYDATES_ANCHORS`, `isControlsMilestone`, `_keyDatesSelected`,
      `_keyDatesRange`, `_fatQuoteRowsFor`, `_fatLateRows`, `fatQuoteChipHtml`,
      `renderProjectsFatLate`.
    - ~13,880–14,137: `renderProjectsKeyDates`.
    - ~15,747–15,869: `showProjectTabMenu` (the right-click menu, shared with the project tab strip).
    - ~16,639–17,040: `showSalesCreateDialog`, `showCreateScheduleDialog` (entry points only here;
      the creation logic is in the drawers / project-level docs).
    - ~34,658–34,789: `_SCROLL_VIEWS`, `_saveScrollPos`, `_restoreScrollPos`, `setView`.
    - ~37,642–37,681: `init` (loads `GET /api/projects` into `state.projectsIndex` and the workspace map).
    - ~38,690–38,715: boot view choice (a fresh browser tab lands on Projects).
  - `public/portalRender.js` 670 `_portalGridHtml`, 850 `_wirePortalGrids` (the FAT grid).
  - `public/realtime-ui.js` 104–111 (`projects_changed`).
  - `public/styles.css` ~269–620 (`.projects-*`), ~12,029 on (`.kd-*`), `.fatlate-*`, `.projects-cust-*`.
  - `routes/projects.js` 453–539 (`GET` and `POST /api/projects`), 570–657 (`PUT` / `DELETE
    /api/projects/:id`, used from this page's right-click menu), 680–689 (`POST /api/projects/ensure`).
  - `lib/backfillProjects.js` (120 lines), called from `server.js` ~488 at boot and
    `lib/cronJobs.js` ~98–110 every 30 minutes.
  - `db.js` 193–203 (`projects` table), 450–479 (added columns), ~820–860 (`ensureJobNumberUnique`).
- **Checked against:** Rev 13.40 (top entry of `public/release-notes.js`, 2026-11-30), on
  2026-12-01. Code read in `SDC-Tools/SDC_Scheduler`; shapes checked with `GET /api/projects`,
  `GET /api/tasks` and `GET /api/planner/jobs` on the local rig (port 4003, sign-in off, six seeded
  projects in `sdc_scheduler_dev`). No browser session was used.
- **Size:** about 1,400 lines of old browser code behind the page itself (list ~305, Key Dates
  ~310, FAT behind the quote ~130, state and workspace helpers ~250, right-click menu ~120, create
  dialog entry points ~400), ~350 lines of CSS, ~240 server lines. Rebuild: **L** (list M, Key
  Dates calendar M, FAT list S).

**This repository is public:** no customer names, people's names, prices or secrets, even if the
old code's comments contain them. Say "a customer", "an engineer".

---

## 1. Purpose

The landing page of the Scheduler: every schedule, sorted into workspaces (Active, Sales, Test, On
Hold, Closed), searchable, with a way to open one, star it, start a new one, or right-click it for
project-level actions. Below the list sit two company-wide views used in the weekly project
meeting: **FAT behind the quote** (jobs whose scheduled FAT is later than the FAT that was sold)
and **Key Dates** (chosen milestones across every active job on one calendar). Used daily by PMs
and leads; a fresh browser tab always opens here.

## 2. What is on screen

Top to bottom, in `#projects-page` (max width 1,480 px), then two full-width siblings.

**Header row.** Title "Projects"; under it "`N` schedules across `M` workspaces" (N = non-template
projects, M = workspaces holding at least one). On the right: **☷ All-projects schedule** (opens
the schedule view with no project filter) and **← SDC Projects Reports** (a link meant to open
Reports' `/quoted` in a new tab; see section 10).

**Toolbar.**

| Control | Default | Notes |
| --- | --- | --- |
| Search box ("Search projects…"), with a magnifier glyph | empty | Case-insensitive substring on the project **name** only. Re-renders the whole page on every keystroke and re-focuses the box. Cleared when leaving the page. |
| Customer dropdown ("All customers" + every distinct `projects.customer` of non-template projects, sorted) | All | Exact match on `projects.customer`. Native `<select>`. Cleared when leaving the page. |
| **List / By customer** segmented switch | List | Remembered per browser in `localStorage.sdcProjectsView`. |

**Workspace sections**, in this order: Active Projects, Sales, Test schedules, On Hold, Closed
(`WORKSPACES`, labels from `wsLabel`). Each is a collapsible block:

- Header button: caret, label, count. Count = non-template projects in that workspace **after**
  search and customer filter.
- Expanded by default: Active only. Expanding or collapsing lasts for the visit (in memory).
- Inside, in order:
  1. **New button**, only in Active, Sales and Test: "+ New from template" when the workspace holds
     a template, else "+ New schedule".
  2. **Templates** sub-block (label "Templates", template rows), hidden while a search or customer
     filter is on.
  3. Project rows, or "No schedules yet — use the "+ New" button to start one.", or "No matches."
     when filtered.

**Project row (List)** — a flex row (not a table), `div role="button"`, left to right:

| Column | Width class | Shows |
| --- | --- | --- |
| Job # | number, fixed 52 px | `projects.job_number`, "—" if none, blank for templates |
| Name | wide text, takes the rest, one line with "…" | project name; templates in blue, semibold |
| Customer | text, fixed 130 px, "…" with full name on hover | `projects.customer`, "—" if none, blank for templates |
| Status | pill in a fixed 140 px cell | Job status from Reports (see rule R6): green "ACTIVE", yellow for anything else, faint "—" when Reports does not know the job. Not shown for templates. |
| OPEN | small button | filled blue when the project is already an open tab this session |
| Star | icon, 26 px | ☆ / ★ favourite toggle |

Row background is tinted when the project is an open tab.

**By customer view.** Each workspace's non-template rows grouped into a card per customer
(heading = customer name and count; "No customer" last), cards in a responsive grid; the same row
inside each card with the Status cell hidden. Templates still list above the cards.

**FAT behind the quote** (`#projects-fatlate`, full width, below the list). Heading "⚠ FAT behind
the quote", sub-line "every job whose scheduled FAT is later than the FAT we sold — furthest behind
first" plus "· still checking `n` quote(s)" while loading. A compact resizable grid sized to its
columns (not the screen):

| Column | Default width | Shows |
| --- | --- | --- |
| Project | 330 px | name, plus " · M2" for a machine |
| Quoted FAT | 104 px | date |
| Scheduled FAT | 118 px | date |
| Behind by | 90 px | "+2w" |
| Quoted from | 128 px | "PO + 16w sold" or "baseline" |

Empty: "Every scheduled FAT is on or ahead of the date we sold." Loading: "Checking the quotes…".

**Key Dates** (`#projects-keydates`, full width, below FAT). Heading "📅 Key Dates", sub-line "pick
the milestones + month range — soonest first · green done · red late". A row of toggle chips: PO,
Mech 1, Panel Ready, Build Start, Power-Up, FAT, Ship, SAT, Controls (Rev 13.34). Then "From
[month] To [month]" (native month inputs). Below, a calendar: a fixed left column of row names
("Project" header, then `project` or `project · M1`), and a horizontally scrolling track with a
two-layer header (year on the first month and each January; month names under it), month grid
lines, a "Today" line, and one diamond per milestone labelled `<short name> · MM/DD` (Controls
diamonds use the milestone's own name, cut to 24 characters). Diamonds that would overlap stack into
lanes; a row with lanes grows taller. Diamond colour: green complete, red late, blue upcoming. Hover
text: `<name> · <date> · Complete|LATE|Upcoming`. Empty: "No milestones of the selected type in
this month range."

**Remembered between visits:**

| What | Where |
| --- | --- |
| List / By customer | `localStorage.sdcProjectsView` |
| Key Dates chips | `localStorage.sdcKeyDatesAnchors` (JSON array; default `["mech_release_1"]`) |
| Key Dates range | `localStorage.sdcKeyDatesFrom`, `sdcKeyDatesTo` (`YYYY-MM`; default this month to two months on) |
| Page scroll position | `localStorage.sdcScroll_projects` |
| Last view (so F5 returns here) | `localStorage.sdcActiveView` |
| Workspace per project (cache of the server value) | `localStorage.sdcProjectWorkspaces` |
| Templates (cache plus local marks) | `localStorage.sdcTemplateProjects` |
| Favourites, recents | `localStorage.sdcFavoriteProjects`, `sdcRecentProjects` |
| Open tabs, active project | `sessionStorage.sdcOpenProjects`, `sdcActiveProject` |
| Section expanded state | written to `localStorage.sdcProjectsExpanded` but never read back: every visit starts with only Active open |

**Loading.** There is no spinner. The list renders from whatever has loaded: `state.projectsIndex`
from `init()` and the task list from `loadTasks()`. It re-renders once the tasks first arrive and
again when Reports' statuses arrive.

## 3. Actions

| Action | How | Effect | Endpoint | Tables / settings written | Role needed |
| --- | --- | --- | --- | --- | --- |
| Open a schedule | Click a row anywhere, or OPEN | Adds to open tabs, leaves My work and list modes, sets active project and workspace, records a recent, shows the Schedule view (fitted to the job) | none | `sessionStorage` tabs, `localStorage` recents | any |
| Star / unstar | Click ☆ / ★ | Toggles the favourite (new stars go to the top); page re-renders | none | `localStorage.sdcFavoriteProjects` | any (browser only) |
| Search | Type | Filters rows live | none | none | any |
| Filter by customer | Dropdown | Filters rows | none | none | any |
| List / By customer | Switch | Re-lays the sections | none | `localStorage.sdcProjectsView` | any |
| Expand / collapse a workspace | Click header | Toggles for this visit | none | (write-only localStorage key) | any |
| New schedule (Active, Test) | "+ New …" | Opens `showCreateScheduleDialog(ws)`: name, start from A template / Another schedule / A Projects Report / Blank, or import Smartsheet `.xlsx` (one or many). Template list is scoped to this workspace. | see below | see below | editor (server) |
| New schedule (Sales) | "+ New …" in Sales | Opens `showSalesCreateDialog(template)`: name and "Copy from" (the Sales template, then other Sales schedules). Falls back to the full dialog when there is nothing to copy. After the copy, shifts the whole schedule so Receipt of PO is the Monday after next. Sets workspace Sales. | `PUT /api/tasks/:id` per task, plus the duplicate's writes | `tasks`, `projects.workspace` | editor |
| Create from a Reports job | Full dialog, "A Projects Report" | Lists Reports' active jobs (`GET /api/planner/jobs?status=Active`, label `jobId — jobName`, "(non-billable)" when so). Picking one fills the name `<jobId>_<jobName>` if blank. Create posts `{from_planner_job, name}`; the server snapshots job number, billable, PO start, estimated start, complete date, and writes the quoted hours into `project_quote:<name>`. The browser then clones `SDC_StandardProject_Template` into it (or, if that template is not loaded, just adds the anchor spine). Errors stay inline in the dialog. | `POST /api/projects` | `projects` row; `settings.project_quote:<name>` | editor |
| Create from template / another schedule / blank | Full dialog | Clone via `duplicateProject` (assignees who are real people blanked, placeholders kept), or blank with anchor spine via `ensureAnchorsForProject`; then workspace set to the section's and the schedule opens. The projects row is created only as a side effect of setting the workspace (`setProjectWorkspace` → `_persistWorkspaceToServer` posts `{name, workspace}` when no row exists); otherwise the 30-minute backfill registers it if the name starts with a job number | task creates (`api.create`), financial clone (`api.financials.*`), then `POST /api/projects` + `PUT /api/projects/:id` | `tasks`, `project_financials`, `projects` | editor |
| Import Smartsheet | Full dialog, file picker | One file: preview, section-review dialog, import. Several: each file becomes a schedule named after the file. | `POST /api/import/smartsheet` | `tasks`, `team_members` (new people) | editor |
| Right-click a row | Context menu (`showProjectTabMenu`) | Add another machine; Rename; Duplicate; Merge another project into this; Mark / Unmark as template; Promote (Sales only); Move to `<each other workspace>`; Customer; PM / Debug lead; Customer export; Project Release; Communication Plan; Copy / Revoke live customer link; Close tab; Delete project (not for templates) | various (`PUT/DELETE /api/projects/:id`, share-link, settings) | various | editor (server) |
| Move to a workspace | Right-click → "📁 Move to …" | Toast "`<name>` moved to `<label>`"; re-renders | `PUT /api/projects/:id {workspace}`; `POST /api/projects` first if there is no row | `projects.workspace`; `localStorage.sdcProjectWorkspaces` | editor |
| Open the All-projects schedule | Button | Leaves My work and personal mode; opens the Schedule with no project (every task in the company) | none | session tabs | any |
| Open SDC Projects Reports | Link | Intended: Reports `/quoted` in a new tab (broken, see section 10) | none | none | any |
| Open a job from FAT behind the quote | Click a grid row | Opens that schedule (adds tab, leaves My work). Does **not** record a recent or set the workspace. | none | session tabs | any |
| Resize FAT columns | Drag a header edge | Box grows with the columns | none | none (inferred: for the visit) | any |
| Pick Key Dates milestones | Click a chip | Toggles; at least one always stays on | none | `localStorage.sdcKeyDatesAnchors` | any |
| Change Key Dates range | From / To month inputs | Redraws Key Dates and FAT | none | `localStorage.sdcKeyDatesFrom/To` | any |
| Open a job from Key Dates | Click a row name | Opens that schedule; sets workspace. Does **not** record a recent and does not leave My work. | none | session tabs | any |
| Pan Key Dates | Drag on the track | Scrolls sideways (and the page up / down); a drag does not count as a click. The mouse wheel scrolls the page, never the calendar. | none | none | any |

No undo on any of these. Deleting asks for confirmation (`showConfirmDialog`); nothing else here does.

## 4. Rules

Browser rules (`app.js`) unless marked **server**.

- **R1. Which projects are listed** (`renderProjectsPage`). The union of every name in
  `GET /api/projects` and every distinct `tasks.project`, so a projects row with no tasks and a
  task "tab" with no projects row both appear. Example: the rig returns six rows from
  `/api/projects` and the same six names from `/api/tasks`, so six rows show.
- **R2. Workspace of a project** (`projectWorkspace`). The stored value if it is one of
  `Active, Sales, Test, On Hold, Closed`; else guessed from the name: `/\bsales?\b|_sales/i` → Sales,
  `/\bclosed\b|_closed|_archive/i` → Closed; else Active. On boot `init()` copies every row's
  `projects.workspace` into the map, mapping the legacy literal `'default'` (the column default)
  and `''` to Active; an unknown value is skipped and the name guess applies. Example: the seeded
  template has `workspace = 'default'`, so it lists under Active Projects; a task-only name
  `1150_Sales_Cell` with no row lands in Sales.
- **R3. Sort** within a workspace: templates first, then `localeCompare` by name (plain, not
  numeric). Job numbers lead names, so 4-digit jobs sort correctly; `999_x` would sort after
  `1000_x`. By customer: cards by customer name, "No customer" last; rows inside keep the R3 order.
- **R4. What is a template** (`isTemplateProject`): `projects.is_template = 1` (synced at boot),
  or marked on this browser (right-click → Mark as template, stored only in
  `localStorage.sdcTemplateProjects`, never sent to the server), or a name ending `_template`.
- **R5. New buttons**: only Active, Sales and Test. The template offered by the Sales button is
  the workspace's only template, else the first whose name lacks "duplicate".
- **R6. Status chip** (`projectPlannerStatus`). Reports' job list is fetched once per page load
  (`GET /api/planner/jobs`, a proxy to Reports' `/api/integration/jobs`) into a map job → status.
  The job number is `projects.job_number`, else the name's leading 3+ digits. "Active" is green;
  any other known status is yellow; unknown is "—". If Reports is unreachable or not configured,
  every row shows "—" (this is the rig's state: the proxy returns 503). Example: job 1162 with
  status "Complete" in Reports shows a yellow "COMPLETE" pill, and is dropped from Key Dates, FAT
  behind the quote, Departments and Invoicing (`projectIsInactive`).
- **R7. The "work" pool** used by FAT and Key Dates (`_deptSelectedProjects().allProjects`): every
  distinct `tasks.project`, minus templates, minus Sales / On Hold / Test (`projectWorkOff`), minus
  jobs Reports marks non-Active. **Closed is not removed** (see section 10). The Departments picker
  selection (`sdcDashboardProjects`) is ignored here; only `allProjects` is used.
- **R8. Quoted FAT** (`_fatQuoteRowsFor`). For each FAT anchor (`inferredAnchorKey = 'fat'`) with a
  start date: sold weeks = the Project Release's `delivery_weeks` (machine 2 and up: the release's
  `machines[m].delivery_weeks`; base machine falls back to the quote's `sold_delivery_weeks`); the
  base machine is the first machine by numeric sort, or any FAT when the job has fewer than two
  machines. Quoted FAT = Receipt of PO start + round(weeks × 7) **calendar** days; with no sold
  weeks, the FAT's `baseline_start_date`; with neither, the FAT is skipped. Days behind = scheduled
  FAT − quoted FAT in calendar days. Weeks = |days| / 7 rounded to the nearest half, at least 0.5.
  The quote is `GET /api/project/:name/quote` (`settings.project_quote:<name>`).
  Example: PO 2026-11-02, 16 weeks sold → quoted FAT 2027-02-22; scheduled FAT 2027-03-08 → 14 days
  → "+2w", "PO + 16w sold".
- **R9. FAT behind the quote list** (`_fatLateRows`): rows with days > 0 across the R7 pool, sorted
  most days behind first, then by name. A completed FAT that finished late **still lists**
  (the schedule-header chip `fatQuoteChipHtml` treats it as not late). Quotes not yet loaded are
  fetched once, all in parallel, then the list redraws.
- **R10. Key Dates rows** (`renderProjectsKeyDates`). For each project in the R7 pool, each task's
  date is `start_date`, else `end_date`. A task counts if its anchor key (`inferredAnchorKey`) is a
  chosen chip, or, with Controls on, it is a controls milestone (`isControlsMilestone`: a
  milestone, not an anchor, whose `phase_group` is the Controls list or whose `sub_department` is
  controls, or department `engineering` with sub-department `controls`). Only dates whose month
  falls in From..To count. One row per project and machine (`project · M1`); a row with nothing in
  range drops out. Rows sort by their earliest diamond. Done = progress ≥ 100; late = before today
  and not done. Example: with Mech 1 and FAT on, Dec–Feb, a job with Mech Release 1 on 12/14
  (done) and FAT on 02/20 shows one row: a green "Mech 1 · 12/14" and a blue "FAT · 02/20".
- **R11. Build Start** (Key Dates chip, derived, no schedule row): per project and machine, the
  earliest `start_date` of any task whose assignee list (comma separated, **by name**) contains a
  roster member with `discipline = 'build'`. "Done" when that task's progress > 0 (started).
  Label in the hover: `Build Start — <who> starts "<task>"`.
- **R12. Key Dates axis**: exactly the 1st of From to the end of To, no padding; at least 120 px per
  month (so the track scrolls); lanes: a diamond moves to a new lane if it sits within ~115 px of
  the last one in a lane. Today line drawn only inside the window. No check that To ≥ From.
- **R13. Open tab tint**: a row is "open" when its name is in this browser tab's open-project list
  (`sessionStorage`), not the database.
- **R14. Boot lands here** (`init`, ~38,700): a fresh browser tab (no `sessionStorage.sdcBooted`)
  always opens Projects; a reload in the same tab returns to the last view.
- **Server R15. Listing** (`GET /api/projects`): `SELECT * FROM projects ORDER BY name`, with
  `contract_value` removed (`hidePrice`). A customer-portal session sees only its own projects
  (`customerScope`). Read by any signed-in role; listed in `CUSTOMER_GET_PATHS` in `server.js`.
- **Server R16. Create** (`POST /api/projects`, editor): name required (or derived from the
  Reports job); if a row with that name exists it is returned unchanged with status 200; otherwise
  it inserts with `status` (default `active`), `is_template`, `job_number`, `workspace` (default
  `'default'`), the Reports snapshot, and returns 201, then emits `projects_changed`. The Reports
  lookup returns 503 when not configured, 404 for an unknown job.
- **Server R17. Ensure** (`POST /api/projects/ensure`, editor): `INSERT IGNORE` a bare row by name
  and return it. Nothing in the old browser code, the Reports app or the MCP server calls it today
  (searched the whole repository).
- **Server R18. Backfill** (`lib/backfillProjects.js`, at boot and every 30 minutes; skipped when
  Total ETO is not configured): (1) every task name with no projects row and a leading 3+ digit
  number gets a row (`status 'active'`, `workspace 'default'`), linked to that job number only if
  Total ETO knows the job and no other non-template row already holds it; (2) every row with a
  blank job number and a numeric prefix gets linked on the same terms. Collisions are logged and
  left unlinked. Example: a tab named `1101_Line_Test` while `1101_Line` already holds 1101 is
  registered unlinked. `job_number` is unique across non-template rows once duplicates are cleared
  (`db.js` `ensureJobNumberUnique`).

## 5. Data

- **Reads:**
  - `GET /api/projects` once in `init()` (and fresh, by name, before a delete). Fields used here:
    `id`, `name`, `job_number`, `customer`, `workspace`, `is_template`. Shape (rig): `id, name,
    status, is_template, job_number, workspace, created_at, hours_job_id, share_token, billable,
    po_start_date, est_start_date, complete_date, planner_synced_at, po_number, customer,
    customer_manually_edited, customer_synced_at`. DATE columns come back as full ISO timestamps
    (`"2026-11-02T00:00:00.000Z"`).
  - `GET /api/tasks` (the whole table, via `loadTasks`) for the names, anchors, Key Dates and FAT.
  - `GET /api/team` for Build Start (roster `discipline`).
  - `GET /api/planner/jobs` once per page load for statuses; `GET /api/planner/jobs?status=Active`
    when the create dialog's "A Projects Report" segment is opened.
  - `GET /api/project/:name/quote` per work-pool job not yet cached, when FAT or the page opens.
- **Writes:** none from the page itself except through actions (section 3): `POST /api/projects`,
  `PUT /api/projects/:id` (workspace, name), `DELETE /api/projects/:id`, task writes during create.
  Browser storage keys listed in section 2.
- **Live updates:** `projects_changed` (emitted on create, rename, delete) → `loadTasks()` only;
  `GET /api/projects` is not re-read, so another person's new job number, customer or workspace
  does not show until a reload. `loadTasks` and `render()` do **not** redraw the Projects page while
  it is open (only on first task load and when statuses arrive), so a colleague's new schedule
  appears after navigating away and back. Reconnect reloads tasks and settings.
- **Joins by name:** everything. Favourites, recents, open tabs, templates and the workspace map
  are keyed by project name; `tasks.project`, `project_quote:<name>`; Build Start matches assignee
  names to roster names. Job number ↔ Reports status is the only id join (with a name-prefix
  fallback).

## 6. Who sees what

- No client-side role gating on this page: viewers see the New buttons, the right-click menu and
  the move items. The server refuses writes below editor with 403, which the auth wrapper turns into
  a toast. A viewer's "Move to …" changes their own browser's map until the next load, when
  `init()` overwrites it from the server.
- Stars and recents are per browser, so every role, including viewers, can star.
- Money: none shown. `GET /api/projects` strips `contract_value`, but `POST /api/projects` with an
  existing name returns the row **with** `contract_value` (section 10).
- Customer portal and share links: `GET /api/projects` is allowed for them and scoped to the
  customer's projects; the Projects page itself is not part of the portal.

## 7. Links to other tabs and screens

- **Out:** Schedule view (row, OPEN, FAT row, Key Dates name, All-projects button); the create
  dialogs (drawers / project-level doc); the right-click menu's Project Release, Communication Plan,
  Customer export, Promote, Add machine; Reports `/quoted` (link).
- **In:** the sidebar "Projects" icon; a fresh browser tab; `setView('job-hours')` (removed page)
  redirects here; Favorites and Recents point people here when empty.
- **Shared with other tabs:** `showProjectTabMenu` is the same menu as right-clicking a project
  tab; the FAT rule (R8) feeds the schedule header's "Quoted FAT" chip; the R7 pool is Departments'
  and Invoicing's; the Key Dates calendar reuses Invoicing's financial-milestone calendar styling
  (`pdash-fintl-*`).

## 8. Reuse candidates

| Pattern | Also on | Existing Reports piece |
| --- | --- | --- |
| Collapsible grouped list with counts, search box and a filter dropdown | Favorites, Recents (flat version); Departments and Invoicing project pickers; Service Log (inferred) | `components/ui/DataTable.tsx` covers sort, search and widths but not groups; `modules/tracker/components/ProjectList.tsx` is a grouped project list with create; `components/ui/EmptyState.tsx` |
| "Project row" (job #, name, customer, status pill, open, star) | Favorites, Recents | `components/ui/StatusBadge.tsx` for the pill; `components/SchedulerJobLink.tsx` and `lib/scheduler-link.ts` know job ↔ schedule |
| Two-way switch | Departments (Date / Task / Machine), many | `components/ui/Segmented.tsx` |
| Right-click project menu | Project tab strip | `lib/job-cell-menu.ts` `placeContextMenu`, `components/JobCellMenuHost.tsx` |
| Compact resizable grid sized to its columns | Portal grids, Invoicing, risk register | `components/ui/DataTable.tsx` (resize, sort), `components/ColumnResize.tsx` |
| Month-range milestone calendar: year + month header, today line, diamonds in lanes, drag to pan | Invoicing financial-milestones calendar, Departments key-milestone strips | `modules/tracker/components/DueDateTimeline.tsx` (one axis, labels in lanes), `components/open-pos/PoTimeline.tsx` (month/week header, Today line), `components/DragScroll.tsx`, `components/PanZoomCanvas.tsx` |
| Multi-select milestone chips | Departments, Invoicing filters | none exact; `components/ui/PillLinks.tsx` is single-select |
| Month range From / To | Invoicing (Paid in full, calendar) | `components/ProjectsDateFilter.tsx` (date range, Projects grid), `components/MonthYearSelect.tsx` (single month) |
| Create-from-job dialog | Drawers doc | `modules/tracker/components/NewCardDialog.tsx` (pattern), `components/JobSelect.tsx` (job picker) |

**Shared logic to port once:** `projectWorkspace` and `projectWorkOff` (used by over-allocation,
Departments, Invoicing, resource load); `projectPlannerStatus` / `projectIsInactive`; R8 quoted
FAT (also the schedule header chip and summary card); `inferredAnchorKey` and
`isControlsMilestone`.

## 9. Overlap with Reports today

- **Job list and status.** Reports owns `Job` (`jobId`, `jobName`, `status`, `customer`, `type`,
  `billable`) and already lists it at `/jobs` (`src/app/(app)/jobs/page.tsx`) and `/quoted`. The old
  page fetches status through a proxy to Reports' `/api/integration/jobs`; the module should read
  `Job` directly through Prisma, which removes the 503 case. Do not merge the two lists: a schedule
  is not a job (templates, Sales and Test schedules have none).
- **Customer.** The page shows `projects.customer` (synced from the Planner / Total ETO by the old
  app's `lib/customerSync.js`); Reports holds `Job.customer`. Same source, two copies; the module
  could show `Job.customer` for linked jobs, but parity needs `projects.customer`.
- **Create from a Reports job.** Today the old server calls Reports' `/api/integration/jobs/:id`
  for detail and quoted hours. Inside Reports the module reads the same Prisma data in process.
- **Quoted FAT.** Reports' Projects grid has `quotedDeliveryDate` and Weeks to Delivery
  (`lib/delivery-weeks.ts`); the old app uses the Project Release's delivery weeks. Different
  numbers can disagree; keep the old rule for parity and flag it (section 12).
- **Open-in-Scheduler link.** `components/SchedulerJobLink.tsx` deep-links Reports → old app by job
  (`?job=`); the module's Projects page makes the reverse link unnecessary.

## 10. Quirks and bugs

| What | Where | Keep while both apps run, or fix? |
| --- | --- | --- |
| "← SDC Projects Reports" link is `href="${_reportsAppUrl('/quoted')}"`, but `_reportsAppUrl` is `async`, so the href is the text `[object Promise]` (read from code; not clicked in a browser) | `renderProjectsPage`, `_reportsAppUrl` ~38,874 | Fix (and the module needs no such link) |
| `POST /api/projects` with an existing name returns the full row, **including `contract_value`**, to any editor; every other path strips it | `routes/projects.js` ~503 | Fix in the module (strip money); report to the old app |
| Closed jobs are in the Key Dates and FAT behind the quote pool unless Reports marks them inactive (`projectWorkOff` leaves Closed out) | `projectWorkOff`, `_deptSelectedProjects` | Keep for parity; owner to confirm (section 12) |
| A completed FAT that finished late stays in "FAT behind the quote" | `_fatLateRows` | Ask; likely fix |
| Section expanded state is saved to `sdcProjectsExpanded` and never read | `loadProjectTabs`, `renderProjectsPage` | Drop the write |
| Mark as template is local to the browser; the server's `is_template` is never written from here | `toggleTemplate` | Keep while both run (another browser does not see it); decide in stage 3 |
| The right-click "Customer:" item shows the settings override (`project_customer`) first; the page's column and filter show only `projects.customer`, so a customer set there never appears on this page | `projectCustomerName` vs `renderProjectsPage` | Ask which is the truth |
| Search covers the name only (not customer); templates vanish while searching | `workspaceSection` | Keep |
| Every keystroke re-renders the whole page including Key Dates and FAT | search handler | Fix (performance only) |
| Opening from Key Dates or FAT does not record a recent; Key Dates does not leave My work; FAT does not set the workspace | `renderProjectsKeyDates`, `renderProjectsFatLate` | Fix: one "open schedule" action |
| Quoted FAT uses calendar weeks (×7 days); the rest of the app uses business days | `_fatQuoteRowsFor` | Keep (it is the sold calendar date) |
| No check that To is after From in Key Dates | `_keyDatesRange` | Fix gently (swap) |
| Native `<select>`, `<input type="month">` and a bare file input (Smartsheet import) on this page, against the "no raw browser controls" rule | toolbar, Key Dates, create dialog | Fix (use this app's components) |
| Rows are `role="button" tabindex="0"` but Enter does nothing | `renderProjectsPage` | Fix |
| `WS_ACCENT`, `WS_COUNT_*` and `recentLabel` are defined and never used | `renderProjectsPage` | Drop |
| `.is-controls` diamonds have no style of their own, so Controls diamonds look like the spine's | `styles.css` | Keep |
| `POST /api/projects/ensure` has no caller | `routes/projects.js` 680 | Do not port unless a caller appears |
| The "A Projects Report" create clones a template named exactly `SDC_StandardProject_Template`; on the rig (template `DEV_Standard_Template`) it falls back to an empty schedule with the anchor spine | `showCreateScheduleDialog` | Keep; seed a template with that name to test |
| The Projects page does not refresh live while open | `realtime-ui.js`, `render()` | Fix in the module (realtime hub) |

## 11. Parity checklist

On the side-by-side rig (old app on 4003, module on 4006, same seeded data):

- [ ] Same projects listed, including a projects row with no tasks and a task name with no row.
- [ ] Workspace sections in order Active Projects, Sales, Test schedules, On Hold, Closed; only Active open on arrival; a workspace stored as `'default'` lists under Active.
- [ ] Section counts match, and follow the search and customer filter.
- [ ] Templates first under a "Templates" label, hidden while searching or filtering.
- [ ] Row columns: Job #, Name, Customer, Status, OPEN, star; "—" where empty; nothing but the name for templates.
- [ ] Status pill green for Active, yellow for other Reports statuses, "—" when Reports does not know the job.
- [ ] Search matches name substrings case-insensitively; the customer dropdown lists distinct customers of non-template projects.
- [ ] List / By customer toggle remembered across reloads; "No customer" card last.
- [ ] New buttons only in Active, Sales, Test, with "+ New from template" when a template is present.
- [ ] Clicking a row opens the schedule and puts it first in Recents.
- [ ] Star toggles and shows on Favorites immediately.
- [ ] Right-click "Move to Sales" moves the row and survives a reload in both apps.
- [ ] FAT behind the quote: same rows, order, "+Nw" and basis for a seeded job with a late FAT (PO + sold weeks) and one with only a baseline.
- [ ] Key Dates defaults to Mech 1 and this month to two months on; chips and range remembered.
- [ ] Key Dates rows, diamond colours (green done, red late, blue upcoming) and labels match, one row per machine.
- [ ] Controls chip alone shows only controls milestones, labelled by their own names.
- [ ] Build Start shows the first builder-assigned task per machine.
- [ ] Turning off the last chip is refused.
- [ ] Drag pans the calendar; the wheel scrolls the page.
- [ ] A fresh browser tab lands on Projects.

## 12. Open questions

1. Should Closed jobs be in Key Dates and FAT behind the quote (they are today, unless Reports
   marks the job inactive)?
2. Should a late FAT that is already complete stay on "FAT behind the quote"?
3. Favourites, recents, the List / By customer choice and Key Dates picks are per browser. The
   module runs on another origin, so a person's stars will not carry over. Copy them (one-off
   import from the old app's localStorage is not possible server-side), start empty, or move them
   to a per-user setting? See [favorites.md](favorites.md).
4. Template marks made on one browser never reach the server. Should the module write
   `projects.is_template` (affects the old app too)?
5. Which customer is the truth: `projects.customer` (this page) or `settings.project_customer`
   (portal and right-click menu)?
6. Quoted FAT: the Project Release's delivery weeks, or Reports' `quotedDeliveryDate`? They can
   differ.
7. Is `POST /api/projects/ensure` used by anything outside this repository (the desktop shell,
   Calendar, Power Automate)? If not, drop it.
8. Fix the `contract_value` leak in the old app now (it is in production) or only in the module?
