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
   scheduled every hour at :30 (Task Scheduler `\DataWarehouse\Paylocity ingest`; see "The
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
sql/      01_schema.sql             tracking tables ("Integration") and raw layer ("RawPaylocity")
          02_paylocity_staging.sql  typed staging views ("Paylocity")
          03_dimensions.sql         "Dimension"."Date", "Dimension"."Employee" and its load, "Reference" (family → team)
          04_facts.sql              "Fact"."JobHours", its load, and "Integration"."RefreshWarehouse"()
          05_access.sql             read-only login for the reports app (reports_app)
          06_people.sql             people's Windows sign-in roles
          07_monitoring.sql         expected jobs, holidays, "Integration"."JobHealth" (see Monitoring)
          (all safe to re-run; apply in order)
checks/   read-only queries to run after a change or when something looks off (temp_punches.sql)
ingest/   paylocity_ingest.py, its settings and tests
```

Schemas are grouped by layer: raw schemas start with `Raw` (`"RawPaylocity"`, later
`"RawTotalEto"`), staging schemas are named after the source (`"Paylocity"`), and the
model is `"Dimension"` and `"Fact"`. It's all one database on purpose: Postgres can't
join across databases in a query.

## Layers

| Layer | Schema | What it holds |
|---|---|---|
| Raw | `"RawPaylocity"` | `"FileRow"`: every row of every file as delivered, as JSON keyed by the sheet's own headers. Never interpreted, so a new or changed report never breaks the load |
| Staging | `"Paylocity"` | One view per report, typed (dates, numbers, true/false) with parsed codes beside the original text. Source-faithful: no business rules beyond picking the authoritative file for each year of hours |
| Reference | `"Reference"` | Small lookups we own, not delivered by a source: `"Team"` and `"PositionFamilyTeam"`. Edited by hand; seeded only when a row is missing |
| Dimensions | `"Dimension"` | `"Date"` (2015–2035) and `"Employee"`: full history, a new version whenever a tracked attribute changes, soft delete when someone leaves the roster. Every dimension has an Unknown row, key -1 |
| Facts | `"Fact"` | `"JobHours"`: one row per Paylocity punch, keyed to the employee version in effect on the work date, Travel relabelled (Not Defined → Concord, TRAVEL → Travel), plus the pre-Paylocity migration snapshot unpivoted to one row per job and section-function (Employee Unknown, date 2025-01-31). Punches are loaded by replacing whole years, since they have no ID. **Total with `WHERE NOT "SupersededBySnapshot"`**: January 2025 punches on snapshot jobs are already inside the snapshot. See [HOURS-RULES.md](HOURS-RULES.md) |

**In medallion terms** (the same layering, different vocabulary):

| Medallion | Here | Why it's this |
|---|---|---|
| Bronze | `"RawPaylocity"` + the file archive | As delivered, append-only, every version kept |
| Silver | `"Paylocity"` staging views | Typed, cleaned, source rules applied. Views, not tables: the data is small, so nothing needs storing, but the layer still exists so parsing and source fixes live in one place |
| Gold | `"Dimension"` + `"Fact"` | The Kimball dimensional model people and tools query |
| (outside the layers) | `"Integration"` | Load tracking, settings and refresh functions |

The schemas keep their descriptive names rather than Bronze/Silver/Gold; this table is the translation.

The loader refreshes dimensions and facts at the end of every run by calling
`"Integration"."RefreshWarehouse"()`, all or nothing. To refresh by hand:
`SELECT "Integration"."RefreshWarehouse"();`

**Employee history** starts at the first roster in Paylocity's current report layout
(2026-10-02 14:31 UTC), set in `"Integration"."DimensionLoad"`. Earlier rosters had a
different position column, which would have looked like a position change for everyone.
Hours dated before the history starts are keyed to the employee's earliest version.

Still to come: a job dimension matched to Total ETO's job master (punches keep
`"JobCode"` / `"JobNumber"` until then).

### Employee department, position family and team (2026-12-02)

`"Dimension"."Employee"` carries ten more tracked attributes. A change in any of them starts
a new version, like the others.

| Column | What it is | Filled from |
|---|---|---|
| `"PositionFamilyCode"`, `"PositionFamily"` | The family the person's position is in | Paylocity's Position_Families report, as it stood when the roster was taken. A code in several families: 500 (Service) decides, otherwise the lowest number. Family 100 (Leadership) is used only when it is the code's only family |
| `"TeamCode"`, `"Team"` | Where the person sits by reporting line. **The column to use when a report says "department" or "team"** | The team rule (below) and `"Reference"."PositionFamilyTeam"` |
| `"BillingGroup"` | The team's group: Engineering, Shop, PM, ... | `"Reference"."Team"` |
| `"Department"`, `"HireDate"`, `"TerminationDate"`, `"EmploymentStatus"` | HR's own record | **NULL today.** The roster report doesn't carry them; they fill in on the first file that has columns headed exactly `Department`, `Hire Date`, `Termination Date`, `Employment Status` |
| `"IsTeamOverride"` | The team was set by hand, not by the rule | **NULL today.** Hand-set teams live in the reports app and aren't copied here yet |

**The team rule** is the reports app's (`apps/reports/src/lib/team-resolution.ts`), in SQL as
`"Dimension"."ResolveEmployeeTeam"(roster file, families file)`: Leadership gets no team;
everyone else takes the team of their branch head (follow "reports to" upward until the next
person up is Leadership or missing); if the branch head's family has no team, the person's own
family decides. Because a team depends on the people above, someone's team can change, and
start a new version, when only their manager's record changed.

**Which team a family means** is data now: `"Reference"."PositionFamilyTeam"` (family → team)
and `"Reference"."Team"` (team → name and billing group). They were seeded from the reports
app's code, which still has its own copy: change both until the app reads these.

**Known gaps** against the reports app, until its data is copied here: position-family
overrides (codes Paylocity's report lacks) and a team set by hand on one person. Checked
read-only against the live roster on 2026-12-02: of 87 active people, 77 get a team (all
through their branch head), 5 are Leadership, and 5 get none. Across the 87, 3 have no
position code and 4 have a code that is in no family.

**To apply:** as `dw_loader`, `02_paylocity_staging.sql`, `03_dimensions.sql`, `04_facts.sql`;
then `05_access.sql` as an admin (the new `"Reference"` schema needs its read grant). The next
load then gives every employee a new version carrying the new attributes. To have the history
since 2026-10-02 show them too, run once:

```sql
SELECT "Integration"."RebuildEmployeeHistory"();
```

It replays every roster and reloads the job hours in one transaction. Every `"EmployeeKey"`
is issued again, so check first that nothing outside `"Fact"."JobHours"` has stored one.

Staging views: `"EmployeeInformation"` (current roster), `"EmployeeInformationSnapshot"`
(every daily roster), `"JobHours"`, `"TempPunch"`, `"PaidExpense"` (all daily files combined, overlap
removed), `"PositionFamily"` (latest file), `"PositionFamilySnapshot"` (every file), `"HiringPosition"`. Which file owns
which years of hours is the `"Paylocity"."JobHoursSource"` table; add a row when a new
yearly archive file appears.

### Temp and contractor punches

Paylocity's Job Hours report cannot carry temp employees, so their hours come from a
second report: **PunchDetail for the TEMPS group**, delivered daily as
`/temp_punch_report/Temp Punches.xls` (report key `temp_punches`). It differs from the Job
Hours files in three ways, all handled in `"Paylocity"."TempPunch"`:

- **The header is on sheet row 5**, under four preamble rows. `"Integration"."SourceReport"`
  holds `"HeaderRow" = 5` for it (set in `02_paylocity_staging.sql`). A report's header row
  must be set *before* its first file loads; changing it later means reloading the files
  (see Day to day).
- **One row per clock-in and clock-out**, with a regular and an overtime duration instead of
  a total. A punch's hours are the two added. Lunch gaps and punches with no Out are 0 hours.
- **Names, not an Employee Id.** `"TempPunch"` carries `"EmployeeName"` (first and last), and
  `"EmployeeId"` is NULL. If Paylocity adds an `Employee Id` (or `Employee ID`) column, it
  flows through to `"EmployeeId"` here and in `"Fact"."JobHours"` with no change. Until then
  the reports app matches the name to its own roster.

`"Paylocity"."JobHours"` projects the non-zero punches onto the Job Hours shape, so they load
into `"Fact"."JobHours"` with `"SourceReport" = 'temp_punches'`, the person's name in
`"EmployeeName"`, no Travel, and `"EmployeeKey"` -1 (temps are not in the roster). They are
additive to `current_job_hours`, not a competing owner of the year: the `"Layout"` column of
`"JobHoursSource"` says which layout a report has (`job_hours` or `punch_detail`). Like the
other punches they are replaced a whole year at a time, from the latest file only.

Rows with no job, phase or function load as they are, with NULL codes. Fixing them is a
Paylocity correction, not a warehouse one. `checks/temp_punches.sql` lists them, the open
punches, the file's age, and any column Paylocity renames (a renamed hours column makes
`"Hours"` NULL, not 0, so it can't pass as "nobody worked").

**To apply** (both files are safe to re-run): `02_paylocity_staging.sql`, then
`04_facts.sql`, then `SELECT "Integration"."RefreshWarehouse"();`, then run
`checks/temp_punches.sql`. Run the two files **as `dw_loader`**: signed in as yourself, start
the session with `SET ROLE dw_loader;`. Objects created under your own login are owned by
you, and the loader (which is not a superuser) can't read a view you own, so the next daily
load would fail with "permission denied".

## Naming

Schemas, tables and columns are PascalCase, which in Postgres means **every
reference is double-quoted**:

```sql
SELECT "ReportKey", "RowsLoaded" FROM "Integration"."SourceFile" WHERE "Status" = 'loaded';
```

Unquoted, Postgres lowercases the name (`Integration.SourceFile` becomes `integration.sourcefile`)
and reports that it doesn't exist. Values (report keys like `current_job_hours`,
statuses like `loaded`) are data and stay lowercase. The database name is quoted
in SQL too (`"DataWarehouse"`), but not in connection strings.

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

Remember the naming rule: PascalCase names need double quotes, e.g. `SELECT * FROM "Fact"."JobHours" LIMIT 10;`.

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
| 3. Load | Each spreadsheet goes into `"RawPaylocity"."FileRow"`, one `jsonb` row per sheet row. PDFs are `skipped`; a file whose exact bytes were already loaded is a `duplicate` |
| 4. Archive | Loaded, skipped and duplicate files move from incoming to archive |
| 5. Refresh | `"Integration"."RefreshWarehouse"()` loads the dimensions and facts from staging, all or nothing |
| 6. Purge | Archived files older than `archive_days` (365) are deleted; their rows stay in the database. PDFs, which are never loaded, are kept forever (`unloaded_archive_days = 0`) |

Every file is tracked in `"Integration"."SourceFile"` and every run in `"Integration"."Batch"`. A
file that fails to load stays in incoming and is retried next run, and the run
exits non-zero so the scheduled task shows as failed. New reports need no code
change: their first file adds a row to `"Integration"."SourceReport"`.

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
| Reports app (`apps/reports`), hours import | `\\SERVER-DC1\ClientApps\SFTP\hours\` (`JOB_HOURS_LOCAL_PATH`) | Repointed to `"Fact"."JobHours"` when `DATAWAREHOUSE_URL` is set. **Broken until deployed** |
| Reports app, hourly roster sync | `...\employees\Employee_Information.xlsx` (`PAYLOCITY_EMPLOYEES_LOCAL_PATH`) | Repointed to `"Dimension"."Employee"` (current rows). **Broken until deployed** |
| Reports app, position families | `...\position_family_reports\Position_Families.xlsx` | Repointed to `"Paylocity"."PositionFamily"`. **Broken until deployed** |
| Reports app, position-family overrides | `...\Position_Families_Overrides.xlsx` | Moved into the reports app (2026-10-28): set on Data Management. The file is no longer read |
| Power BI "Job Hours Report - Management Level" | SharePoint `SDC-PowerBIIntegration` workbooks | **Frozen** at 2026-10-04; being retired |
| `apps/reports/scripts/etl_job_hours.py`, `check-graph-auth.ts` | SharePoint via Microsoft Graph | Manual scripts; stale, retire |
| ETC Planner `.env` `JOB_HOURS_LOCAL_PATH` | OneDrive copy of the SharePoint folder | Setting unused by its code; remove |

Power BI also reads Job Sales, Job Ledger and Project Planner workbooks from that
SharePoint site. Those aren't on the SFTP server, so check whether the same flow fed them.

## Open item: backups (not set up yet)

Nothing under `D:\DataWarehouse` is backed up, and since the 2026-10-04 cut-over it holds
the only copies of the Paylocity data: the database (`pgdata`) and the original files
(`paylocity\archive`). A disk failure on SERVER-APP1 would lose that history for good.

Recommended (logged 2026-10-04, not yet done):

1. **Nightly database dump**, after the 06:30 load, e.g. 07:30:
   `pg_dump -h localhost -U postgres -Fc -f <backup folder>\DataWarehouse_yyyymmdd.dump DataWarehouse`
   (custom format: compressed, restorable table by table with `pg_restore`).
2. **Copy the archive folder** (`D:\DataWarehouse\paylocity\archive`) to the same backup location.
3. **The backup location must be off this machine:** a file share on another server, or cloud
   storage. Keep at least 30 daily dumps plus month-end dumps for a year.
4. **Test a restore** into a scratch database once, then quarterly.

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

Then schedule the daily run. It runs as `svc-datawarehouse` (below), never as a person:
a person's password changes, and the task silently stops starting.

```powershell
$action  = New-ScheduledTaskAction -Execute "C:\Windows\System32\cmd.exe" -Argument '/c C:\Python314\python.exe D:\DataWarehouse\ingest\paylocity_ingest.py --settings D:\DataWarehouse\ingest\settings.toml >> D:\DataWarehouse\logs\paylocity_ingest.log 2>&1' -WorkingDirectory D:\DataWarehouse\ingest
$trigger = New-ScheduledTaskTrigger -Once -At 5:30am -RepetitionInterval (New-TimeSpan -Hours 1)   # every hour at :30
Register-ScheduledTask -TaskPath "\DataWarehouse\" -TaskName "Paylocity ingest" -Action $action -Trigger $trigger -User "SERVER-APP1\svc-datawarehouse" -Password (Read-Host "Password for svc-datawarehouse")
```

The script prints its log to the console, so the `cmd /c … >> …log 2>&1` wrapper is what
keeps it: without it a failed run leaves only "0x1" in Task Scheduler.

### The schedule

Paylocity drops `current_job_hours` on the SFTP at **06:01 Eastern** (`temp_punches` at
05:05), every day. The load must start **after** that: a run before it loads the previous
day's file, so the hours are a day staler than they need to be.

Since 11/16 the task **runs every hour at :30** (daily trigger, repeat every 1 hour for 1
day). The 06:30 run takes the morning's file and 07:30 is a free retry, so
`"ExpectedJob"."DueBy"` is 08:00: an alert only fires when neither worked. Each run with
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
**Run**, and `"Integration"."Batch"` should get a `succeeded` row.

## Monitoring (2026-11-13)

`sql/07_monitoring.sql` answers "is a load **missing**?". A task that never starts
writes no failed row, so checking for failures alone saw nothing for three days.

- `"Integration"."ExpectedJob"`: one row per job to watch. `"JobName"` is the tag the job
  writes into `"Integration"."Batch"`, and `"DueBy"` is the Eastern time it must have
  succeeded by on business days. To watch a new job, insert a row.
- `"Dimension"."Date"."IsHoliday"`: company holidays, so the day after one isn't flagged
  (nobody punched, so the hours legitimately stop the day before). Mark each year's:
  `UPDATE "Dimension"."Date" SET "IsHoliday" = true, "HolidayName" = 'Thanksgiving' WHERE "Date" = '2026-11-26';`
- `"Integration"."JobHealth"`: per job, the last run, the last success, the latest
  business-day deadline (`"DueSince"`), whether it was missed (`"IsOverdue"`), and the day
  the data should reach (`"ExpectedDataThrough"`).

The reports app reads `JobHealth` every hour (source `warehouse_load`). When a job is
overdue, or the hours are behind `"ExpectedDataThrough"`, the Dashboard's Data Sync card
turns red, Job Details and Monthly ETC show a banner with the reason, and, if
`DATA_ALERT_TEAMS_WEBHOOK_URL` is set in the app's `.env`, Teams gets one post per
business day until it clears, then a "current again" post.

Check by hand:

```sql
SELECT * FROM "Integration"."JobHealth";
```

## Day to day

```sql
-- Recent runs
SELECT "BatchId", "StartedAt", "FinishedAt", "Status", "Counts", "ErrorMessage"
FROM "Integration"."Batch" ORDER BY "BatchId" DESC LIMIT 20;

-- Anything stuck or failed
SELECT "FileId", "ReportKey", "RemotePath", "Status", "ErrorMessage", "LocalPath"
FROM "Integration"."SourceFile" WHERE "Status" IN ('downloaded', 'failed');

-- The latest file of each report
SELECT * FROM "RawPaylocity"."LatestFile";

-- Read a report's rows
SELECT d."RowJson" ->> 'Employee Id' AS "EmployeeId",
       d."RowJson" ->> 'Job Title'   AS "JobTitle"
FROM "RawPaylocity"."DataRow" AS d
JOIN "RawPaylocity"."LatestFile" AS l USING ("FileId")
WHERE d."ReportKey" = 'employee_information';
```

**Reload a report with a different header row** (e.g. `temp_labor`, a printed report
whose header isn't row 1): set its `"HeaderRow"`, then set its files back to
`downloaded`. The next run reloads them from wherever they are, unless purged:

```sql
UPDATE "Integration"."SourceReport" SET "HeaderRow" = 8 WHERE "Source" = 'paylocity' AND "ReportKey" = 'temp_labor';
UPDATE "Integration"."SourceFile" SET "Status" = 'downloaded'
WHERE "Source" = 'paylocity' AND "ReportKey" = 'temp_labor' AND "Status" = 'loaded' AND "PurgedAt" IS NULL;
```

**Deploy a code change:** copy `ingest\paylocity_ingest.py` to `D:\DataWarehouse\ingest\`.
`D:\DataWarehouse\ingest\settings.toml` is the live settings file, so carry changes over by hand.

**Try it without touching anything:**
```powershell
python ingest\paylocity_ingest.py --dry-run            # list the SFTP server only
python ingest\paylocity_ingest.py --inspect file.xlsx  # how a local file would load
python -m unittest discover -s ingest                  # tests
```
