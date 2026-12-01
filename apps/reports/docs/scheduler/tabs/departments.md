# Departments — discovery

What the old Scheduler's **Departments** tab does today, written so the module can rebuild it without
reading the old code again. Step A of the build (see [../SPEC.md](../SPEC.md) and
[../PARITY.md](../PARITY.md)). One file per tab, all in this shape, so the component plan (step B)
can line them up.

- **Old code** (all under `SDC_Scheduler/`, this repository's copy):
  - `public/index.html`: sidebar button `data-view="team"` (~line 56), `#view-team` (~611, the roster
    board), `#dept-panel` inside the Schedule view (~461, the department page's lower half).
  - `public/app.js`:
    - Constants and roster helpers: `TEAM_PASSWORD`, `DISCIPLINES`, `BOARD_HIDDEN_DISCIPLINES`,
      `BOARD_SHOW_ETC_EXTRAS`, `boardVisibleDisciplines`, `membersForDiscipline`,
      `ENGINEERING_DISCIPLINES` / `SHOP_DISCIPLINES` (~440–545); `isPlaceholder`,
      `computeDisciplineCapacity`, `sortMembersForDisplay` (~1340–1410).
    - Department page: `myWorkDept`, `DEPT_VIEWS_EXTRA`, `deptViewInfo`, `altenIds` /
      `setAltenMember`, `deptMembers`, `deptNames`, `personalScopeMatch` (~28678–28725);
      `canChooseWho`, `choosableRoster` (~29427); `PERSONAL_VIEW_ON/OFF` (~29564);
      `routeDepartmentsTab`, `saveDeptScroll` / `restoreDeptScroll`, `routePersonalDept`,
      `routePersonalMode` (~29654–29720); `showAssignCard` (~30018–30060).
    - Grid blocks: `unassignedGroupMode`, `_unassignedGroupOf`, `_personSectionRowsHtml`,
      `personAllocSegments`, `_whoAllocRowHtml`, `_allocColor` (~19092–19215); roll-up by job
      `rollupRepeats`, `_rollupEditTarget` (~2065–2150); group-header click and Assign chip wiring
      (~3640–3690).
    - Gantt drawers: `drawPersonAllocStrips`, `renderAllocCards` (~5129–5280),
      `drawOverAllocSpans` (~6130).
    - Roster board: `openTeamMemberModal` (~30597), `renderTeam` (~30701–31022), `memberPhone` /
      `setMemberPhone`, `LEAD_ROLES`, `leadGroups` (~31070–31150).
    - Load maths: `allocSplits`, `taskAllocSegments`, `_allocAtSeg` (~31190–31245);
      `computeLoadSegments` (~31573); `_deptWindow`, `deptPanelWeeks`, `renderDeptPanel`
      (~31715–31880); `computeOverAllocatedTasks` (~34290); `loadTeam` (~34348).
    - Gate and boot restore: sidebar click handler (~38330–38352), boot restore and `?resview=1`
      (~38655–38720).
    - Exclusion helpers: `isTemplateProject`, `projectWorkOff`, `projectWorkspace` (~9639–9690),
      `loadPlannerStatuses`, `projectIsInactive` (~10025–10052).
    - **Dead:** `renderResources` and its helpers (~32193–33150), `renderTeamFocusBanner`,
      `deptRender*` / donut helpers (~31880–32130).
  - `routes/team.js` (369 lines, all of it): CRUD, reorder, roster pull-sync `syncTeamFromPlanner`,
    `/etc-extras`, `/assign-from-etc`, write-through `writeThroughToEtc`.
  - `lib/plannerClient.js` `getEmployees` (and the unused `setEmployeeDiscipline`).
  - `routes/settings.js` `EDITOR_KEYS`; `db.js` `team_members` (~81–105);
    `public/realtime-ui.js` (`team:updated`).
- **Reports side of the roster link:** `src/app/api/integration/employees/route.ts`,
  `src/lib/sync-scheduler-team.ts`, `src/lib/employee-scheduler-overlay.ts`,
  `src/lib/scheduler-push.ts`, `src/lib/scheduler-db.ts`, `src/lib/team-resolution.ts`,
  `src/lib/paylocity-roster-sync.ts`.
- **Checked against:** Rev 13.40 (top entry of `public/release-notes.js`, 2026-11-30), on
  2026-12-01. Code read; the old app on 4003 queried with GET only (`/api/team`,
  `/api/team/etc-extras`, `/api/settings`, `/api/tasks`, `/api/projects`). **Not checked in a
  browser.**
- **Size:** about 1,700 live lines of `app.js` plus 400 of server code (and ~1,100 dead lines not to
  port). The department page's grid and Gantt are the My work machinery, so that part is counted
  under My work. Rebuild: **L** (roster board M, department page lower half M, allocation engine
  S–M with parity tests, roster sync M because of the Reports side).

**This repository is public:** no customer names, people's names, prices or secrets, even if the
old code's comments contain them. Say "a customer", "an engineer". The gate's password is in the old
code; it is deliberately not repeated here.

---

## 1. Purpose

Department leads and leadership use it to see a department's work across every live job: who is
booked past 100%, who has nothing this week, what is coming due, and which work is still on a
placeholder and needs a person. Behind it sits the **SDC Team roster board**, the directory every
other screen reads names, emails, phones, leads and titles from.

Since Rev 13.17 the tab is two things:

1. **The department page** (what the sidebar icon and the pinned "Departments" tab open). It is the
   My work screen in "department mode": the Schedule view with `state.myWork = true` and
   `_actionsPageState.deptKey` set, plus `#dept-panel` (Workload + Coming due) underneath.
2. **The roster board** (`#view-team`, `renderTeam`), reached by "Team roster →" on the department
   page.

There is no separate personal dashboard here any more: the old Dashboard view was folded into
Departments (v7.6; `setView` still maps `'dashboard'` to `'team'`), and a person's own page is the My
work tab (its own discovery doc).

## 2. What is on screen

### 2a. Department page (`routePersonalDept(key)` → `setView('schedule')` in personal mode)

Top to bottom:

- **The project tab strip** with the pinned **Departments** tab lit (and Invoicing beside it).
- **The schedule** (grid left, Gantt right, the normal Schedule columns from
  `state.layout.columnOrder`), forced to `PERSONAL_VIEW_ON` (flat list, sorted by start, inline
  allocation α on, Hide completed on, ⚠ Overlaps on) and `PERSONAL_VIEW_OFF` (no Δ hours, no bar meta,
  no lag labels, no critical path, no risk / controls / events overlays). `$` and baseline off.
  The page's own settings are saved first (`applyPersonalViewDefaults`) and put back when leaving
  (`restorePersonalViewDefaults`). Rows:
  - One **person block** per member of the department (`_personSectionRowsHtml`), in `deptMembers`
    order: real people first, leads first, then `sort_order`, then name; placeholders last.
    Inactive members are left out (the partner group keeps them). On a multi-discipline view
    (Engineering = mech + controls, Shop = build + wire) a bold department header row comes before
    each discipline's people.
  - Person header: caret, `👤 Name ★`, "N lines". Inside: their open lines, rolled up **one line per
    job** (`rollupRepeats` with `byJob`): "<job> · N tasks", spanning first start to last finish,
    each task painted on the bar. A caret opens the job line; its tasks step in underneath with a
    tree mark and are drawn as dotted outlines.
  - **Allocation row** closing each real person's block (`_whoAllocRowHtml`): "Allocation" and
    "N overlaps · peak P%" or "no overlaps" in grey. On the Gantt this row carries the red band
    (`drawPersonAllocStrips`): one rect per over-100% span, coloured by how far over
    (`_allocColor`: light pink just over 100%, clear red at 150%, dark red at 200%+), dates written
    inside the band when they fit, the percent above it with a dotted tick down.
  - **Overlaps card** (`renderAllocCards`), pinned at the top right of each person's block when they
    have any overlap: name, "N overlaps · peak P%", one row per span (dates + % chip). Clicking a row
    scrolls the chart to that date.
  - **Unassigned block**: the department's placeholder member(s) last, header
    "Unassigned · <placeholder name>", only when it has open lines. Its header carries three pills,
    **Date / Task / Machine** (Rev 13.34; `unassignedGroupMode`, remembered in
    `localStorage.sdcUnassignedGroup`, default Date). Task and Machine add sub-headers with
    "N lines · W W" (sum of `duration_days` ÷ 5, one decimal). Every line in it shows an
    **Assign ›** chip.
- **`#dept-panel`, the lower half** (`renderDeptPanel`), only on a department page and never for the
  partner group:
  - **Bar:** scope buttons `Engineering | Mechanical | Controls ‖ Shop | Builders | Electricians ‖
    Service` (groups in bold; no PM, no back-office buckets), a window select **This week / Next 2
    weeks / Next 4 weeks** (`localStorage.sdcDeptWindowWeeks`, default 1), the window's dates, a
    two-pill **Schedule / Overview** switch (one always stays on; `sdcDeptSchedHidden`,
    `sdcDeptPanelCollapsed`), and **Team roster →**.
  - **Workload card:** subtitle "average allocation this week · **n** over 100% · **n** with
    nothing · **n** unassigned lines". One row per real member, grouped by discipline on group
    views, sorted by load descending then name: name (★ for a lead), a horizontal track scaled to
    150% with a mark at 100% and the overflow drawn red past it, the percent (number), and a note:
    "over", "nothing scheduled", or "nothing scheduled · next starts <date>". Empty: "No one on this
    team yet."
  - **Coming due card:** subtitle "**n** lines due this week · **n** past due". A Past due strip
    (newest first, first 12, "+N more"), then a Monday–Friday calendar, one row per week of the
    window; each day cell shows "Mon <date>" with a count, and an item per line due that day:
    **job number** + task name + assignee, tinted when behind. Today is highlighted; days before the
    window start (earlier this week) are dimmed.
- **Remembered:** last department `localStorage.sdcDeptTabKey` (default `eng`), `sdcActionsDept`
  (written, see §10), grid scroll per department for the visit `sessionStorage.sdcDeptScroll:<key>`,
  roll-up on/off `sdcMyWorkRollup` (default on), the group pill, window, the two show switches,
  `sdcMyWork`, `sdcActiveView`. Folded person / job lines are kept for the visit only.

### 2b. Roster board (`#view-team`, `renderTeam`)

- Header card "SDC Team" with one paragraph of help text.
- A **✉ Contact details** toggle (`localStorage.sdcTeamContact`, default off) that shows each
  person's email and phone lines.
- **One card per visible department** (`boardVisibleDisciplines`: Project Management, Mechanical
  Engineers, Controls Engineers, Builders, Electricians, Service Engineering, Growth / Bus. Dev.;
  hidden: Manufacturing Ops, Operations, Finance, Sales, Executive Leadership). Each card:
  - Coloured header with the department label (`DISCIPLINES[].color/.text`).
  - Capacity line: "**n** people · **h** hrs · **w** wks @ 90%" with a tooltip giving the sum
    (`computeDisciplineCapacity`, §4).
  - Member rows (`renderRow`), real people first: drag grip ⋮⋮, ★ when lead, the **name as an
    editable text input**, the position title (read-only, from Reports), then (when Contact details
    is on) an email input and a phone input with grey placeholders "No email — click to add" /
    "No phone number — click to add", a ☆/★ lead toggle, and a ✎ "Edit details" button.
  - A "Placeholders" stripe below (not draggable), same row markup.
  - "+ Add member".
- **Unassigned / Inactive cards** from the Reports roster exist in code but are switched off
  (`BOARD_SHOW_ETC_EXTRAS = false`). When on: "Unassigned" (active Reports people not on the board,
  draggable bubbles) and "Inactive" (read-only), or one note card "ETC roster not connected — reason".
- **✎ Edit / + Add dialog** (`openTeamMemberModal`): Name, Department (select of the visible
  departments), Specialty / Level (input with a datalist), Role / title (read-only, "from the employee
  report", only when set), Email, Phone, "partner group (contract engineer)" checkbox, "Department
  lead" checkbox, error line, Cancel / Save (or Add).
- No empty or loading state of its own: the cards render from `state.team`; a failed load shows a
  toast "Could not load team: …".

## 3. Actions

| Action | How | Effect | Endpoint | Tables / settings written | Role needed |
| --- | --- | --- | --- | --- | --- |
| Open Departments (sidebar) | Click the sidebar icon | Password prompt once per browser session (§6), then the last department page | none | `sessionStorage.sdcTeamAuth` | client gate only |
| Open Departments (tab strip) | Click the pinned "Departments" tab | Same page, **no prompt** | none | none | none |
| Switch department | Scope button in the panel bar | `routePersonalDept(key)`; remembered | none | `localStorage` | none |
| Change window | Select | Recompute Workload and Coming due | none | `localStorage` | none |
| Hide schedule / overview | Schedule or Overview pill | The other takes the page; one stays on | none | `localStorage` | none |
| Fold a person | Click the person header caret | Hide their rows and bars (visit only) | none | none | none |
| Close a person's open job lines | Click the name pill while any of their job lines are open | Closes only their open job lines; with none open, folds the person (Rev 13.30) | none | none | none |
| Open / close a job line | Caret on the job line | Its tasks step in underneath | none | none | none |
| Edit a task from the page | Inline cell edit on a job line with one task (duration, start, finish, allocation, %, assignee, completed) | Edits that task with the normal task write; a line with several tasks shows a toast "This line is N tasks — edit the one you mean below." (`_rollupEditTarget`) | `PUT /api/tasks/:id` | `tasks`, `task_history` | editor |
| Group unassigned work | Date / Task / Machine pill | Regroup, refit the chart | none | `localStorage` | none |
| Assign unassigned work | Assign › chip, the bar, or right-click → "👤 Assign to someone" | Context card "Assign to…" listing the department's real people (lead marked), plus "→ Open <job>"; picking a name PUTs `assignee` on each target line in turn (a rolled-up group = every line in it), pushes an undo snapshot per line, reloads tasks, toast "'<task>' is <name>'s now." Stops at the first error. | `PUT /api/tasks/:id` | `tasks.assignee` (+ priority queue side effects, `task_history`) | editor |
| Open a person's page | Click a Workload row | `routePersonalMode(id)` (My work for that person) | none | none | none |
| Open a due line | Click a Coming due item | Leave My work, open the job, scroll to the row (`jumpToTask`) | none | none | none |
| Scroll to an overlap | Click a row in an Overlaps card | Scroll the Gantt to the span's start | none | none | none |
| Go to the roster | Team roster → | `setView('team')`, **no prompt** | none | none | none |
| Toggle contact details | ✉ Contact details | Show / hide email and phone | none | `localStorage` | none |
| Rename a person inline | Edit the name input, Enter or blur (Escape reverts) | Renames the roster row and **rewrites `tasks.assignee` for every task with the old name** | `PUT /api/team/:id` `{name}` | `team_members.name`, `tasks.assignee` | editor |
| Edit email inline | Email line, blur / Enter | Save; reload team | `PUT /api/team/:id` `{email}` | `team_members.email` | editor |
| Edit phone inline | Phone line, blur / Enter | Formats and saves the whole phone map | `PUT /api/settings/team_phones` | `settings.team_phones` (`{ "<team_members.id>": "nnn-nnn-nnnn" }`) | editor |
| Set / clear lead | ☆ / ★ button | Toggle `is_lead`; reload | `PUT /api/team/:id` `{is_lead}` | `team_members.is_lead` | editor |
| Reorder | Drag a real person above / below another in the same card | New `sort_order` 0..n for the card's real people; placeholders untouched | `POST /api/team/reorder` `{order:[ids]}` | `team_members.sort_order` | editor |
| Edit details | ✎ → dialog → Save | PUT name, discipline, specialty, is_lead, email; then phone, then the partner-group tick | `PUT /api/team/:id`, `PUT /api/settings/team_phones`, `PUT /api/settings/alten_members` | `team_members`, two settings keys; **write-through** to Reports when discipline changes (§4.7) | editor (the partner tick needs admin, §10) |
| Add member | + Add member → dialog → Add | New row at the end of the card | `POST /api/team` | `team_members` (no `employee_id`) | editor |
| Click a person row | Click anywhere on a row | Sets "focus" (a CSS class only; the timeline it used to filter is gone) | none | none | none |
| Drag a Reports person in (off) | Drag an Unassigned bubble onto a card | Create or repoint the row, link `employee_id`, write through | `POST /api/team/assign-from-etc` | `team_members`, `sdc_etc_planner.Employee.team/active` | editor |
| Force a roster sync | No button; endpoint only | Runs the pull-sync now | `POST /api/team/sync-etc` | `team_members` | editor |
| Delete a person | No button (removed on purpose); endpoint remains | Deletes the row, tasks keep the name | `DELETE /api/team/:id` | `team_members` | editor |

Every roster write except reorder emits `team:updated`; the editing browser then reloads with
`loadTeam()` (team + extras) and re-renders. Undo exists only for the Assign action.

## 4. Rules

Browser-only unless marked **server**. The browser-only ones are the ones most at risk.

### 4.1 What a "real job" is (browser)

A task's project counts as real work unless:

- it is a template: `isTemplateProject(p)` (in the `is_template` list from `/api/projects`, merged
  with this browser's own `localStorage.sdcTemplateProjects`, or the name ends `_template`);
- its workspace is **Sales, On Hold or Test**: `projectWorkOff(p)` (`projects.workspace`, merged
  with `localStorage.sdcProjectWorkspaces`; a name containing "sales" defaults to Sales);
- the Reports job status for its job number is anything but Active: `projectIsInactive(p)`
  (`loadPlannerStatuses` reads `/api/planner/jobs` once per boot; job number from
  `projects.job_number`, else the leading 3+ digits of the name; unknown jobs pass).

**Closed is not in the list.** The "Closed" workspace only drops out through the third rule, so a
Closed job whose Reports status is still Active, or that has no job number, or any job while the
Reports link is down, still counts. Example from the seed: a service work-order line on the Closed
job 9006 (100%, 2026-12-09 → 12-10) counts toward a controls engineer's load. SPEC §7 says Closed is
excluded; it is not.

Which rules apply where differs (see 4.6 for the table).

### 4.2 Over-allocation per line (`computeOverAllocatedTasks`, browser)

Runs after every task load (`loadTasks`) and after a split is saved. For the whole task list:

1. Keep a task when it has an assignee, a start and an end, is not a milestone, the assignee is not a
   placeholder (`/\bplaceholder\b/i`), the project is a real job by **all three** rules in 4.1, it is
   not done (`getEffectiveProgress(t) < 100`, which is plain progress now that backlog is gone), and
   its allocation is above 0 (`allocation` NULL means **90**).
2. Group by assignee name. A person with **one** kept line is skipped.
3. For each **calendar day** (weekends included) from start to end inclusive, add the line's share:
   its allocation, or, for a split line, the share of the split section covering that day
   (`taskAllocSegments` / `_allocAtSeg`, §4.4).
4. For each line, every day whose total is **> 100** is over. Runs of consecutive over days become
   spans `{from, to, peak}`; the line is flagged if it has any.
5. Results: `state.overAllocatedTaskIds` (set of ids) and `_overAllocSpans` (id → spans), read by
   the grid cell, the "Over-allocated" quick filter and `drawOverAllocSpans`.

`drawOverAllocSpans` paints each span on the line's bar (on a rolled-up job line, its tasks' spans),
clipped to the bar, on the **work-day** axis (`workDayOffset`, `addBusinessDays(to, 1)`), fill
`_allocColor(peak)` at 38% opacity; a task inside an opened job line gets a faint dotted version.
Not drawn in customer view.

**Worked example (seed, checked with a script against `/api/tasks`).** The seeded mechanical engineer
has two open 90% lines that overlap: line A 2026-11-12 → 12-09 and line B 2026-10-29 → 12-09. Every
calendar day 11-12 … 12-09 totals 180% (28 days, weekends included). Both lines are flagged with one
span `2026-11-12 → 2026-12-09, peak 180`. Their third line (2027-01-15 → 02-04) is not flagged.
On the chart the span covers the 20 work days of that range.

### 4.3 The Allocation band and Overlaps cards (`personAllocSegments` → `computeLoadSegments`, browser)

Per person: their tasks with dates, not milestones, not template / Sales / On Hold / Test, progress
< 100; allocation NULL → 90, 0 skipped; split shares per day. Summed per **calendar day** from a fixed
Monday epoch (2020-01-06); adjacent days with the same total merge into a segment; segments over 100
are the overlaps; peak is the highest. Differences from 4.2: **inactive Reports jobs are not
excluded**, and a person with a single line can show an overlap if that line is above 100%.
Same seeded engineer: "1 overlap · peak 180%", 11/12 – 12/09.

### 4.4 Split allocation (`settings.alloc_splits`, browser)

`alloc_splits` = `{ "<task id>": [{ days, alloc, pct?, start?: {task, sec} }, …] }`, only when
there are two or more sections. `taskAllocSegments(task)` turns it into
`[{from, to, alloc}]`: sections run in **business days** from the line's start, the last runs to the
finish; a section with a linked start begins where section `sec` of another line begins (up to four
links deep), and the section before it ends the business day before. Any day outside every segment
uses the line's own allocation. Example: a 6-week line at 85% split 2 W @ 100 / 1 W @ 20 / 3 W @ 100
counts 100 for its first 10 business days, 20 for the next 5, then 100. Every load sum on this tab
reads the per-day share this way except the roster card's capacity line (4.8).

### 4.5 Workload (`renderDeptPanel` → `loadOf`, browser)

- **Window** (`_deptWindow`, browser local dates): start = today (a Saturday or Sunday moves to the
  next Monday); end = the Friday of that week, plus 7 days per extra week; `bizDays` = Monday–Friday
  days from start to end inclusive. So "This week" on a Wednesday averages over Wednesday to Friday.
- **Lines:** not milestones, progress < 100, dated, real job by **all three** rules of 4.1, assignee =
  the member's name.
- Per line: if it starts after the window end, skip (but its start is the "next starts" date). If it
  **ended before the window** and is not done, it counts `min(remaining, bizDays) × allocation`, where
  `remaining = max(1, round(business-days(start, end) × (100 − progress) / 100))` (splits ignored
  here). Otherwise, for each split segment overlapping the window, add
  `business-days(overlap) × segment allocation`.
- **Average** = round(sum ÷ `bizDays`). Over = avg > 100; nothing = avg 0.
- **Unassigned count** in the subtitle: open real-job lines on the scope's placeholders that touch the
  window.
- Bar: fill width = min(avg,100)/150; red overflow = min(avg−100, 50)/150, so it caps at 150%.

**Worked example (seed, today Tue 2026-12-01).** Window 12-01 → 12-04, 4 business days. The over-
allocated engineer has two 90% lines covering all four days: (4×90 + 4×90) ÷ 4 = **180%**, "over".
The other mechanical engineer has nothing until 2027-01-15: **0%**, "nothing scheduled · next starts
01/15/27". Overdue case: a 10-business-day 90% line that ended last Friday at 40% has
remaining = 6, so it adds min(6, 4) × 90 = 360, i.e. 90% on its own.

### 4.6 Coming due (browser)

Lines that are not milestones **or are actions** (`is_action`), progress < 100, assignee in the
department's real people, have an end date, real job by all three rules. **Due** = `end_date` inside
the window; **past due** = `end_date` before the window start, newest first. "Behind" tint =
`taskScheduleDelta(t) < 0`. Item label = `jobNumberOf(project)` (leading 3+ digits, else the name up
to the first `_`, 14 characters).

**Where each exclusion applies**

| Calculation | Templates | Sales / On Hold / Test | Reports status ≠ Active | Done lines | Placeholders | Days |
| --- | --- | --- | --- | --- | --- | --- |
| Line red (`computeOverAllocatedTasks`) | out | out | out | out | out | calendar |
| Allocation band, Overlaps card (`personAllocSegments`) | out | out | **in** | out | n/a | calendar |
| Workload (`loadOf`) | out | out | out | out (overdue remainder counted) | out | business |
| Coming due | out | out | out | out | out | n/a |
| Card capacity (`computeDisciplineCapacity`) | out | out | **in** | **in** | out | duration |
| Rows shown on the page (`applyFilters` in My work) | out | out | **in** | hidden by Hide completed | own block | n/a |

### 4.7 Who is in a department, and order (browser)

- `deptScopeDiscs`: `eng` = mech + controls, `shop` = build + wire, otherwise the key itself; the
  partner group = the ids in `settings.alten_members` (active or not).
- `deptMembers`: `team_members` rows in those disciplines with `active ≠ 0`; order placeholders last,
  leads first, `sort_order`, name. The board uses `membersForDiscipline` → `sortMembersForDisplay`
  (same order, no name tiebreak) and the same function feeds the task **assignee dropdown**, so the
  two cannot disagree. `BOARD_MEMBER_ALLOWLIST` (empty) can limit a card to named people.
- Which disciplines a task's assignee dropdown offers (`relevantDisciplinesForTask`):
  engineering rows → mech, controls, service; shop rows → build, wire, service; Finance, Growth,
  Sales, Exec, Ops, Mfg Ops are never offered.
- Placeholder = any name containing the word "placeholder"; it is how "unassigned" is represented.

### 4.8 Card capacity line (`computeDisciplineCapacity`, browser)

`people` = active real members. `hrs` = Σ `duration_days × 8 × clamp(allocation,0,100)/100` (NULL →
90) over every non-milestone task assigned to them on a non-template, non-Sales/On Hold/Test project,
**done or not, past or future**. `wks @ 90%` = hrs ÷ (people × 40 × 0.9), one decimal; hidden when
people = 0. Seed: Mechanical Engineers "2 people · 1,044 hrs · 14.5 wks @ 90%", of which five lines
are already done.

### 4.9 Roster pull-sync with Reports (**server**, `syncTeamFromPlanner`)

Runs 20 s after boot and every 30 minutes when `ETC_PLANNER_URL` and `SCHEDULER_SHARED_TOKEN` are set,
and on `POST /api/team/sync-etc`. No-op otherwise (the dev rig: `etc-extras` answers
`{ ok:false, reason:'ETC Planner not configured' }`).

1. Read Reports' roster `GET /api/integration/employees` → `[{ paylocityId, name, active,
   discipline }]` (`discipline` is Reports' hand-typed **label**, e.g. "Mechanical Engineers").
2. Read `paylocityId → { department, positionTitle }` straight from `sdc_etc_planner.Employee` over
   the shared MySQL login (`etcQuery`), when configured.
3. Read all `team_members`. **Match by name**: `normEtcName` = lower case, accents and punctuation
   stripped, spaces removed, first name mapped through a nickname list (`ETC_NICKNAMES`).
   `employee_id` is **not** used for matching.
4. One candidate per name key: skip names containing "placeholder"; an active row beats an inactive
   one; then one with a department beats one without.
5. Department code: `DEPT_LABEL_TO_CODE[label]` (Project Management → pm, Mechanical Engineers →
   mech, Controls Engineers → controls, Builders → build, Electricians → wire, Service Engineering →
   service, Growth / Business Development → growth). If the label is blank, fall back to
   `DEPARTMENT_TO_CODE[Employee.department]` (exact names only). A label that is set but not mapped
   gives no code.
6. Then, per person:
   - **active and coded, no board row** → INSERT (name, code, `sort_order` = card max + 1, active,
     title = position title). No `employee_id`.
   - **active and coded, row exists** → if the row's discipline is one Reports syncs (the seven codes
     above plus mfgops), set it to Reports' code; set `active = 1`. A row on a Scheduler-only card
     (ops, finance, sales, exec) keeps its card. Copy the position title when Reports has one and it
     differs (a blank title never erases).
   - **inactive in Reports (every row for that name), board row active, discipline in the synced
     seven** → `active = 0`. Never a delete.
   - Absent from the feed, no department, unmapped label, placeholders: untouched.
7. Emit `team:updated` if anything changed; return counts (`created`, `updated`, `deactivated`).

**The ADDITIVE-ONLY rule is no longer the rule.** It was added on 2026-08-31 (commit `be1de222`)
after the first production run switched off most of the board, and lifted on 2026-10-01
(`fef812f7`, "deactivates departed staff") once labels were mapped to codes. Today the sync creates,
moves, reactivates, retitles **and deactivates**. Deactivation is narrowed to people the feed
explicitly lists as inactive, on the seven synced cards. `.claude/docs/domain-employees-teams.md`
and the memory note still say additive-only; both are stale.

### 4.10 Write-through to Reports (**server**, `writeThroughToEtc`)

After `PUT /api/team/:id` changes `discipline` or `active`, and after `assign-from-etc`: if the row
has `employee_id`, the discipline is one of `pm, mech, controls, build, wire, service, mfgops`
(`SHARED_TEAM_DISCIPLINES`) and the shared login is configured, run
`UPDATE sdc_etc_planner.Employee SET team = ?, active = ? WHERE id = ?`. Fire and forget; a failure is
logged only. Note the columns: the pull reads `Employee.discipline` (label), the push writes
`Employee.team` (code) and `Employee.active` (which in Reports means "shown in Reports").
`POST /api/team` (Add member) and the pull's INSERT never set `employee_id`; `assign-from-etc` links
it by `paylocityId`. `scripts/backfill-employee-id.js` did the one-time name link.

### 4.11 Smaller rules

- Server `TEAM_DISCIPLINES` (12 codes) must equal `DISCIPLINES` keys in `app.js`; anything else is
  400 "invalid discipline".
- Name, specialty, email, title are trimmed; empty → NULL (name must be non-empty).
- Phone is stored in `settings.team_phones` keyed by `team_members.id`, formatted by `formatPhone`.
- `sort_order` is a DOUBLE; reorder writes 0..n, inserts take max + 1.
- Lead roles on jobs (`settings.project_leads`, `LEAD_ROLES`) pick from the roster by discipline;
  they store the person's **name**.

## 5. Data

- **Reads**
  - `GET /api/team` → every `team_members` row (`id, name, discipline, active, sort_order, is_lead,
    specialty, created_at, employee_id, email, title`), ordered by discipline, sort_order, name. On
    boot, after any `team:updated` (debounced), after each roster edit. Seed: 14 rows (11 people across
    PM, mech, controls, build and wire, plus 3 placeholders; nobody in Service).
  - `GET /api/team/etc-extras` → `{ ok, unassigned[], inactive[], reason? }` on every `loadTeam`,
    although the cards are off.
  - `GET /api/tasks`, `GET /api/projects` (workspace, `is_template`, `job_number`),
    `GET /api/settings` (`alloc_splits`, `team_phones`, `alten_members`, `project_leads`),
    `GET /api/planner/jobs` once per boot (Reports job statuses).
  - Server: Reports `GET /api/integration/employees` and `sdc_etc_planner.Employee` (paylocityId,
    department, positionTitle) every 30 minutes.
- **Writes:** `team_members` (all columns but `created_at`), `tasks.assignee` (rename, Assign),
  `settings.team_phones`, `settings.alten_members`, `sdc_etc_planner.Employee.team/active`.
  Other writers of `team_members`: the Smartsheet schedule import inserts missing names
  (`routes/projects.js` ~1062).
- **Live updates:** listens to `team:updated`, `tasks:updated`, `settings:updated`
  (`realtime-ui.js`, debounced, skipping the echo of this browser's own edit via
  `_lastLocalEdit`). Emits `team:updated` on create, update, delete, assign-from-etc, and a sync with
  changes; **not** on reorder.
- **Joins by name:** tasks ↔ people (`tasks.assignee` = `team_members.name`), Reports roster ↔ board
  (nickname key), `project_leads` values, comment @mentions (active names), the Employees page's
  overlay in Reports (`fetchSchedulerOverlay`, by `normalizeName`). Only `assign-from-etc` and the
  write-through use ids.

## 6. Who sees what

- **Client-only password gate.** Clicking the sidebar icon asks for a fixed password
  (`TEAM_PASSWORD`, a literal in `app.js` shipped to every browser and in this public repository) via
  `showPasswordDialog`, once per browser session (`sessionStorage.sdcTeamAuth`). The server enforces
  nothing: every endpoint here is open to any signed-in user for reads. Paths that **skip** the
  prompt:
  1. the pinned "Departments" tab in the project tab strip (`routeDepartmentsTab` directly);
  2. "Team roster →" on the department page (`setView('team')`);
  3. `?resview=1` sets the flag itself;
  4. a reload with My work + a department remembered (the department page is view `schedule`, which
     the boot gate does not check); only a saved view of `team` is held back;
  5. the department scope buttons and any `routePersonalDept` call.
  In practice the gate guards only the first sidebar click per session.
- **Writes:** `requireRole('editor')` on every roster write and on `sync-etc`; task edits and Assign go
  through the normal task routes (editor). `alten_members` is **admin-only** (not in `EDITOR_KEYS`),
  `team_phones` is editor. With `AUTH_ENABLED=false` (the rig) every role check passes.
- **Partner session** (the contract-engineer partner's portal login): `GET /api/team` returns only the
  partner's own members (`customerScope`); the department panel is never shown for the partner group.
- **Who may pick whom** on My work (`canChooseWho` / `choosableRoster`): leadership (a hard-coded name
  list `EXEC_TEAM` in `app.js`) anyone; a PM the four execution teams; a lead their own department;
  everyone else only themselves; no sign-in = anyone. The Departments tab itself does **not** apply
  this: any department page opens for anyone who reaches the tab.
- No money on this tab. Hours on the capacity line are visible to all.

## 7. Links to other tabs and screens

- **Out:** a person's My work page (Workload row); a job's schedule scrolled to the line (Coming due
  item, Assign card "→ Open"); the roster board (Team roster →); other department pages (scope
  buttons).
- **In:** the sidebar icon, the pinned Departments tab, `?resview=1` (lands on the roster board), boot
  restore.
- **Reads this tab's data elsewhere:** the task assignee dropdown (`membersForDiscipline`), job leads
  (`leadGroups`), the communication plan and portal "SDC Team" (email, phone, title from the roster),
  My work sign-in (roster email, then name), comment @mentions (active names), Service availability
  (`routes/service.js`), the partner portal (`alten_members`), and Reports' Employees page (lead,
  specialty, sort order overlay) and "Reconcile with Scheduler" on Data Management.

## 8. Reuse candidates

| Pattern | Also on | Existing Reports piece |
| --- | --- | --- |
| **Per-person per-day allocation engine** (calendar-day sum, business-day window average, split shares, exclusion rules) | Schedule Gantt over-allocation bands (stage 1c), My work, job Overlaps card, "Over-allocated" quick filter | None. SPEC's `service/engine/allocation.ts` (not written yet); give it one function per variant in §4.6 and a parity test each |
| Grid + Gantt grouped by person, with roll-up rows and a band row per group | My work | The Schedule grid/Gantt being built in stage 1; tracker `src/modules/tracker/components/Timeline.tsx` for bars |
| Person card board by department, drag to reorder, add / edit | Communication plan pickers read it | `src/components/OrgChart.tsx`, `OrgChartCanvas.tsx`, `EmployeePersonRow.tsx`, `CardStats.tsx`; drag in `src/modules/tracker/components/Board.tsx` |
| Edit-person dialog / drawer | Service tab "Edit details" | `src/components/EmployeeDetailDrawer.tsx` |
| Segmented pills (scope, Date/Task/Machine, Schedule/Overview, window) | Invoicing, Projects, Key Dates | `src/components/ui/Segmented.tsx` |
| Horizontal load meter with a 100% mark | none elsewhere in the old app | nothing exact; `src/components/ui/KpiRow.tsx`, `DonutChart.tsx` for styling |
| Monday–Friday week calendar with items per day | Key Dates, Financial Milestones month grid (Invoicing) | tracker `DueDateTimeline.tsx` (a timeline, not a grid) |
| "Assign to…" context card from a row | Schedule right-click menu | the app's menu components (e.g. `src/components/JobCellMenuHost.tsx`) (inferred fit) |
| Save-on-blur inline text cell | Schedule grid, Notes | none shared yet |
| Remembered per-browser view choices | every tab | existing localStorage helpers in Reports' views menus |

## 9. Overlap with Reports today

- **Roster.** Reports' `Employee` (Employees page, Org chart) is the master: names, active, position
  title, department and a computed `team`. SPEC §9 says the sync becomes an in-process read of
  `Employee`; do that, matched by `team_members.employee_id`, not by name. Keep `team_members` for what
  Reports does not hold: the Scheduler's department code per person while both apps run,
  placeholders, `sort_order`, `is_lead` (Scheduler lead ≠ Reports' derived ★), specialty, email
  (Reports' `Employee` has no email column), phone (`team_phones`), the partner group.
- **Team / department.** Reports computes `Employee.team` hourly from reporting lines
  (`team-resolution.ts`, `planTeamWrites`, applied in `paylocity-roster-sync.ts`). The old app also
  writes `Employee.team` on a board move. Two writers to one column; the module should pick one owner
  (owner's decision, §12).
- **Org chart / Employees cards** already draw people by team with capacity in hours per year
  (1,856 h/person). Different measure from the card's "weeks of scheduled work @ 90%": keep both,
  but label them differently. The module's roster board could be an Employees/Org chart view with
  the Scheduler columns overlaid rather than a new board (inferred; needs the owner).
- **Tracker capacity** (`Capacity.tsx`, `service/people.ts`) holds hours per day, time off and
  holidays for internal projects. The Scheduler has none of these (business days are Mon–Fri, no
  holidays, everyone 100% = 8 h). Do not merge before stage 8.
- **Hours actuals** (punches) live in Reports; this tab only shows planned allocation.
- **`scheduler-push.ts`** (Org chart Manual add → `POST /api/integration/team-members`) targets an
  endpoint the old app does not have (already in SPEC §13); `employee-scheduler-overlay.ts` and
  `sync-scheduler-team.ts` fold into the module's team service in stage 4.

## 10. Quirks and bugs

| What | Where | Keep while both apps run, or fix? |
| --- | --- | --- |
| Password gate is client-only, its password is a literal in public JS (and this public repo), and four paths skip it | `app.js` sidebar handler, `routeDepartmentsTab`, `#dept-roster-btn`, `?resview=1` | **Fix**: replace with a permission (owner decides which, §12) |
| Roster sync deactivates (since 2026-10-01); docs and memory say additive-only | `routes/team.js` `syncTeamFromPlanner` | Keep the behaviour; **fix the docs** |
| Pull-sync matches by nickname-normalised name although `employee_id` exists | same | Keep while the old app runs the sync; module matches by id |
| A board move of a linked person writes `Employee.team`, but the pull reads `Employee.discipline`; if that label maps to another code, the next 30-minute pull moves the person back. Reports' hourly team rule can also overwrite `Employee.team` (inferred from code; not seen on the rig, the link is off there) | `writeThroughToEtc`, `syncTeamFromPlanner`, Reports `planTeamWrites` | **Fix** in stage 4 (one owner per column) |
| Deactivating a linked row writes `Employee.active = 0`, which hides the person in Reports | `writeThroughToEtc` | Keep (no UI sets `active` today; only the API) |
| Inline name edit renames `tasks.assignee` but not `project_leads`, comment mentions or history, and emits no `tasks:updated`, so other open browsers keep the old name until their next task load | `PUT /api/team/:id` | Fix with the rename-cascade work (SPEC §5.7); hold the module's rename until then |
| "Closed" workspace is not excluded from any load figure (only Reports status ≠ Active is) | `projectWorkOff` | Keep; correct SPEC §7 |
| Over-allocation counts weekends as days | `computeOverAllocatedTasks`, `computeLoadSegments` | Keep (parity) |
| Four load calculations disagree on exclusions (table in §4.6); a person with one line above 100% gets a band but no red line | as listed | Keep each as-is for parity; reconcile after stage 8 |
| Card capacity counts finished and past work, so "weeks of work" only grows; its comment says placeholders count but the code leaves them out | `computeDisciplineCapacity` | Keep for parity; ask the owner |
| Template and workspace lists merge with each browser's localStorage, so two browsers can disagree about what counts | `isTemplateProject`, `projectWorkspace` | Keep while both run; module reads the database only (note the difference) |
| Ticking the partner-group box as an editor fails silently (admin-only key; error swallowed); the tick shows until reload | `openTeamMemberModal`, `setAltenMember`, `EDITOR_KEYS` | **Fix** (add the key to the editor set, as Rev 13.38 did for others) |
| Phone and partner-group saves write the whole map from this browser's copy, so two people editing at once lose one edit | `setMemberPhone`, `setAltenMember` (unlike `saveAllocSplit`, which re-reads) | Fix |
| Board edits ignore server errors: a viewer's edit just snaps back with no message | `api.team.update` callers in `renderTeam` | Fix (show the error) |
| Reorder emits no `team:updated` and is not stamped as a local edit | `POST /api/team/reorder` | Fix (emit) |
| Assign on a multi-line group stops at the first failure, leaving some lines assigned | `showAssignCard` | Fix (all or nothing, or report which) |
| ~1,100 lines of dead code: the resource timeline (`renderResources` returns early, `#resources-body` is gone), focus banner, donut and dashboard helpers; row "focus" only sets a class; specialty inline handler has no input to bind | `app.js` | **Drop**, do not port |
| `BOARD_SHOW_ETC_EXTRAS = false` hides Unassigned / Inactive, yet every `loadTeam` still calls Reports through `etc-extras` | `loadTeam` | Drop the call or the cards (owner) |
| `?resview=1` pop-out lands on the roster board; the full-screen calendar it was for is gone | boot code | Drop |
| `sdcActionsDept` is written but never read at boot, so a reload may not return to the department page (inferred; not checked in a browser) | `routePersonalDept`, `_actionsPageState` | Check on the rig, then fix |
| The roster header text says names not on the list won't save; the task routes accept any assignee string | `index.html` `#view-team`, `routes/tasks.js` `FIELDS` | Fix the wording |
| `DELETE /api/team/:id` still exists with no UI and no check for assigned tasks | `routes/team.js` | Keep closed in the module (no delete) |
| PM has a roster card but no department page | `renderDeptPanel` `SCOPES` | Keep |
| Workload window uses the browser's local date; over-allocation uses UTC dates | `_deptWindow` vs `computeOverAllocatedTasks` | Keep |
| `plannerClient.setEmployeeDiscipline` and Reports' `PATCH /api/integration/employees` are unused since 2026-08-13 | both | Drop in stage 4 |

## 11. Parity checklist

Department page:

- [ ] The sidebar icon and the pinned tab both open the last department (Engineering the first time).
- [ ] Engineering lists mechanical then controls people, each group under a bold header; Mechanical
      alone has no header.
- [ ] People order: leads first, then sort order; placeholders last as "Unassigned · <name>".
- [ ] An inactive person is not on the page; a placeholder with no open lines has no block.
- [ ] Each person's open lines roll up to one line per job, "<job> · N tasks", first start to last
      finish; the caret opens the tasks under it.
- [ ] Clicking a person's name with job lines open closes only those; with none open, folds the
      person.
- [ ] Editing duration on a one-task job line edits that task; on a multi-task line it shows the
      "edit the one you mean" message.
- [ ] Seeded over-allocated engineer: Allocation row reads "1 overlap · peak 180%"; band spans
      11/12 – 12/09; both overlapping lines carry the red span; the January line does not.
- [ ] Overlaps card shows for that person, and clicking its row scrolls the chart to 11/12.
- [ ] A line at 100% done does not count toward any overlap.
- [ ] A line on a Sales, Test, On Hold or template schedule does not count; a line on a Closed job
      does (while Reports is unreachable).
- [ ] A split line counts its per-section share on each day.
- [ ] Unassigned pills: Date (default) one list by start; Task groups by name with "(M1)"-style tags
      stripped; Machine groups by job + machine in job order; each header shows lines and weeks; the
      choice survives a reload.
- [ ] Assign › lists only the department's real people, lead marked; picking one moves the line and
      shows the success message; undo puts it back.
- [ ] Workload, This week on 2026-12-01: over-allocated engineer 180% "over"; the other mechanical
      engineer 0% "nothing scheduled · next starts" with the January date; subtitle counts match.
- [ ] Next 2 / 4 weeks change the window end to the following Fridays.
- [ ] Coming due shows Monday–Friday rows, lines on their due day with job number and assignee,
      behind lines tinted, Past due above with "+N more" after 12.
- [ ] Schedule / Overview: switching one off gives the other the page; both cannot be off.
- [ ] Leaving for a job and coming back restores the grid scroll for that department.

Roster board:

- [ ] Seven cards in order PM, Mech, Controls, Builders, Electricians, Service, Growth; no Finance,
      Sales, Exec, Ops, Mfg Ops.
- [ ] Capacity line matches §4.8 (Mechanical: 2 people · 1,044 hrs · 14.5 wks @ 90% on the seed).
- [ ] Contact details toggle shows email and phone lines with the grey placeholders; remembered.
- [ ] Editing an email or phone saves on blur and on Enter; Escape reverts.
- [ ] Renaming a person changes the assignee on every task with the old name.
- [ ] ☆/★ toggles lead and moves the person to the top of the card.
- [ ] Drag reorder works within a card only; placeholders cannot be dragged.
- [ ] ✎ dialog shows the title read-only "from the employee report" only when set; Save writes
      department, specialty, email, phone, lead.
- [ ] A viewer cannot change anything (server 403), and the module says so.
- [ ] An edit in either app appears in the other within a few seconds (`team:updated`).
- [ ] With the Reports link configured: a person made inactive in Reports leaves the board within 30
      minutes; a new active person with a mapped department appears on the right card with their
      title.

## 12. Open questions

1. **The password gate.** Drop it for a permission? Which: `scheduler:view` only, or a new
   "departments" permission for leads and leadership? The old gate guards almost nothing (§6).
2. **Who owns a person's department** while both apps run: Reports' computed `Employee.team`, the
   hand-typed `Employee.discipline` label the sync reads, or the Scheduler board? Today all three
   can disagree (§10).
3. **Deactivation.** Confirm the 2026-10-01 behaviour (deactivate on explicit inactive) is wanted, and
   update the docs that still say additive-only.
4. **Should Closed jobs count toward load?** The code says yes unless Reports marks them inactive;
   SPEC §7 says no.
5. **The roster board in the module:** a new board, or a Scheduler overlay on Reports' Org chart /
   Employees cards (email, phone, lead, specialty, placeholders, order)?
6. **Unassigned / Inactive cards** (off since they were added to code): drop for good?
7. **Card capacity** ("weeks of work @ 90%") counts finished work. Intended?
8. Can `tasks.allocation` be above 100? If so, should a single line above 100% be red (today only
   the band shows it)? Not checked in `routes/tasks.js` normalisation.
9. Should the module apply `canChooseWho` to department pages (a lead sees only their own)? The old
   tab does not.
10. Does reloading a department page come back to it (`sdcActionsDept` is never read)? Check in a
    browser on the rig.
