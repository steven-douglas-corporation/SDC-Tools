# Scheduler module — specification

The plan for rebuilding the SDC Scheduler as the `scheduler` module of this app, decided in
[ADR 0009](../../../../docs/adr/0009-scheduler-rebuilt-as-a-reports-module.md). This is the brief
for everyone building it, people and agents alike. Read [MODULES.md](../MODULES.md) first; this file
only adds what is particular to the Scheduler.

Written 2026-12-01 against Scheduler Rev 13.40. File pointers are starting points: confirm the
code before porting it, because the old app keeps changing ([PARITY.md](PARITY.md)).

**This repository is public.** No customer names, prices, people's names, hostnames beyond those
already in the repo, or secrets in this file, in fixtures or in tests.

---

## 1. Goal and non-goals

**Goal.** Every screen, rule and background job of the old Scheduler exists in this app, runs on
the same `sdc_scheduler` database, and is used instead of the old app. Then the old app is turned
off and this app owns the database.

**Non-goals until stage 8.**

- No schema changes that the old app would trip over. While both run, the old app's `db.js` owns
  the schema.
- No "while we're here" changes to rules. A rule is ported exactly, proven equal, then improved
  after stage 8. Known quirks are listed in section 13 so they are kept deliberately.
- No merging with the Project Tracker. The tracker plans internal projects; this module plans
  customer jobs. They link by job number.

---

## 2. The old app at a glance

| Part                                       | Where (under `SDC_Scheduler/`)                                                                                                                                                                              | Size          |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Server entry, socket.io, scheduling engine | `server.js` (engine at roughly lines 320–460)                                                                                                                                                               | 614 lines     |
| Schema and boot migrations                 | `db.js`                                                                                                                                                                                                     | 862           |
| Routes                                     | `routes/*.js` (projects 1,962, service 1,876, tasks 616, manufacturing 454, auth 380, team 369, financials 252, …)                                                                                          |               |
| Helpers                                    | `lib/*.js` (etoDb 1,095, agent, cronJobs, hoursApi, customerSync, backfillProjects, moneyAccess, accountLink, emailService, ops, mysqlDb)                                                                   |               |
| Front end                                  | `public/app.js` (≈39,400 lines), `styles.css` (≈18,700), `index.html`, `phases.js`, `portalCalc.js`, `portalRender.js`, `service-ui.js`, `comments-ui.js`, `realtime-ui.js`, `presence-ui.js`, `auth-ui.js` |               |
| Release notes (the change feed)            | `public/release-notes.js`                                                                                                                                                                                   | 304 revisions |
| UX rules from its users                    | `CLAUDE.md`                                                                                                                                                                                                 |               |
| Read-only AI tool server                   | `mcp/sdc-db-server.mjs` (port 4100)                                                                                                                                                                         |               |

Runs as PM2 `sdc-scheduler` on port 4003, with two more listeners for the public service form and
the customer portal. Deployed from this repository's `master` by `sdc-main-updater` (ADR 0007).
`ARCHITECTURE.md` in that folder describes SQLite and Azure sync; both are gone, and production is
MySQL only.

---

## 3. Module layout

As in MODULES.md, with these specifics:

```
src/modules/scheduler/
  db.ts                 mysql2 pools (server-only): service (write) and read
  current-actor.ts      session → { userId, name, email, employeeId, canEdit, isAdmin, canSeeMoney, allAccess }
  service/
    engine/             PURE. No imports from Next, React, mysql2 or the database.
      business-days.ts  add, span, snap (one copy; the old app has four)
      predecessors.ts   parse "5FS +1w", serialise, strip a deleted id
      cascade.ts        computeDatesFromPreds + cascade over an in-memory task list
      duration-links.ts
      priorities.ts     dense 1..N queue per assignee per project
      allocation.ts     per-day load, over-allocation days
      anchors.ts        anchor keys, inferredAnchorKey
      hierarchy.ts      port of public/phases.js HIERARCHY
      collapse.ts       default collapse rules (section 50 rule)
      financials.ts     milestone amounts, ready/sent/paid/past-due
    tasks.ts projects.ts machines.ts team.ts settings.ts history.ts comments.ts
    financials.ts shop-parts.ts vendor-pos.ts service-requests.ts ...
    legacy-signal.ts    tell the old app something changed (section 5)
    legacy-listener.ts  hear the old app's changes (section 5)
    schema-status.ts    required tables/columns present? else the module shows "database behind"
  actions.ts
  components/
src/app/(app)/scheduler/          pages (thin)
src/app/api/scheduler/            API for AI tools and other apps
scripts/scheduler/                background jobs, seed, parity tools
tests/scheduler-*.test.ts
```

**Fold in, don't duplicate.** `src/lib/scheduler-db.ts` (today's read-only pool),
`scheduler-link.ts`, `employee-scheduler-overlay.ts` and `sync-scheduler-team.ts` become calls into
this module's service as each area is ported. `scheduler-sso.ts` and `scheduler-push.ts` go away in
stage 7.

**Reuse.** `components/ui/*`, `PanZoomCanvas.tsx`, the tracker's `Timeline.tsx` (bars plus an SVG
layer for dependency arrows) and `Capacity.tsx`, `lib/require-permission.ts`, `lib/audit.ts`,
`lib/realtime-hub.ts` with `RealtimeProvider.tsx`, and the tracker's `schema-status.ts` pattern.

---

## 4. Database

`sdc_scheduler` on the app server's MySQL. While both apps run, **`SDC_Scheduler/db.js` is the
schema authority**: it creates tables and adds columns on every boot.

### Connections

| Env var                          | Login                             | Rights                                                      | Used by                           |
| -------------------------------- | --------------------------------- | ----------------------------------------------------------- | --------------------------------- |
| `SCHEDULER_DATABASE_URL`         | existing read-only login          | SELECT                                                      | reads (already set in production) |
| `SCHEDULER_SERVICE_DATABASE_URL` | new, e.g. `reports_scheduler_svc` | SELECT, INSERT, UPDATE, DELETE on `sdc_scheduler.*`; no DDL | `service/` writes                 |

This differs from MODULES.md's `<MODULE>_DATABASE_URL` = service login, because
`SCHEDULER_DATABASE_URL` is already in use as the read login. The production login is created by
an admin; the SQL goes in the stage 0 pull request, never a password.

### Tables

All dates are `VARCHAR(32)` holding `YYYY-MM-DD`, treated as UTC calendar days. Projects and
people are joined **by name string**, not by id.

| Table                                                                                                                    | What it is                                        | Notes for the port                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tasks`                                                                                                                  | Every schedule line                               | Key columns: `project` (name), `assignee` (name), `machine`, `phase`/`phase_group`/`department`/`sub_department`, `start_date`, `end_date`, `duration_days`, `predecessors` (text), `is_milestone`, `progress`, `allocation`, `priority`, `sort_order` (DOUBLE), `anchor_key`, `baseline_*`, `duration_link_task_id`, `is_action`, `dates_locked`, `completed_on`, `join_prev`, `version`, `client_ref` (UNIQUE). **No `updated_at`.** Writable fields are the `FIELDS` list in `routes/tasks.js` |
| `projects`                                                                                                               | One row per schedule                              | `name` UNIQUE, `job_number` (join key to ETO and every app; unique for non-templates), `workspace`, `is_template`, `share_token`, `contract_value` (money: ELT only), dates, customer                                                                                                                                                                                                                                                                                                             |
| `team_members`                                                                                                           | Roster                                            | `employee_id` = this app's `Employee.id`. Back-office disciplines and placeholders have none                                                                                                                                                                                                                                                                                                                                                                                                      |
| `settings`                                                                                                               | Key → JSON text                                   | Holds real feature data, see below                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `project_financials`, `project_financials_seed`                                                                          | Billing milestones; "already seeded" claims       | Scoped by project name and machine                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `task_history`                                                                                                           | Append-only audit                                 | `before_json`/`after_json`/`changed_fields`; `changed_by` is the user's display name                                                                                                                                                                                                                                                                                                                                                                                                              |
| `task_comments`, `notification_log`                                                                                      | Comments with @mentions; email dedupe             |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `users`, `sdc_app_roles`                                                                                                 | Old app's logins; per-app roles for the suite     | Not ported: this app's `User` replaces them (stage 7)                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `job_estimates`, `shop_parts`, `vendor_pos`                                                                              | Materials override; shop queue; vendor PO tracker | Check overlap with this app's procurement first (stage 5)                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `customer_accounts`                                                                                                      | Portal logins                                     | Stage 7 decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `service_requests`, `service_work_orders`, `service_attachments`, `service_quotes`, `service_reports`, `service_history` | Service module                                    | Work orders keep a linked `tasks` row in step; attachments are files on disk under `SERVICE_UPLOAD_DIR`                                                                                                                                                                                                                                                                                                                                                                                           |

### `settings` keys

- **Per project, keyed by name** (a rename must move them): `project_quote:<name>`,
  `project_estimate:<name>`, `project_notes:<name>`.
- **Feature data:** `risk_plans`, `project_leads`, `project_customer`, `alloc_splits`,
  `pred_sections`, `release_contents`, `controls_origin`, `customer_origin`, `std_events_origin`,
  `mini_schedules`, `mini_shared`, `comm_plan_standard`, `team_phones`, `shared_column_views`,
  `alten_members`, `portal_links`, `notification_settings`, `smartsheet_sheet_ids`.
- **Setup:** `brand_palette`, `theme`, `phases`, `project_milestone_library`,
  `default_financial_milestones`, `section_colors`, `hierarchy_colors`, `pct_colors`,
  `anchor_color`, `weekday_marker_threshold`, `grid_data_font_px`.
- **Who may write:** editors may write the keys in `EDITOR_KEYS` (`routes/settings.js`); all
  others are admin-only. Keep the same split.

### Required-schema check

`service/schema-status.ts` lists the tables and columns the module reads or writes. If any is
missing (for example the old app has not booted since a column was added), the module shows
"database behind" instead of failing. A new column added by the old app is harmless; one the
module starts to _need_ is added to the list in the same pull request.

---

## 5. Coexistence contract

Both apps write the same rows. These rules hold for every write the module makes, from stage 2
until the old app is off.

1. **Same rules.** Every rule is a pure function in `service/engine/`, tested against the old
   implementation on the same inputs (section 10). A difference fails CI.
2. **Same write shape for a task update**, in this order (from `routes/tasks.js` PUT):
   1. In a transaction: reject with 409 `STALE_VERSION` if the sent `version` differs; normalise
      fields (ints, `YYYY-MM-DD` slices, booleans to 0/1, `''` to NULL); stamp or clear
      `completed_on` when progress crosses 100; auto-pin (`dates_locked = 1` on a pure
      start/finish edit, `0` when predecessors are edited, an explicit value wins);
      `UPDATE`, then `version = COALESCE(version,1) + 1`; commit.
   2. Best effort, after commit: a new assignee joins the end of their queue; compact priorities
      for the new and the old assignee and project; cascade duration links if the duration
      changed; cascade the schedule.
   3. Write `task_history` (`action = 'update'`, before and after rows as JSON, `changed_by` =
      display name); signal the old app.
      Creates honour `client_ref` (idempotent retry). Deletes refuse anchor tasks and strip the
      deleted id from every other task's `predecessors` in the same transaction.
3. **Cascade is whole-table and unserialised in both apps.** It is idempotent, so two apps running
   it at once settle on the same answer. Port it as-is; do not narrow it to one project until
   stage 8. Cascade does not bump `version` (same as the old app).
4. **Module → old app.** `service/legacy-signal.ts` calls a new `POST /api/integration/notify`
   on the old app, with the shared token and the event name, after every write. The old app runs
   `io.emit('<event>', payload)`, and its open tabs refresh as if a colleague had saved. Events:
   `tasks:updated`, `team:updated`, `settings:updated`, `comments:updated`, `notes:updated`,
   `service:updated`, `shop_parts:updated`, `vendor_pos:updated`, `users:updated`. Failure to
   signal is logged and never fails the write.
5. **Old app → module.** `service/legacy-listener.ts` runs once in this app's single process as a
   socket.io client of the old app (its socket needs no token) and republishes each `*:updated`
   through `realtime-hub`. If the old app is down, it falls back to polling
   `MAX(task_history.id)` and `MAX(settings.updated_at)` every few seconds.
6. **Background jobs run in exactly one app.** `SCHEDULER_JOBS_OWNER` names who runs each job,
   for example `vendorPoSync=reports,digest=legacy`. The old app needs a matching switch, added
   when the first job moves.
7. **Held back until ported with tests:** project rename (cascades the name through tasks,
   financials, history, comments and settings keys), machine delete and duplicate, promote from
   Sales. Until then the module links to the old app for these.
8. **Presence.** Optional: the module may join the old app's presence (`presence:join`) so people
   in both apps see each other.

---

## 6. Permissions and identity

| Permission        | Old role        | Grants                                                             |
| ----------------- | --------------- | ------------------------------------------------------------------ |
| `scheduler:view`  | viewer          | read every screen                                                  |
| `scheduler:edit`  | editor          | task, team and project edits; the editor settings keys             |
| `scheduler:admin` | admin           | Setup, admin settings keys, user and portal-account admin, imports |
| `scheduler:money` | ELT (Rev 13.40) | contract value and milestone dollars                               |

- Seeded off for every role except the pilot users; the ELT role has all of them, as everywhere.
- **Way in: an "Experimental Scheduler" tile on the tools page** (`/`, "Your tools",
  `src/app/(app)/page.tsx`), right after the old Project Scheduler tile, so the two sit side by
  side. It shows only when both are true:
  `SCHEDULER_EXPERIMENTAL=1` is set in the environment (local dev only until decided otherwise),
  and the user has `scheduler:view`. The ELT role holds every permission, so the environment flag
  is what keeps the link out of production even if module code is merged.
- It is also a tool in the sidebar (owner's call, 2026-12-01): "Experimental Scheduler" in the
  launcher, and its own menu with one tab per tab of the old Scheduler's sidebar, each a page
  under `/scheduler/…` (`src/modules/scheduler/nav.ts` holds the list; `/scheduler` lands on
  Projects; the connection status is on Setup). Same gate: without the flag the layout drops
  `/scheduler` from the pages a person may open, so nothing offers it, and the pages 404. One
  `ROUTE_PERMISSIONS` row (`/scheduler`, late in the list) covers every tab. No `split-view.ts` or
  `PaneView.tsx` registration yet: a pane renders a page body without the module's layout, which
  is where the flag, permission and schema checks live.
- `current-actor.ts` resolves the display name written to `task_history.changed_by` and
  `task_comments.author_name` from the session's `User` → `Employee`, so history reads the same in
  both apps.
- Money: replaces `SDC_Scheduler/lib/moneyAccess.js`. Without `scheduler:money`, amounts are
  blanked server-side and `amount` cannot be written, as in the old app.

---

## 7. Rules to port

Each rule becomes a pure function plus a parity test (section 10) or a worked example.

**Dates**

- Business days are Monday to Friday, with no holidays. `+1w` = 5 business days; half weeks are
  allowed.
- Predecessor syntax: `<id><FS|SS|FF|SF> ±N[d|w]`, comma separated; FS is the default
  (`server.js` `parsePredecessorRef`).
- FS: start = pred end + 1 + lag. SS: start = pred start + lag. FF: end = pred end + lag.
  SF: end = pred start + lag. The latest of several wins. Duration is kept: a milestone is 1 day
  (`computeDatesFromPreds`).
- Cascade: up to 50 passes over every task; locked tasks keep their dates but still drive their
  successors; a task with no predecessors but a start and duration gets its end recomputed
  (`cascadeSchedule`).
- Duration links copy another task's duration, up to 20 passes, skipping locked tasks; duration 0
  turns the line into a milestone (`routes/tasks.js` `cascadeDurationLinks`).

**Queue and load**

- Priority is a dense 1..N queue per (assignee, project) over open, non-milestone lines; an
  explicit priority inserts at that place; done lines and milestones leave the queue
  (`compactPrioritiesForAssignee`).
- Default allocation is 90 (85 for engineering when a Sales schedule is promoted).
- Over-allocation: a person's open lines on real jobs (not templates, Sales, Test, On Hold or
  Closed), summed per day; only the days over 100% are marked, on every line that day
  (`app.js` `drawOverAllocSpans` and its helpers).

**Structure and display**

- Hierarchy: sections 05 Kickoff, 10 Design & Build, 40 Machine Testing, 50 Teardown & Install,
  then department and sub-department (`public/phases.js`).
- Anchors (PO, Mech Release, Power-Up, FAT, Ship, SAT) cannot be deleted (`inferredAnchorKey`).
  `backlog` is not special.
- Collapse defaults: a section whose lines are all done opens collapsed; section 50 opens
  collapsed until the lead test engineer (first engineering test line in section 40 by sort order)
  is past 50% (`leadTestProgress`, `seedCollapsedSections`).
- Completed lines: normal grid row with a green check; Gantt bar with a lime outline and hash; no
  drift chip; no over-allocation.

**Money**

- Default milestones 30% PO / 40% Major Commercials / 20% FAT / 10% SAT. "Ready" comes from the
  trigger task's progress; Net terms default to 30 days; sent but unpaid past terms is past due.
- Amount = percent × contract value, split across machines (`portalCalc.js`
  `milestoneAmounts`).

**Service**

- Closed sets: urgencies `machine_down / urgent_running / schedule / quote_mod`. Quote numbers are
  typed, never generated. `service_complete` is never ticked automatically.

---

## 8. UX rules carried over

From `SDC_Scheduler/CLAUDE.md`, said by the people who use it. They apply to the new screens.

- Grid on the left, Gantt on the right, side by side, rows aligned one to one. Grid / Both /
  Gantt modes.
- Right-click any row → "Add row below", always, no conditions; the new row lands directly below
  (`sort_order` = clicked + 0.5) and inherits the section.
- Column widths fit their content: description takes the rest; %, $ and quantities are small;
  dates fit `YYYY-MM-DD`; single-icon columns are tiny. Fixed table layout.
- No raw browser controls: no bare file input, unstyled select, native date spinner, `alert`,
  `confirm` or `prompt`. Use this app's components.
- Quick filters are "show only X"; none looks on with nothing checked. "Hide completed" is in the
  View menu, not the filters.
- The personal view ("My work") looks and behaves like the main Schedule, scoped to one person.
- Corrections to existing records sit behind a deliberate "Edit details" toggle; day-to-day fields
  stay editable.

Plus this app's own rules: Tailwind `sdc-*` tokens, no raw px font sizes, `motion-interactive`
for transitions, plain-language labels.

---

## 9. Endpoint map

Old route → where it goes. "Action" means a server action calling the service; "API" means a
route handler under `/api/scheduler/` calling the same service.

| Old                                                                                                                                                     | Stage | New                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------- |
| `GET /api/tasks`, `GET /api/projects`, `GET /api/settings`, `GET /api/team`                                                                             | 1     | service reads; API for other apps                                      |
| `PUT/POST/DELETE /api/tasks…`, `/reorder`, comments, `/baseline/*`, `GET /api/tasks/history`                                                            | 2–3   | actions                                                                |
| `/api/projects/:id` (rename/delete), share-link, `/ensure`, quote, estimate-file, notes, imports, `/estimate/*`, machines, `/promote`, `/sheet-to-text` | 3     | actions                                                                |
| `/api/team…`, `/sync-etc`, `/etc-extras`, `/assign-from-etc`                                                                                            | 4     | actions; roster sync becomes an in-process read of `Employee`          |
| `/api/financials…`                                                                                                                                      | 5     | actions, money-gated                                                   |
| `/api/shop-parts…`, `/api/vendor-pos…`, `/api/manufacturing/in-house`, `/api/eto/*`                                                                     | 5     | merge with this app's procurement and ETO where it already has them    |
| `/api/planner/*`, `/api/hours/*`                                                                                                                        | 4–5   | gone: this app holds that data                                         |
| `/api/service/*`                                                                                                                                        | 6     | actions + API                                                          |
| `/api/agent/*`                                                                                                                                          | 6     | assistant over `/api/scheduler/*` under the user's permissions         |
| `/api/auth/*`, `/api/users*`, `/api/portal/customer-accounts*`                                                                                          | 7     | this app's sign-in and admin; portal accounts per the stage 7 decision |
| `/api/integration/project-dates/:job`                                                                                                                   | 7     | API                                                                    |
| `/api/public/*`, `/portal/api/*`                                                                                                                        | 7     | stage 7 decision                                                       |
| `/health`, `/api/status`, `/api/backup`, `/api/client-error`                                                                                            | 8     | this app's own                                                         |

---

## 10. Testing

- **Runner:** the existing `tsx --test` with the server-only shim (`npm test`).
- **Engine parity (stage 0 onward).** Move the old engine into `SDC_Scheduler/lib/scheduleEngine.js`
  (`module.exports`; `server.js` and `routes/tasks.js` require it, no behaviour change).
  `tests/scheduler-engine-parity.test.ts` loads it with `createRequire` and runs old and new over
  the same fixtures: generated task lists with chains, every predecessor type, lags in days and
  weeks, locked tasks, milestones, weekends at both ends, duration links. Outputs must be equal.
  Each later rule (priorities, allocation, collapse, financial amounts, rename cascade) adds its own
  parity test when ported.
- **Worked examples.** Each rule also gets a short hand-written example test that reads as
  documentation.
- **Database tests.** MySQL has no in-process equivalent of PGlite. `tests/scheduler-db-*.test.ts`
  run against a real MySQL: in CI, a `services: mysql` container in the Reports job, with the
  schema created by the old app's `db.js init()`; locally they skip when
  `SCHEDULER_TEST_DATABASE_URL` is unset.
- **Browser compare.** `scripts/scheduler/compare-ui.mjs` (Playwright, installed at the repo root)
  opens the same seeded project in the old app (4003) and the module (4006), and diffs row order,
  dates and bar positions.

---

## 11. Development environment

- **Database.** A second database, `sdc_scheduler_dev`, in the existing `sdc_dev_mysql` container
  (127.0.0.1:3317), created by an init script mounted into `docker-compose.dev.yml`, with dev
  logins matching production (read, service). Existing volumes need the script run once by hand;
  `docs/DEV-ENVIRONMENT.md` says how.
- **Schema.** Run the old app against `sdc_scheduler_dev` once (`AUTH_ENABLED=false`, port 4003);
  its boot creates the schema.
- **Side-by-side rig: this is where the module is built.** The old app runs on 4003 and this app
  on 4006, both on `sdc_scheduler_dev`, and the module is opened from the tools page's "Experimental
  Scheduler" link. This is production's coexistence, locally: edit in one, watch the other.
  Nothing reaches production until a piece is usable and its pull request is asked for.
- **Seed.** `scripts/scheduler/seed-dev.ts` (`npm run db:scheduler-seed-dev`) refuses any non-local
  database, like `prisma/seed-dev.ts`. It writes made-up data only: job numbers 9000–9099,
  invented customers, roster rows linked to dev `Employee` ids. It covers a standard schedule built
  from the hierarchy with predecessors and anchors, a job with a baseline and drift, a two-machine
  job, an over-allocated person, a template, a Sales schedule, financial milestones in every state,
  and a service request with a work order.
- **Env** (`.env.dev.example`): `SCHEDULER_DATABASE_URL`, `SCHEDULER_SERVICE_DATABASE_URL`,
  `SCHEDULER_LEGACY_URL=http://localhost:4003`, `SCHEDULER_SHARED_TOKEN`, `SCHEDULER_EXPERIMENTAL=1`,
  `SCHEDULER_JOBS_OWNER=` (empty means the old app runs everything). `SDC_DEV_DISABLE_SYNC=1` also
  stops this module's jobs.
- **Docs.** `docs/DEV-ENVIRONMENT.md` and `docs/PORTS.md` get a scheduler section.

---

## 12. Stages and work packages

Each work package (WP) is one local branch, built to its acceptance checks on the side-by-side rig
and committed locally. A pull request is opened only when the owner sees a usable piece and asks
for one. At most three run at once, and never two at once that touch the same shared files
(permissions, route permissions, the tools page). Each stage closes with PARITY.md caught up
to a named Rev before its screens reach pilot users.

### Stage 0 — Foundations (nothing visible)

| WP                 | Contents                                                                                                                                                                                                                                                                                                                                                                  | Accepted when                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0a Dev environment | Init script for `sdc_scheduler_dev` + dev logins; compose mount; `seed-dev.ts` and npm script; `.env.dev.example`; DEV-ENVIRONMENT and PORTS sections                                                                                                                                                                                                                     | From a clean volume, following the doc, the old app on 4003 shows the seeded jobs                                                                                                                                    |
| 0b Engine + parity | `SDC_Scheduler/lib/scheduleEngine.js` extracted (old app unchanged in behaviour, its own two `addBusinessDays` copies use it); `service/engine/` business days, predecessors, cascade, duration links, priorities; parity and worked-example tests                                                                                                                        | `npm test` green; parity tests cover every predecessor type, lags, locks and milestones; old app boots and saves a task locally                                                                                      |
| 0c Skeleton        | `db.ts`, `current-actor.ts`, `schema-status.ts`, permissions (off except ELT and pilots), `SCHEDULER_EXPERIMENTAL` flag, "Experimental Scheduler" tile on the tools page, route permission, empty page; `legacy-signal.ts` + old app's `POST /api/integration/notify`; `legacy-listener.ts` with polling fallback; CI MySQL service; SQL for the production service login | With the flag on, a pilot user sees the tools-page tile and an empty Scheduler page; without the flag, nobody sees either; a notify call makes an open old-app tab refresh; an old-app save reaches the realtime hub |

### Stage 1 — Schedule, read-only

| WP       | Contents                                                                                                                                                                                                   |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1a Reads | Service reads: projects (workspaces, favourites, recents), tasks by project and machine, team, display settings                                                                                            |
| 1b Grid  | Hierarchy grouping, collapse defaults, columns and widths, column show/hide and shared views (read), machine tabs                                                                                          |
| 1c Gantt | Work-day axis without weekends, bars, milestones and anchors, baseline and drift, done hash, over-allocation day bands, dependency arrows (`ARROW_ROUTING_RULES.md`), zoom, Grid/Both/Gantt, row alignment |

Accepted when the browser compare shows no difference on every seeded job, and pilot users confirm
on real jobs.

### Stage 2 — Schedule editing (the first switch point)

Inline edit with the full write shape (section 5), predecessors, auto-pin, duration links,
priorities, add row below, reorder, delete with predecessor cleanup, undo/redo, cut/copy/paste,
column views (save), 409 handling with a plain message, history drawer, comments with @mentions,
live refresh both ways, presence. Accepted when an edit in either app shows in the other within a
few seconds on the side-by-side rig, and a stale edit gets the conflict message.

### Stages 3 to 8

Work packages are written at the start of each stage, from this outline and PARITY.md.

| Stage                       | Scope                                                                                                                                                                                                                                                                                                                      |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3 Project-level             | Create, rename (with parity test), delete; machines (clone, delete, colours); baselines; templates and promote; imports (Smartsheet xlsx, schedule xlsx, estimate); Excel and PDF export; customer presentation mode; drawers: Project Release, Quote vs Schedule, Communication Plan, Risk, Notes, Job Hours, Procurement |
| 4 People                    | Departments roster board; resource load and who's free; My work; Notes & Actions; Key Dates; Execution Summary; email digest and work-order reminder jobs                                                                                                                                                                  |
| 5 Money and shop            | Invoicing and financial milestones (money-gated); Shop Parts, Vendor POs, Mfg Tasks, ETO readiness, merged with this app's procurement where it overlaps; jobs: vendor PO sync, receipt auto-complete, customer-name sync, project backfill                                                                                |
| 6 Service and AI            | Service Log, work orders, quotes, attachments, reports, availability; the assistant through the API; replace the 4100 tool server with read-only API tools                                                                                                                                                                 |
| 7 Identity and integrations | Move Microsoft ID-token exchange and `sdcSession` issuing into this app; point the desktop shell and the other apps at it; retire password copying (R-02); repoint Calendar, Build Readiness and others; decide and build the public pages                                                                                 |
| 8 Off and owned             | Stop `sdc-scheduler`; `db/scheduler/migrations/0001_baseline.sql` from the live schema; then cleanups: ids instead of names, `DATE` columns, settings blobs into tables, faster cascade, fix the kept quirks; remove `SDC_Scheduler/`                                                                                      |

---

## 13. Known quirks and defects

**Kept on purpose while both apps run** (fix in stage 8):

- `completed_on` is the server's UTC date, so a line finished after 7 pm Eastern is stamped
  tomorrow.
- Cascade reads and may update every task in the database after each edit.
- Cascade date changes do not bump `version`, so a stale-version check cannot catch them.
- A demotion in the old app takes effect only when its 30-day token expires.
- Found while building stage 0 (engine parity work and the dev rig). The engine port reproduces
  these exactly; the parity tests hold it to that:
  - Half weeks round unevenly: `+0.5w` is +3 days, `-0.5w` is −2, `-5.5w` is −27.
  - A task with refs driving both its start (FS/SS) and its end (FF/SF) takes both dates, so its
    duration is not kept and the end can land before the start.
  - Predecessor text that is junk, or whose refs are all missing or undated, still counts as
    "has predecessors", so the end is not recomputed from start plus duration.
  - One malformed date (`'2026-13-01'`) anywhere in `tasks` makes every later cascade throw from
    that row on; it is caught and only logged. `'2026-02-30'` silently becomes 2026-03-02.
  - A duration link to a source with a blank duration makes the dependent a milestone.
  - The duration-link pass depends on row order (id order in practice).
  - Every `task_history` update lists `created_at` among `changed_fields` (dates compared by
    reference), and `changed_by` is NULL when the old app runs with auth off.
- Old browser code (`app.js` `parsePredecessor`, `predTitle`) counts a week as 7 days in arrow lag
  labels and rejects `5w`; the server uses 5 days and accepts it. The module follows the server.

**Defects to fix, not copy:**

- Deleting a task renumbers the wrong priority queue: the old delete handler reads only
  `anchor_key, assignee`, so `project` is always missing and the person's no-project queue is
  compacted instead. Stage 2 decides whether the module copies this while both run (it changes
  rows the old app also reads) or fixes it in both apps.
- On the local rig the old app listens on every network address with sign-in off; refuse the
  Windows firewall prompt. It has no setting to listen on this PC only.

- Task names reach the old Gantt unescaped. React's default escaping fixes this in the module;
  never render task text as HTML.
- The old app's socket.io accepts any connection on the network, and its events carry project
  names and presence. Note it for the stage 7 review; the module's realtime goes through this app's
  signed-in stream.
- This app's `src/lib/scheduler-push.ts` calls `POST /api/integration/team-members`, which does not
  exist in the old app. Remove or repoint it in stage 4.
- `docs/APPLICATIONS.md` still says the Scheduler reads hours through Power BI, and that it is a
  separate repository. Correct it when this lands.

---

## 14. Open decisions

| Decision                                                                                                                       | Needed by      |
| ------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| How the Scheduler's author contributes during the rebuild                                                                      | before stage 1 |
| Pilot users for each stage                                                                                                     | before stage 1 |
| Where the customer portal and service-request form live (a small public app, a public listener of this app, or something else) | before stage 7 |
| What happens to `apps/calendar`'s Scheduler sync and the Workbench links                                                       | before stage 7 |
