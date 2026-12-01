# Scheduler module — parity ledger

What the old Scheduler does, which stage ports it, and whether the module does it yet. See
[SPEC.md](SPEC.md) for the stages.

The old app keeps shipping while the module is built (ADR 0009). Its release notes
(`SDC_Scheduler/public/release-notes.js`) are the change feed. A stage closes only when this file
says it is caught up to a named Rev: every change since the last catch-up has been either added
here as a row, or marked as not needing one.

**Baseline:** Rev 13.40, 2026-11-30. **Caught up to:** Rev 13.40.

Status: `—` not started, `building`, `pilot` (behind a permission for pilot users), `live`
(everyone), `dropped` (decided not to port, with the reason).

## Catch-up log

| Date       | From Rev | To Rev | New rows                                       | By   |
| ---------- | -------- | ------ | ---------------------------------------------- | ---- |
| 2026-12-01 | —        | 13.40  | Initial ledger from the code and release notes | spec |

## Foundations

| Feature                                   | Old location      | Stage | Status |
| ----------------------------------------- | ----------------- | ----- | ------ |
| Business days, predecessor parse, cascade | `server.js`       | 0     | —      |
| Duration links                            | `routes/tasks.js` | 0     | —      |
| Priority queue per person per job         | `routes/tasks.js` | 0     | —      |
| Change signals between the apps           | new               | 0     | —      |

## Schedule screen

| Feature                                                                       | Old location                                        | Stage                   | Status |
| ----------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------- | ------ |
| Project picker: workspaces (Active, Sales, Closed…), favourites, recents      | `app.js`                                            | 1                       | —      |
| Machine tabs and machine colours                                              | `app.js`                                            | 1 (view), 3 (edit)      | —      |
| Grid with section / department / sub-department hierarchy                     | `app.js`, `phases.js`                               | 1                       | —      |
| Collapse defaults (all-done sections, section 50 rule)                        | `app.js`                                            | 1                       | —      |
| Columns: widths, show/hide, reorder, shared column views                      | `app.js`, setting `shared_column_views`             | 1 (view), 2 (save)      | —      |
| Gantt on a work-day axis (weekends removed)                                   | `app.js`                                            | 1                       | —      |
| Anchor milestones (PO, Mech release, Power-Up, FAT, Ship, SAT)                | `app.js`                                            | 1                       | —      |
| Baseline and drift                                                            | `app.js`, `/api/baseline/*`                         | 1 (view), 3 (set/clear) | —      |
| Completed look (lime outline and hash, no drift, no over-allocation)          | `app.js`                                            | 1                       | —      |
| Over-allocation day bands                                                     | `app.js` `drawOverAllocSpans`                       | 1                       | —      |
| Dependency arrows                                                             | `app.js`, `ARROW_ROUTING_RULES.md`                  | 1                       | —      |
| Split allocation, person-transition join lines                                | `app.js`, setting `alloc_splits`, `tasks.join_prev` | 1                       | —      |
| Zoom, row height, app scale, Grid / Both / Gantt                              | `app.js`                                            | 1                       | —      |
| Overlays: financial milestones, risk, controls, events, customer requirements | `app.js`                                            | 1                       | —      |
| Predecessors across schedules (Rev 13.37)                                     | `app.js`                                            | 1                       | —      |
| Inline edit with conflict check                                               | `app.js`, `PUT /api/tasks/:id`                      | 2                       | —      |
| Auto-pin on date edit, unpin on predecessor edit                              | `routes/tasks.js`                                   | 2                       | —      |
| Right-click: add row below                                                    | `app.js`                                            | 2                       | —      |
| Reorder, delete (anchors protected)                                           | `/api/tasks/reorder`, `DELETE /api/tasks/:id`       | 2                       | —      |
| Undo / redo, cut / copy / paste                                               | `app.js`                                            | 2                       | —      |
| History                                                                       | `/api/tasks/history`                                | 2                       | —      |
| Comments with @mentions                                                       | `comments-ui.js`                                    | 2                       | —      |
| Presence and live refresh                                                     | `presence-ui.js`, `realtime-ui.js`                  | 2                       | —      |
| Filters (show-only), Hide completed in View                                   | `app.js`                                            | 2                       | —      |

## Project-level

| Feature                                                                          | Old location                                           | Stage | Status |
| -------------------------------------------------------------------------------- | ------------------------------------------------------ | ----- | ------ |
| Create, rename (cascades the name), delete                                       | `routes/projects.js`                                   | 3     | —      |
| Clone / delete machine                                                           | `routes/projects.js`                                   | 3     | —      |
| Templates; promote a Sales schedule                                              | `routes/projects.js`                                   | 3     | —      |
| Share link (read-only)                                                           | `routes/projects.js`                                   | 3     | —      |
| Imports: Smartsheet xlsx, schedule xlsx, estimate workbook, estimate feasibility | `routes/projects.js`                                   | 3     | —      |
| Excel export, Print / PDF                                                        | `app.js`                                               | 3     | —      |
| Customer presentation mode                                                       | `app.js`                                               | 3     | —      |
| Project Release drawer (.docx parse, budget, AI image-to-budget)                 | `app.js`, `/api/agent/extract-budget`                  | 3     | —      |
| Quote vs Schedule hours                                                          | `app.js`, `/api/project/:p/quote`                      | 3     | —      |
| Communication Plan                                                               | `app.js`, settings `comm_plan_standard`, `team_phones` | 3     | —      |
| Risk Mitigation Plan (with xlsx import)                                          | `app.js`, setting `risk_plans`                         | 3     | —      |
| Notes, Job Hours, Procurement / ETO readiness drawers                            | `app.js`                                               | 3     | —      |
| "FAT behind quote" list, Key Dates calendar (Controls pill, Rev 13.34)           | `app.js`                                               | 4     | —      |

## People

| Feature                                                                 | Old location               | Stage | Status |
| ----------------------------------------------------------------------- | -------------------------- | ----- | ------ |
| Departments roster board, synced with this app's roster (additive only) | `app.js`, `routes/team.js` | 4     | —      |
| Per-department schedule; unassigned work by task or machine (Rev 13.34) | `app.js`                   | 4     | —      |
| Resource load, who is free or overloaded                                | `app.js`                   | 4     | —      |
| My work (personal view, mirrors the Schedule)                           | `app.js`                   | 4     | —      |
| Notes & Actions, Key Info                                               | `app.js`                   | 4     | —      |
| Execution Summary (weekly goals)                                        | `app.js`                   | 4     | —      |
| Weekday email digest (09:00)                                            | `lib/cronJobs.js`          | 4     | —      |

## Money and shop

| Feature                                                                      | Old location                                 | Stage | Status |
| ---------------------------------------------------------------------------- | -------------------------------------------- | ----- | ------ |
| Invoicing buckets: past due, ready, sent, paid; invoice numbers; Net terms   | `app.js`, `routes/financials.js`             | 5     | —      |
| Financial Milestones month grid (Revs 13.35–13.36)                           | `app.js`                                     | 5     | —      |
| Dollars for the ELT only, percent for everyone else (Rev 13.40)              | `lib/moneyAccess.js`, `routes/financials.js` | 5     | —      |
| Anchor done ↔ milestone Sent sync                                            | `app.js`                                     | 5     | —      |
| Shop Parts                                                                   | `routes/shopParts.js`                        | 5     | —      |
| Vendor POs; 30-minute ETO sync                                               | `routes/vendorPos.js`, `lib/etoDb.js`        | 5     | —      |
| Mfg Tasks (in-house queue against build dates)                               | `routes/manufacturing.js`                    | 5     | —      |
| Receipt auto-complete, customer-name sync, project backfill (30-minute jobs) | `lib/cronJobs.js`                            | 5     | —      |
| Materials estimate override                                                  | `job_estimates`, `/api/eto/partcost`         | 5     | —      |

## Service and AI

| Feature                                                               | Old location                         | Stage | Status |
| --------------------------------------------------------------------- | ------------------------------------ | ----- | ------ |
| Service Log                                                           | `service-ui.js`, `routes/service.js` | 6     | —      |
| Work orders (multi-day, linked task line), notify / complete / reopen | `routes/service.js`                  | 6     | —      |
| Quotes, attachments with viewer, service reports                      | `routes/service.js`                  | 6     | —      |
| Availability                                                          | `routes/service.js`                  | 6     | —      |
| Work-order reminders (07:00)                                          | `lib/cronJobs.js`                    | 6     | —      |
| Ask assistant (read-only, streaming)                                  | `lib/agent.js`, `/api/agent/*`       | 6     | —      |
| Read-only AI tool server (port 4100)                                  | `mcp/`                               | 6     | —      |

## Identity, public pages, operations

| Feature                                                                      | Old location                             | Stage                 | Status |
| ---------------------------------------------------------------------------- | ---------------------------------------- | --------------------- | ------ |
| Microsoft ID-token exchange and `sdcSession` for the other apps              | `routes/ssoCentral.js`, `routes/auth.js` | 7                     | —      |
| Account linking with this app (Rev 13.40)                                    | `lib/accountLink.js`                     | 7                     | —      |
| User admin, roles, per-app roles                                             | `routes/users.js`, `sdc_app_roles`       | 7                     | —      |
| Customer portal and portal accounts                                          | `portal*.js`, `routes/portal.js`         | 7                     | —      |
| Public service-request form                                                  | `service-request.html`, `/api/public/*`  | 7                     | —      |
| Project dates for Build Readiness                                            | `/api/integration/project-dates/:job`    | 7                     | —      |
| Nightly database backup (02:00)                                              | `lib/ops.js`                             | 8                     | —      |
| Setup: colours, phases, milestone library, default milestones, system status | `app.js`, `index.html`                   | 3–8 as each is needed | —      |
| User manual, release notes popup                                             | `manual.html`, `release-notes.js`        | 8                     | —      |
