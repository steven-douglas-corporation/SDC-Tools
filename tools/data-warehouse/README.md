# Data warehouse

Phase 1 of the data warehouse: Paylocity report files copied from the SFTP
server (SERVER-DC1, 10.0.0.6) into the `DataWarehouse` PostgreSQL database on
SERVER-APP1, once a day, and modelled into Kimball dimensions and facts. Later
phases add Total ETO (the job master) and the app databases.

What comes next (operations, the full model from Power BI, a measure catalog,
semantic search): [ROADMAP.md](ROADMAP.md).

Taking apart Power BI, Fabric, Power Automate and the SharePoint copies, and what still
depends on each: [DECOMMISSIONING.md](DECOMMISSIONING.md).

## Open items (as of 2026-10-04)

Most urgent first.

1. **Done 2026-10-04, account changed 2026-11-13:** Postgres runs as the `DataWarehousePostgres`
   Windows service (`NetworkService`, automatic start, logs in `pgdata\log`), and the load is
   scheduled every hour at :30 (Task Scheduler `\DataWarehouse\Hourly load`; see "The
   schedule"). It ran as `jculp`
   until 11/9, when Jon changed his Windows password and the task could no longer start: no
   load on 11/10-11/12, and nothing said so. It now runs as the local service account
   `SERVER-APP1\svc-datawarehouse` (see "The service account" below), and a missed load is
   caught by `sql/07_monitoring.sql` (see "Monitoring").
2. **Updater fix, PR #82.** Without it, the next dependency change (e.g. a Dependabot merge)
   breaks the production build again. After merging: `pm2 restart sdc-updater-hub`.
3. **Firewall rule** for 5432 (below). The domain profile already allows inbound, so this is
   belt and braces.
4. **Backups** (below). The database and file archive are now the only copies of the
   Paylocity data.
5. **Windows sign-in from other PCs:** tested from the server only. If it fails from a PC, a
   domain admin registers the Kerberos SPN (see Access).
6. **Reports app's remaining Power BI and Fabric reads:** see DECOMMISSIONING.md before
   switching either off.

```
sql/      01_schema.sql             tracking tables (integration) and raw layer (raw_paylocity)
          02_paylocity_staging.sql  typed staging views (paylocity)
          03_dimensions.sql         dimension.date, employee, customer, vendor, job, lifecycle, milestone and their loads,
                                    reference (family → team)
          04_facts.sql              fact.job_hours, part_purchase, invoice, job_milestone, job_summary, their loads,
                                    and integration.refresh_warehouse()
          05_access.sql             read-only login for the reports app (reports_app)
          06_people.sql             people's Windows sign-in roles
          07_monitoring.sql         expected jobs, holidays, integration.job_health (see Monitoring)
          08_catalog.sql            the model's design as data (see The catalog); re-run 05 after it
          09_total_eto_raw.sql      the Total ETO copy's expected-job row
          10_deploy_history.sql     integration.deploy and integration.deploy_pull_request: what the server updater
                                    deployed and when (docs/RUNBOOK.md, "Deploy history"); re-run 05 after it
          11_pull_request.sql       integration.pull_request: every pull request merged to master, who wrote it
                                    and how many lines it changed; re-run 05 after it
          12_total_eto_staging.sql  Total ETO staging (total_eto), as functions. The loads in 03 and 04 call
                                    them when the refresh runs, so it must be applied before the next refresh
          (all safe to re-run; apply in order)
catalog/  model.toml (the model's design), load_catalog.py and its tests
checks/   read-only queries to run after a change or when something looks off (temp_punches.sql)
ingest/   paylocity_ingest.py, its settings and tests
```

Schemas are grouped by layer: raw schemas start with `raw_` (`raw_paylocity`, later
`raw_total_eto`), staging schemas are named after the source (`paylocity`), and the
model is `dimension` and `fact`. It's all one database on purpose: Postgres can't
join across databases in a query.

## Layers

| Layer | Schema | What it holds |
|---|---|---|
| Raw | `raw_paylocity` | `file_row`: every row of every file as delivered, as JSON keyed by the sheet's own headers. Never interpreted, so a new or changed report never breaks the load |
| Raw | `raw_total_eto` | A copy of Total ETO's tables, one warehouse table per source table, replaced whole on every run. **Copied hourly since 2026-12-02**: see [Total ETO copy](#total-eto-copy) |
| Staging | `paylocity` | One view per report, typed (dates, numbers, true/false) with parsed codes beside the original text. Source-faithful: no business rules beyond picking the authoritative file for each year of hours |
| Reference | `reference` | Small lookups we own, not delivered by a source: `team` and `position_family_team`. Edited by hand; seeded only when a row is missing |
| Dimensions | `dimension` | `date` (2015–2035). `employee`: full history, a new version whenever a tracked attribute changes, soft delete when someone leaves the roster. `job`, `customer` and `vendor` (since 2026-12-03): one row each, overwritten when the source changes: see [Jobs, customers, vendors and the Total ETO facts](#jobs-customers-vendors-and-the-total-eto-facts). Every dimension has an Unknown row, key -1 |
| Facts | `fact` | `job_hours`: one row per Paylocity punch, keyed to the employee version in effect on the work date, Travel relabelled (Not Defined → Concord, TRAVEL → Travel), plus the pre-Paylocity migration snapshot unpivoted to one row per job and section-function (Employee Unknown, date 2025-01-31). Punches are loaded by replacing whole years, since they have no ID. **Total with `WHERE NOT superseded_by_snapshot`**: January 2025 punches on snapshot jobs are already inside the snapshot. See [HOURS-RULES.md](HOURS-RULES.md). `part_purchase`: one Total ETO purchase order line. `invoice`: one customer invoice line |

**In medallion terms** (the same layering, different vocabulary):

| Medallion | Here | Why it's this |
|---|---|---|
| Bronze | `raw_paylocity` + the file archive | As delivered, append-only, every version kept |
| Bronze | `raw_total_eto` | As it is in Total ETO at the last copy; no history |
| Silver | `paylocity` staging views | Typed, cleaned, source rules applied. Views, not tables: the data is small, so nothing needs storing, but the layer still exists so parsing and source fixes live in one place |
| Gold | `dimension` + `fact` | The Kimball dimensional model people and tools query |
| (outside the layers) | `integration` | Load tracking, settings and refresh functions |

The schemas keep their descriptive names rather than Bronze/Silver/Gold; this table is the translation.

The loader refreshes dimensions and facts at the end of every run by calling
`integration.refresh_warehouse()`. To refresh by hand:
`SELECT integration.refresh_warehouse();`

The Paylocity side of the refresh (employees, job hours) is all or nothing. Each load that
reads the Total ETO copy (customer, vendor, job, part purchases, invoices) is guarded: if
one fails, that table keeps what it held, every other load still runs, and the run is
recorded as failed with the reason, so `integration.job_health` shows it.

## Jobs, customers, vendors and the Total ETO facts

Built 2026-12-03 from `raw_total_eto`. All of it is rebuilt by the hourly refresh, a few
seconds after the hourly Total ETO copy, so it is at most about an hour behind Total ETO.

| Table | One row per | Notes |
|---|---|---|
| `dimension.customer` | Total ETO company that is a customer | Keyed to Total ETO's CompanyID. There is no customer id shared with Sage or the Scheduler yet. Carries the customer's default payment terms and their days |
| `dimension.vendor` | Total ETO company that is a supplier, including ones that only appear on vendor invoices | A company that is both has a row in each. `default_terms` is as typed in Total ETO, so the same terms can be spelled two ways ("Net 30", "Net 30 days") |
| `dimension.job` | Job | A Total ETO project, a Paylocity job code, or both. See below |
| `fact.part_purchase` | Purchase order line, or extra cost (`cost_type`) | Ordered, received and invoiced, in dollars. **Sum `cost_amount` for part cost.** On a PO line it is Power BI's `Part Purchase[Total Price]`; on an extra cost it is the vendor invoice line, negative for a credit. `payment_terms` is the PO's own |
| `fact.invoice` | Customer invoice line | Billing terms, parts and charges such as freight. Before tax. `payment_terms` and `due_date` are the invoice's own |
| `dimension.lifecycle` | Stage a job can be in | Total ETO's own release events, in its order: Sales, Engineering, Manufacturing, Shipping Release. Plus `Not started` (0) and `Unknown` (-1) |
| `dimension.milestone` | Kind of dated event on a job | 16 of them, each with how its date is worked out in `description`. `is_lifecycle` marks the four that move a job into a stage |
| `fact.job_milestone` | Job, spec, milestone and version | The dates, one per row. `version` is `Actual`, `Planned` or `Revised`. `lifecycle_key` is filled on lifecycle milestones only |
| `fact.job_summary` | Job | The job's customer, its current stage and the date of each stage, and hours, PO cost, extra cost and invoiced amount to date. Rebuilt from the other facts at the end of every refresh |

**No dimension points at another; they meet in the facts.** A job has a customer and a
stage, but neither is a column on `dimension.job`. Every fact with a job carries
`customer_key`, the customer the job is for, and they all take it from one place
(`total_eto.project()`), so one customer filter reaches hours, part cost, invoices and
milestones, and there is only one path to filter by. "Which jobs does this customer have",
including a job with no hours yet, is `fact.job_summary`: one row for every job, with its
customer and its stage. `fact.invoice` has two customers: `customer_key` is who was
**billed**, `job_customer_key` is who the job is for (they differ on 3 invoices today).
Jobs from before Total ETO have no customer yet (key -1).

**A job's stage is worked out from what happened, not typed by anyone.** A job is in the
furthest stage whose milestone has an Actual date:

| Stage | The job enters it on |
|---|---|
| Sales Release | the date of its sales order |
| Engineering Release | its first BOM release |
| Manufacturing Release | the first day parts were received against its purchase orders |
| Shipping Release | its first packing slip shipped |

Which milestone starts which stage is the table `integration.lifecycle_rule`; how a
milestone's date is worked out is in `fact.load_job_milestone` and described on the
`dimension.milestone` row. Known limits, as of 2026-12-03:

- **Packing slips exist only for parts orders and only since 2026-02-26.** No project has
  a Shipping Release date, so a shipped project still reads as Manufacturing Release.
- **Nothing after shipping** (installed, accepted, closed) is in Total ETO's data.
- **Planned dates are almost empty** (10 rows): Total ETO's spec date fields are rarely
  filled. Planned dates are kept in the Scheduler, which is not copied yet.
- Jobs that are not in Total ETO (the older, Paylocity-only jobs) have stage `Unknown`.
- 17 jobs have a later stage dated before an earlier one or skip one (parts received
  with no BOM release, for example). They are loaded as they are.

**Total ETO staging is functions, not views** (`sql/12_total_eto_staging.sql`):
`SELECT * FROM total_eto.project()`, `total_eto.job_event()`. A view over a raw table
would stop the hourly copy replacing that table. The older loads (customer, vendor, job,
part purchase, invoice) still read `raw_total_eto` directly and are to be moved onto
staging.

**Jobs come from two places.** Total ETO only holds jobs since it went live in late 2024.
Older jobs exist in `dimension.job` from Paylocity alone (`in_total_eto` false): they have
Paylocity's job name and no customer. `job_type` separates `Project`, `Parts order` (a
Total ETO project with a parts order) and `Named category`.

**Paylocity job cells that are not a number** follow the Reports app's rules
(`apps/reports/src/lib/job-label.ts`), in order: "Not Defined" and blank are never a job
(key -1); a name that matches exactly one numbered job's name is that job ("2025 SERVICE"
is Total ETO project 2025500, "2025 Service"), matched on the whole name and never on the
leading number; "1037-02" is machine 02 of job 1037; anything left ("2023_SER") is a named
category with its own row. `fact.job_hours.job_key` holds the result; `job_code` still
holds what Paylocity sent.

**Extra costs** are vendor invoice lines entered with no purchase order line (freight, fees,
a credit). Total ETO shows them through the view `vwCostingExtraCostsDetailed`; the copy
takes tables, not views, so `fact.load_part_purchase()` applies the same rule to
`tbl_ap_document_details`. Checked against the view on 2026-12-03: the same 656 lines and
the same total.

**What `fact.part_purchase` still leaves out:** part cost from before Total ETO (late 2024).
Power BI takes it from a column of the Planner workbook, one figure per job; the Reports app
keeps it on its own job list. It comes in with the Reports app copy.

**Where every row came from.** Every table in `dimension` and `fact` has two columns:

| Column | Holds | Example |
|---|---|---|
| `data_source` | The system the row came from | `total_eto`, `paylocity`, `generated` (the calendar), `warehouse` (the Unknown rows) |
| `data_lineage` | The path it took, as a JSON array of steps in order. Each step lists the tables used at that step; the last step is the table itself | `[["raw_paylocity.file_row"], ["paylocity.job_hours"], ["fact.job_hours"]]` |

Because it is JSON it can be asked questions. Every row built from the receiver log:
`SELECT count(*) FROM fact.part_purchase WHERE data_lineage @> '[["raw_total_eto.tbl_receiver_log"]]';`

A job can exist in two systems, so `dimension.job` says more: `data_source` is
`total_eto`, `paylocity` or `total_eto + paylocity`, and `job_name_source` and
`customer_source` say which system supplied that value. New tables must carry both columns,
and a new source gets a new `data_source` value, never a reused one.

**Access:** the Reports app's read-only login can read every table in `dimension` and
`fact`, so it can now read purchase prices, invoice amounts and payment terms. No Reports page shows them
until one is written to. `raw_total_eto` stays closed to it.

**To apply** (safe to re-run): `03_dimensions.sql`, then `04_facts.sql`, as `dw_loader`, then
`SELECT integration.refresh_warehouse();`, then `python catalog/load_catalog.py`.

**Employee history** starts at the first roster in Paylocity's current report layout
(2026-10-02 14:31 UTC), set in `integration.dimension_load`. Earlier rosters had a
different position column, which would have looked like a position change for everyone.
Hours dated before the history starts are keyed to the employee's earliest version.

Still to come: a job dimension matched to Total ETO's job master (punches keep
`job_code` / `job_number` until then).

### Employee department, position family and team (2026-12-02)

`dimension.employee` carries ten more tracked attributes. A change in any of them starts
a new version, like the others.

| Column | What it is | Filled from |
|---|---|---|
| `position_family_code`, `position_family` | The family the person's position is in | Paylocity's Position_Families report, as it stood when the roster was taken. A code in several families: 500 (Service) decides, otherwise the lowest number. Family 100 (Leadership) is used only when it is the code's only family |
| `team_code`, `team` | Where the person sits by reporting line. **The column to use when a report says "department" or "team"** | The team rule (below) and `reference.position_family_team` |
| `billing_group` | The team's group: Engineering, Shop, PM, ... | `reference.team` |
| `department`, `hire_date`, `termination_date`, `employment_status` | HR's own record | **NULL today.** The roster report doesn't carry them; they fill in on the first file that has columns headed exactly `Department`, `Hire Date`, `Termination Date`, `Employment Status` |
| `is_team_override` | The team was set by hand, not by the rule | **NULL today.** Hand-set teams live in the reports app and aren't copied here yet |

**The team rule** is the reports app's (`apps/reports/src/lib/team-resolution.ts`), in SQL as
`dimension.resolve_employee_team(roster file, families file)`: Leadership gets no team;
everyone else takes the team of their branch head (follow "reports to" upward until the next
person up is Leadership or missing); if the branch head's family has no team, the person's own
family decides. Because a team depends on the people above, someone's team can change, and
start a new version, when only their manager's record changed.

**Which team a family means** is data now: `reference.position_family_team` (family → team)
and `reference.team` (team → name and billing group). They were seeded from the reports
app's code, which still has its own copy: change both until the app reads these.

**Known gaps** against the reports app, until its data is copied here: position-family
overrides (codes Paylocity's report lacks) and a team set by hand on one person. Checked
read-only against the live roster on 2026-12-02: of 87 active people, 77 get a team (all
through their branch head), 5 are Leadership, and 5 get none. Across the 87, 3 have no
position code and 4 have a code that is in no family.

**To apply:** as `dw_loader`, `02_paylocity_staging.sql`, `03_dimensions.sql`, `04_facts.sql`;
then `05_access.sql` as an admin (the new `reference` schema needs its read grant). On a
database still in mixed case, do the rename below first. The next load then gives every
employee a new version carrying the new attributes. To have the history since 2026-10-02
show them too, run once:

```sql
SELECT integration.rebuild_employee_history();
```

It replays every roster and reloads the job hours in one transaction. Every `employee_key`
is issued again, so check first that nothing outside `fact.job_hours` has stored one.

Staging views: `employee_information` (current roster), `employee_information_snapshot`
(every daily roster), `job_hours`, `temp_punch`, `paid_expense` (all daily files combined, overlap
removed), `position_family` (latest file), `position_family_snapshot` (every file), `hiring_position`. Which file owns
which years of hours is the `paylocity.job_hours_source` table; add a row when a new
yearly archive file appears.

### Total ETO copy

**Status (2026-12-02): running hourly.** It is the first step of the hourly task (see "The
schedule") and is watched by `integration.job_health`. The first copy (batch 450) took 10
seconds for 243 tables and 534,812 rows, 58 MB in the warehouse; row counts and the totals
of all 1,001 numeric columns matched Total ETO. The first run under the service account
(batch 451, 21:23 ET) succeeded.

`total_eto/total_eto_copy.py` copies Total ETO's tables (SQL Server database `SDC`) into
`raw_total_eto`. Total ETO is only ever read.

- **Everything except a short list.** Every table is copied unless `total_eto/settings.toml`
  excludes it. A table Total ETO adds in an upgrade arrives by itself; nobody has to
  remember to add it. Excluded today: the event log (529 MB of Total ETO's 786 MB, no use
  in the model), sign-in tokens and passcodes, `tblSystemProperties` (its rows include the
  SMTP password and QuickBooks tokens), the import templates (`iEmployees` …) and one-off
  backup tables.
- **Columns left out.** `tblEmployee.EmpBaseHourlyCost`, `tblApplication.License`, and any
  column whose name contains password, passcode, token, secret or mfa (yes/no columns
  excepted). What was left out of each table is recorded in `integration.copied_table`.
- **Full replace, every run.** The tables are small (about 260 MB without the event log),
  so each run empties and refills them. No change tracking is switched on in Total ETO and
  nothing is installed on its server. History is not kept: the copy is Total ETO as of
  the last run.
- **Names** follow ADR 0006: `tblPurchaseOrderDetails.ProjectID` becomes
  `raw_total_eto.tbl_purchase_order_details.project_id`. A name Postgres reserves gets a
  trailing underscore (`order_`). `integration.copied_table` lists every source name
  beside its warehouse name, with row counts and the time of the last copy.
- **When Total ETO's columns change**, the copy of that table is rebuilt. If a view was
  built on the old columns the rebuild is refused, the table keeps its previous rows, and
  the run is recorded as failed naming the view. Staging views should name their columns
  (no `SELECT *`) so an added column never blocks anything.
- **One table failing does not stop the rest.** It keeps its previous rows, and the run
  shows as failed in `integration.batch` with the reason.
- **Access.** `raw_total_eto` is not granted to `reports_app`. It holds costing, vendor
  pricing and employee records; apps read what is built on top of it.

Setup, once:

1. A SQL Server admin gives the account that runs the job read-only access to `SDC`:
   `total_eto/grant_read_access.sql`. The job signs in as that Windows account, so no
   password is stored anywhere.
2. Install the SQL Server driver for the job's Python, from an admin prompt:
   `C:\Python314\python.exe -m pip install -r total_eto\requirements.txt`
3. Run `sql/09_total_eto_raw.sql` in the warehouse (done on live 2026-12-02).
4. `python total_eto_copy.py --dry-run` lists what would be copied and what is left out,
   and changes nothing. Read that list before the first real run.
5. Schedule it: it is the first step of `run_hourly.py` (see "The schedule"), so the
   hourly task runs it. `sql/09_total_eto_raw.sql` adds its row to `integration.expected_job` so
   `integration.job_health` watches it. Not before: an expected job that has never run
   shows as overdue.

Tests: `python -m unittest discover -s total_eto` (no database needed).

### Temp and contractor punches

Paylocity's Job Hours report cannot carry temp employees, so their hours come from a
second report: **PunchDetail for the TEMPS group**, delivered daily as
`/temp_punch_report/Temp Punches.xls` (report key `temp_punches`). It differs from the Job
Hours files in three ways, all handled in `paylocity.temp_punch`:

- **The header is on sheet row 5**, under four preamble rows. `integration.source_report`
  holds `header_row = 5` for it (set in `02_paylocity_staging.sql`). A report's header row
  must be set *before* its first file loads; changing it later means reloading the files
  (see Day to day).
- **One row per clock-in and clock-out**, with a regular and an overtime duration instead of
  a total. A punch's hours are the two added. Lunch gaps and punches with no Out are 0 hours.
- **Names, not an Employee Id.** `temp_punch` carries `employee_name` (first and last), and
  `employee_id` is NULL. If Paylocity adds an `Employee Id` (or `Employee ID`) column, it
  flows through to `employee_id` here and in `fact.job_hours` with no change. Until then
  the reports app matches the name to its own roster.

`paylocity.job_hours` projects the non-zero punches onto the Job Hours shape, so they load
into `fact.job_hours` with `source_report = 'temp_punches'`, the person's name in
`employee_name`, no Travel, and `employee_key` -1 (temps are not in the roster). They are
additive to `current_job_hours`, not a competing owner of the year: the `layout` column of
`job_hours_source` says which layout a report has (`job_hours` or `punch_detail`). Like the
other punches they are replaced a whole year at a time, from the latest file only.

Rows with no job, phase or function load as they are, with NULL codes. Fixing them is a
Paylocity correction, not a warehouse one. `checks/temp_punches.sql` lists them, the open
punches, the file's age, and any column Paylocity renames (a renamed hours column makes
`hours` NULL, not 0, so it can't pass as "nobody worked").

**To apply** (both files are safe to re-run): `02_paylocity_staging.sql`, then
`04_facts.sql`, then `SELECT integration.refresh_warehouse();`, then run
`checks/temp_punches.sql`. Run the two files **as `dw_loader`**: signed in as yourself, start
the session with `SET ROLE dw_loader;`. Objects created under your own login are owned by
you, and the loader (which is not a superuser) can't read a view you own, so the next daily
load would fail with "permission denied".

## The catalog: the model's design

`catalog/model.toml` is the design of the dimensional model: every fact and dimension,
built or not, with its grain and source, and which fact uses which dimension (the bus
matrix). It is the first slice of ROADMAP Phase 4.

- **The file is the authority.** Change the design in a pull request, then load it:
  `python catalog/load_catalog.py` (signed in as yourself; it switches to `dw_loader`).
  `--check` checks the file without touching the database. The load replaces
  `catalog.model_table` and `catalog.fact_dimension` in one transaction.
- **The database never changes the design.** It only answers whether a table exists.
  `catalog.model_status` gives each designed table a status (`built`, `planned`,
  `proposed`) and lists any table in `dimension` or `fact` that the design does not
  mention (`not_in_design`). `catalog.fact_dimension_status` says whether a keyed link
  is backed by a foreign key.
- **Where to see it:** Reports, Maintenance, Warehouse Model: the model as a picture, the
  bus matrix, and the differences between design and database.

When you build a table that is in the design, nothing needs editing: its status turns to
`built`. When you build one that is not, add it to `model.toml` in the same pull request.

**First-time set-up:** `sql/08_catalog.sql` as `dw_loader`, then `sql/05_access.sql` as an
admin (it grants `reports_app` the new schema), then `python catalog/load_catalog.py`.

## Naming

Schemas, tables, columns, functions, indexes and constraints are lowercase with
underscores (ADR 0006), so **nothing needs double quotes**:

```sql
SELECT report_key, rows_loaded FROM integration.source_file WHERE status = 'loaded';
```

Postgres lowercases any name written without quotes, so `Integration.Source_File` works
too. Write new objects without quotes and they follow the rule by themselves. The one
exception is the database's own name, which kept its capitals because every connection
string uses it: it is quoted in SQL (`"DataWarehouse"`), but not in connection strings.

### The rename from mixed case (one time)

Until December 2026 the names were quoted mixed case (`"Fact"."JobHours"`).
`sql/rename_to_snake_case.sql` renames a database built that way, keeping its data and
grants. It has to go in together with the loader and the Reports app that use the new
names, because the old names stop working the moment it runs:

1. Pick a time away from the hourly :30 load. Disable the loader's scheduled task
   (Task Scheduler `\DataWarehouse\Hourly load`).
2. Take a backup (see Backups).
3. As `dw_loader`, in **one transaction** (so a failure leaves the database untouched):
   ```
   psql "host=localhost port=5432 dbname=DataWarehouse user=dw_loader" -v ON_ERROR_STOP=1 -1 ^
     -f rename_to_snake_case.sql -f 01_schema.sql -f 02_paylocity_staging.sql ^
     -f 03_dimensions.sql -f 04_facts.sql -f 07_monitoring.sql
   ```
4. Copy the new `ingest\paylocity_ingest.py` to `D:\DataWarehouse\ingest`.
5. Merge the change to `master`, so the Reports app picks up its new queries (the
   server's updater checks every 5 minutes). Between steps 3 and 5 the Reports app's
   warehouse reads fail; they recover by themselves once it has the new code.
6. `SELECT integration.refresh_warehouse();`, run `checks/temp_punches.sql`, press
   Refresh Data in Reports, then enable the scheduled task again.

Anything else that queries the warehouse by the old names (a saved DBeaver query, a
notebook, a Power BI or Excel connection) must be changed to the new ones.

## Where things are on SERVER-APP1

| What | Where |
|---|---|
| PostgreSQL 17 | `D:\DataWarehouse\pgsql` (binaries), `D:\DataWarehouse\pgdata` (data), port 5432 on `localhost` and `10.0.0.7` |
| Deployed loader | `D:\DataWarehouse\ingest` |
| Files | `D:\DataWarehouse\paylocity\incoming` and `\archive\yyyy\mm\<folder>` |
| Logs | `D:\DataWarehouse\logs`: `paylocity_ingest.log` (each scheduled run appends its output) and Postgres's own logs |
| Job account | `SERVER-APP1\svc-datawarehouse` (local, password never expires; password in the team password manager) |
| Passwords | Windows Credential Manager of `svc-datawarehouse`: `datawarehouse-postgres` (login `dw_loader`) and `datawarehouse-paylocity-sftp` (login `paylocity`). Masters in the team password manager |

## Access

**People sign in with their Windows account** (no Postgres password) from the office
network (`10.0.0.0/24`), connecting to `10.0.0.7:5432`, database `DataWarehouse`, with
their Windows account name as the login (e.g. `dbelliveau`). Who has access is
`sql/06_people.sql`; to add someone, add a line there and re-run it as a superuser.

| Login | Who | Rights | Signs in with |
|---|---|---|---|
| `jculp` | Jon Culp | Superuser | Windows from the network; password on the server itself |
| `mvest`, `sbemberkar`, `dbelliveau` | Moses Vest, Shashank Bemberkar, Dan Belliveau | Superuser | Windows |
| `dw_loader` | The loader | Owns the database and its objects | Password |
| `reports_app` | The reports app | Read-only | Password |
| `reports_dev` | A developer laptop running the reports app | Read-only: a member of `reports_app`, so it has exactly its rights | Password |
| `deploy_recorder` | The server updater, for the deploy history | Reads and adds rows in `integration.deploy` and `integration.deploy_pull_request`; nothing else, and no changing or removing a row | Password |
| `postgres` | Built-in admin | Superuser | Password, on the server only |

`reports_dev` was added on 2026-11-15 so that a development copy of the reports app never needs the
live app's password. It is defined in `sql/05_access.sql` with the other app logins. Its password
lives only in the developer's own `apps/reports/.env`.
A development copy has its scheduled refresh switched off (`SDC_DEV_DISABLE_SYNC=1`), so it reads
the warehouse only when someone asks it to.

### Connecting from your PC

Postgres has no instance names (nothing like SQL Server's `SERVER\INSTANCE`). A server is
a **host and port**, and you pick a **database** on it:

| Setting | Value |
|---|---|
| Host | `SERVER-APP1.stevendouglas.local` (or `10.0.0.7`) |
| Port | `5432` |
| Database | `DataWarehouse` (capital D and W) |
| Username | your Windows account name, e.g. `mvest`, without `STEVENDOUGLAS\` |
| Password | leave blank: Windows sign-in |

- **pgAdmin 4:** Register → Server → Connection tab with the values above, password blank.
- **DBeaver:** New connection → PostgreSQL, the values above, password blank, then on the
  **Driver properties** tab set `gsslib` to `sspi`.
- **psql:** `psql "host=SERVER-APP1.stevendouglas.local port=5432 dbname=DataWarehouse user=mvest"`
- **Python (psycopg):** `psycopg.connect(host="SERVER-APP1.stevendouglas.local", dbname="DataWarehouse", user="mvest")`

Names are lowercase with underscores and need no quotes, e.g. `SELECT * FROM fact.job_hours LIMIT 10;`.

How Windows sign-in is wired (server config files in `D:\DataWarehouse\pgdata`, not in git):
- `pg_hba.conf`: `host all +windows_users 10.0.0.0/24 sspi map=windows`, ahead of the
  password rule, so members of `windows_users` use Windows sign-in from the network.
- VPN clients (SonicWall NetExtender) get addresses outside the office range, for example
  `10.0.1.2`. On 2026-11-15 the same three rules (refuse `postgres`, Windows sign-in, password)
  were added to `pg_hba.conf` for `10.0.1.0/24`, with a backup beside it as
  `pg_hba.conf.bak-2026-11-15`. Before that the database dropped VPN connections without a
  message. The `/24` is an assumption from one client's address: the VPN's real address pool is
  still to be confirmed with whoever runs the SonicWall, and the rule narrowed to match. The rule
  is temporary: it only serves people connecting straight to the database from a laptop, and comes
  out when nobody does (RAID R-15).
- `pg_ident.conf`: `windows /^(.*)@STEVENDOUGLAS$ \1` turns `jdoe@STEVENDOUGLAS` into login `jdoe`.
- Clients: pgAdmin and `psql` use it automatically. DBeaver needs the connection's driver
  property `gsslib` set to `sspi`. If sign-in fails from a PC (it works from the server), the
  likely fix is a one-time Kerberos registration by a domain admin:
  `setspn -S POSTGRES/SERVER-APP1.stevendouglas.local SERVER-APP1` (once Postgres runs as a service).

**Network access in general:** password logins work from `10.0.0.0/24` too, and from the VPN
range above. The built-in
`postgres` admin is refused from the network and only works on the server itself.
To make sure Windows Firewall lets the connections in, run in an admin PowerShell:

```powershell
New-NetFirewallRule -DisplayName "PostgreSQL DataWarehouse (5432)" -Direction Inbound -Protocol TCP -LocalPort 5432 -RemoteAddress 10.0.0.0/24 -Action Allow -Profile Domain,Private
```

Passwords for the password logins: `python -m keyring get datawarehouse-postgres <login>`,
run as the Windows account that stored them.

## What a run does

| Step | What happens |
|---|---|
| 1. Copy | Every file on the SFTP server not seen before is downloaded to incoming, checked (size matches, the file didn't change on the server mid-copy), hashed and recorded |
| 2. Remote delete | Only if `delete_after_download` is on, and only after step 1 succeeded and the file still hasn't changed on the server. Reports in `keep_on_server` are never deleted |
| 3. Load | Each spreadsheet goes into `raw_paylocity.file_row`, one `jsonb` row per sheet row. PDFs are `skipped`; a file whose exact bytes were already loaded is a `duplicate` |
| 4. Archive | Loaded, skipped and duplicate files move from incoming to archive |
| 5. Refresh | `integration.refresh_warehouse()` loads the dimensions and facts from staging and from the Total ETO copy. A Total ETO load that fails does not stop the others; the run is then recorded as failed |
| 6. Purge | Archived files older than `archive_days` (365) are deleted; their rows stay in the database. PDFs, which are never loaded, are kept forever (`unloaded_archive_days = 0`) |

Every file is tracked in `integration.source_file` and every run in `integration.batch`. A
file that fails to load stays in incoming and is retried next run, and the run
exits non-zero so the scheduled task shows as failed. New reports need no code
change: their first file adds a row to `integration.source_report`.

### Telling the reports app (2026-11-19)

When a run has loaded at least one file and step 5 succeeded, it asks the reports app to
refresh straight away rather than wait for the app's own hourly pass:
`POST http://localhost:4006/api/integration/refresh?pull=0` (`[reports_app]` in
`settings.toml`; keep `pull=0`, or the app starts this job again). A run that loads nothing
makes no call. The outcome is one log line, `reports app refresh: …`, and never fails the run.

The token is the app's `REFRESH_API_TOKEN`. Store it for the account that runs the task, the
same way as the other two passwords:

```
cmdkey /generic:reports-refresh-api /user:paylocity_ingest /pass
```

The app can also start this task itself (its Refresh Data button, when `WAREHOUSE_INGEST_TASK`
is set in its `.env`); see `apps/reports/docs/REFRESH-PIPELINE.md`.

## This database is now the only home of the Paylocity data

As of 2026-10-04 (Jon's decision):

- **Remote delete is on.** Every file is removed from the SFTP server once its copy is
  checked and recorded (301 files deleted on the first run). `Position_Families_Overrides.xlsx`
  stayed (`keep_on_server`) until 2026-10-28, when the overrides moved into the reports app.
- **The Power Automate flow that copied SFTP files to SharePoint is turned off.** The
  copies in the `SDC-PowerBIIntegration` site are frozen as of that date.

Anything that read the files from either place is broken and has to read from this
database instead:

| Consumer | What it read | Status |
|---|---|---|
| Reports app (`apps/reports`), hours import | `\\SERVER-DC1\ClientApps\SFTP\hours\` (`JOB_HOURS_LOCAL_PATH`) | Repointed to `fact.job_hours` when `DATAWAREHOUSE_URL` is set. **Broken until deployed** |
| Reports app, hourly roster sync | `...\employees\Employee_Information.xlsx` (`PAYLOCITY_EMPLOYEES_LOCAL_PATH`) | Repointed to `dimension.employee` (current rows). **Broken until deployed** |
| Reports app, position families | `...\position_family_reports\Position_Families.xlsx` | Repointed to `paylocity.position_family`. **Broken until deployed** |
| Reports app, position-family overrides | `...\Position_Families_Overrides.xlsx` | Moved into the reports app (2026-10-28): set on Data Management. The file is no longer read |
| Power BI "Job Hours Report - Management Level" | SharePoint `SDC-PowerBIIntegration` workbooks | **Frozen** at 2026-10-04; being retired |
| `apps/reports/scripts/etl_job_hours.py`, `check-graph-auth.ts` | SharePoint via Microsoft Graph | Manual scripts; stale, retire |
| ETC Planner `.env` `JOB_HOURS_LOCAL_PATH` | OneDrive copy of the SharePoint folder | Setting unused by its code; remove |

Power BI also reads Job Sales, Job Ledger and Project Planner workbooks from that
SharePoint site. Those aren't on the SFTP server, so check whether the same flow fed them.

## Backups (partly done)

Since the 2026-10-04 cut-over `D:\DataWarehouse` holds the only copies of the Paylocity data: the
database (`pgdata`) and the original files (`paylocity\archive`). A disk failure on SERVER-APP1 would
lose that history for good.

**Done (2026-12-02):** a nightly `pg_dump` of `DataWarehouse` (custom format) and the roles, taken at
19:00 by the Windows task "SDC Nightly DB Backup" together with every MySQL database, into
`D:\Backups\postgres`. See [`tools/backup/README.md`](../backup/README.md) and the runbook. A restore
into a scratch database was tested against the live data.

**Still open:**

1. **An off-machine copy.** The dumps are on `D:` of the same server. They need a copy on a file share
   on another server, or cloud storage.
2. **The archive folder** (`D:\DataWarehouse\paylocity\archive`) is not backed up. Copy it to the same
   backup location.
3. **Longer retention.** The task keeps 7 days. This README recommended at least 30 daily dumps plus
   month-end dumps for a year; that needs the off-machine copy.
4. **A test restore every quarter** (one was done on 2026-12-02).

## Setup still to do (needs an admin PowerShell)

The reports app reads with the read-only `reports_app` login (`sql/05_access.sql`); its password is in Credential Manager under `datawarehouse-postgres` / `reports_app` and goes into the app's `.env` as `DATAWAREHOUSE_URL`.

PostgreSQL currently runs as a plain process started by `pg_ctl`, so it stops if
the server restarts. To make it a Windows service, using the same data, nothing
rebuilt:

```powershell
# 1. Stop the running process (no admin needed)
D:\DataWarehouse\pgsql\bin\pg_ctl.exe -D D:\DataWarehouse\pgdata stop

# 2. In an admin PowerShell: let the service account use the data, register, start
icacls D:\DataWarehouse\pgdata /grant "NT AUTHORITY\NetworkService:(OI)(CI)F"
D:\DataWarehouse\pgsql\bin\pg_ctl.exe register -N DataWarehousePostgres -U "NT AUTHORITY\NetworkService" -D D:\DataWarehouse\pgdata -S auto -o "-p 5432"
Start-Service DataWarehousePostgres
```

Then schedule the hourly run. It runs as `svc-datawarehouse` (below), never as a person:
a person's password changes, and the task silently stops starting.

```powershell
$action  = New-ScheduledTaskAction -Execute "C:\Python314\python.exe" -Argument 'D:\DataWarehouse\run_hourly.py' -WorkingDirectory D:\DataWarehouse
$trigger = New-ScheduledTaskTrigger -Once -At 5:30am -RepetitionInterval (New-TimeSpan -Hours 1)   # every hour at :30
Register-ScheduledTask -TaskPath "\DataWarehouse\" -TaskName "Hourly load" -Action $action -Trigger $trigger -User "SERVER-APP1\svc-datawarehouse" -Password (Read-Host "Password for svc-datawarehouse")
```

`run_hourly.py` writes each load's output to its own file in `D:\DataWarehouse\logs`, so
a failed run leaves more than "0x1" in Task Scheduler.

The task was called `\DataWarehouse\Paylocity ingest` until 2026-12-02, when it started
running every load. The Reports app starts it by name for Refresh Data
(`WAREHOUSE_INGEST_TASK` in its `.env`), so the two must be renamed together.

### The schedule

**One task runs every load, in order** (`run_hourly.py`, written 2026-12-02): the Total ETO
copy first, then the Paylocity load, whose last step is the refresh of dimensions and
facts. That way the refresh always reads a Total ETO copy made a moment earlier.

No step can stop another. Each runs as its own process with its own log
(`logs\total_eto_copy.log`, `logs\paylocity_ingest.log`) and a time limit (15 and 40
minutes). A step that fails, crashes, hangs or cannot start is noted in
`logs\run_hourly.log` and the next one still runs. To add a load, add a line to `STEPS`
in `run_hourly.py`. `python run_hourly.py --list` shows the steps and runs nothing.

Refresh Data in the Reports app starts this same task and waits for it, so a refresh
someone asks for now also re-copies Total ETO first (about 10 seconds).

Paylocity drops `current_job_hours` on the SFTP at **06:01 Eastern** (`temp_punches` at
05:05), every day. The load must start **after** that: a run before it loads the previous
day's file, so the hours are a day staler than they need to be.

Since 11/16 the task **runs every hour at :30** (daily trigger, repeat every 1 hour for 1
day). The 06:30 run takes the morning's file and 07:30 is a free retry, so
`expected_job.due_by` is 08:00: an alert only fires when neither worked. Each run with
nothing new still rebuilds the facts (about 10 seconds).

Why not once a day: it was, at 06:30, with "Synchronize across time zones" on. That stores
the start as a fixed UTC time, so when EST began on 11/1 the task moved to 05:30, before the
06:01 file, and every load took the previous day's file until 11/16. Hourly runs are immune:
whichever hour it lands on, the next run is never more than an hour after the file. If it
ever goes back to once a day, untick "Synchronize across time zones" (trigger > Edit); a
`StartBoundary` ending in an offset such as `-05:00` means it is still synchronized.

### The service account (set up 2026-11-13)

A **local** account is enough: SFTP and Postgres both sign in with stored passwords,
and every path is on `D:`. In an admin PowerShell on SERVER-APP1:

```powershell
$pw = Read-Host -AsSecureString "Password"
New-LocalUser -Name svc-datawarehouse -Password $pw -FullName "DataWarehouse ingest service" -Description "Runs the DataWarehouse Paylocity ingest task" -PasswordNeverExpires -AccountNeverExpires
icacls D:\DataWarehouse /grant "svc-datawarehouse:(OI)(CI)M"
```

**Python packages must be installed for all users.** A plain `pip install` as yourself
puts them in your own profile, which the service account can't see ("No module named
keyring"). In the admin PowerShell, ignore your user folder so pip doesn't report
"already satisfied":

```powershell
$env:PYTHONNOUSERSITE = "1"
C:\Python314\python.exe -m pip install -r D:\DataWarehouse\ingest\requirements.txt
```

**Store the passwords with `cmdkey`, in a window running as the account:**

```
runas /user:SERVER-APP1\svc-datawarehouse cmd
cmdkey /generic:datawarehouse-paylocity-sftp /user:paylocity /pass
cmdkey /generic:datawarehouse-postgres /user:dw_loader /pass
```

Not `python -m keyring set`: under `runas` it saved them for that window's session
only. The window's own test runs worked, and the scheduled run failed with "No SFTP
password stored". `cmdkey /list` must show both with no "Saved for this logon only".
The prompts ignore pasting, so type the passwords. Check from a **new** `runas` window
(prints lengths, not passwords):

```
C:\Python314\python.exe -c "import keyring; print(len(keyring.get_password('datawarehouse-paylocity-sftp','paylocity') or ''), len(keyring.get_password('datawarehouse-postgres','dw_loader') or ''))"
```

Then `--dry-run` (signs in to SFTP and lists files, touches nothing), then the task's
**Run**, and `integration.batch` should get a `succeeded` row.

## Monitoring (2026-11-13)

`sql/07_monitoring.sql` answers "is a load **missing**?". A task that never starts
writes no failed row, so checking for failures alone saw nothing for three days.

- `integration.expected_job`: one row per job to watch. `job_name` is the tag the job
  writes into `integration.batch`, and `due_by` is the Eastern time it must have
  succeeded by on business days. To watch a new job, insert a row.
- `dimension.date.is_holiday`: company holidays, so the day after one isn't flagged
  (nobody punched, so the hours legitimately stop the day before). Mark each year's:
  `UPDATE dimension.date SET is_holiday = true, holiday_name = 'Thanksgiving' WHERE date = '2026-11-26';`
- `integration.job_health`: per job, the last run, the last success, the latest
  business-day deadline (`due_since`), whether it was missed (`is_overdue`), and the day
  the data should reach (`expected_data_through`).

The reports app reads `JobHealth` every hour (source `warehouse_load`). When a job is
overdue, or the hours are behind `expected_data_through`, the Dashboard's Data Sync card
turns red, Job Details and Monthly ETC show a banner with the reason, and, if
`DATA_ALERT_TEAMS_WEBHOOK_URL` is set in the app's `.env`, Teams gets one post per
business day until it clears, then a "current again" post.

Check by hand:

```sql
SELECT * FROM integration.job_health;
```

## Day to day

```sql
-- Recent runs
SELECT batch_id, started_at, finished_at, status, counts, error_message
FROM integration.batch ORDER BY batch_id DESC LIMIT 20;

-- Anything stuck or failed
SELECT file_id, report_key, remote_path, status, error_message, local_path
FROM integration.source_file WHERE status IN ('downloaded', 'failed');

-- The latest file of each report
SELECT * FROM raw_paylocity.latest_file;

-- Read a report's rows
SELECT d.row_json ->> 'Employee Id' AS employee_id,
       d.row_json ->> 'Job Title'   AS job_title
FROM raw_paylocity.data_row AS d
JOIN raw_paylocity.latest_file AS l USING (file_id)
WHERE d.report_key = 'employee_information';
```

**Reload a report with a different header row** (e.g. `temp_labor`, a printed report
whose header isn't row 1): set its `header_row`, then set its files back to
`downloaded`. The next run reloads them from wherever they are, unless purged:

```sql
UPDATE integration.source_report SET header_row = 8 WHERE source = 'paylocity' AND report_key = 'temp_labor';
UPDATE integration.source_file SET status = 'downloaded'
WHERE source = 'paylocity' AND report_key = 'temp_labor' AND status = 'loaded' AND purged_at IS NULL;
```

**Deploy a code change:** copy `ingest\paylocity_ingest.py` to `D:\DataWarehouse\ingest\`.
`D:\DataWarehouse\ingest\settings.toml` is the live settings file, so carry changes over by hand.

**Try it without touching anything:**
```powershell
python ingest\paylocity_ingest.py --dry-run            # list the SFTP server only
python ingest\paylocity_ingest.py --inspect file.xlsx  # how a local file would load
python -m unittest discover -s ingest                  # tests
```
