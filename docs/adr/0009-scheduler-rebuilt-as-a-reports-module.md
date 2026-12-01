# ADR 0009 — The Scheduler is rebuilt as a module of SDC Reports

**Status:** Proposed, 2026-12-01. Becomes Accepted when this pull request is merged. Answers RAID D-08 and backlog M-08 ([PLATFORM-CONVERSION.md](../PLATFORM-CONVERSION.md)).

## Context

[ADR 0006](0006-platform-standard-for-new-and-converted-apps.md) made SDC Reports the one SDC app and left the Scheduler's future open (RAID D-08). It gave three reasons: the Scheduler had an outside owner, it relays Microsoft sign-in for the other apps, and its relationship to the Project Tracker was undecided. [ADR 0007](0007-scheduler-moves-into-this-repository.md) has since moved the Scheduler's code into this repository, so it is reviewed and deployed with the other apps.

The Scheduler (`SDC_Scheduler/`, Rev 13.40 on 2026-11-30) is an Express and Socket.io server with hand-written MySQL, plus a single-page front end in plain JavaScript. `public/app.js` alone is about 39,000 lines, with no build step and no tests. Its Gantt chart sits on frappe-gantt 0.6.1, pinned because later versions break its overlays. Project managers use it every day. Its database (`sdc_scheduler`, MySQL) also feeds Reports, Calendar, Build Readiness and the customer portal.

## Decision

The Scheduler is rebuilt as the `scheduler` module of SDC Reports (`apps/reports/src/modules/scheduler`), following [MODULES.md](../../apps/reports/docs/MODULES.md). The old app is turned off once the module covers it.

- **Same database, from the first day.** The module reads and writes the live `sdc_scheduler` MySQL tables. There is no copy and no migration. The database stays MySQL ([ADR 0008](0008-mysql-for-apps-postgres-for-the-warehouse.md)), and the module uses `mysql2` and raw SQL in its service layer, not Prisma.
- **Both apps run side by side, one screen at a time.** Each screen of the module goes to pilot users behind a permission, then to everyone, while the old screen stays available. Both apps follow the same rules on the same rows. The rules are proven with tests that run the old code and the new code on the same inputs.
- **The old app keeps shipping.** Changes to the old app are tracked and caught up at the end of each stage, using [PARITY.md](../../apps/reports/docs/scheduler/PARITY.md) and the release notes as the change feed.
- **Same workflow, Reports look.** The layout and habits stay the same: grid on the left, Gantt on the right, the same columns, right-click to add a row. Screens are drawn with Reports' components and colours.
- **Reports takes over the database last.** Until the old app is off, its `db.js` remains the owner of the schema. Afterwards the module owns it through numbered SQL migrations, and the cleanups that both apps would otherwise have to agree on happen then: links by id instead of by name, real date columns, settings blobs into tables.
- **The Project Tracker stays separate.** The tracker plans internal projects; the scheduler module plans customer jobs. They link by job number, as the tracker design already assumes.

The full specification, stages and work packages are in [apps/reports/docs/scheduler/SPEC.md](../../apps/reports/docs/scheduler/SPEC.md).

## Why

- **One app, one sign-in.** The Scheduler's own `users` table, its password copying with Reports and its sign-on hand-off all disappear (R-02).
- **The rules get tests.** Scheduling rules such as predecessors, business days, priorities and over-allocation have no tests today. Porting them to plain TypeScript functions lets them be tested against the old code and then on their own.
- **Safer screens.** React escapes text by default. The old Gantt draws task names unescaped while the sign-in token sits in `localStorage`.
- **Less to run.** One deploy, one process list, one set of logs.

## Rejected

- **Read only until one cutover day.** Simpler code, but nobody uses the new screens until everything is finished, and the switch happens all at once.
- **Freeze the old app during the rebuild.** Would make parity a fixed target, but the old app is still where the work happens.
- **A new database for the module, copied from the old one.** Two copies of the schedule would disagree within a day.
- **Convert the old app in place (TypeScript, a bundler, tests).** Effort spent on code that is going away (ADR 0006).

## Consequences

- Both apps write the same rows for months. The module must bump `tasks.version`, write `task_history` in the old format, and run the same cascade on every write. It tells the old app about each change, and listens for the old app's changes in return. The contract is in SPEC.md, section 5.
- Background jobs (ETO syncs, digests, reminders) move one at a time, each behind a switch saying which app runs it, so no job runs twice.
- The Scheduler is today the relay for Microsoft sign-in to Assemblies, Build Readiness, State Logic and Calendar. That role moves into Reports before the old app is turned off.
- The project name is still the key that joins tasks, financial milestones and settings while both apps run. Renames and machine deletions stay in the old app until the module ports them with tests.

## Open

- How the Scheduler's author contributes during the rebuild.
- Where the two public pages live afterwards: the customer portal and the service-request form. Today they are served by the old app on separate listeners behind a Cloudflare tunnel. Decided before stage 7.
