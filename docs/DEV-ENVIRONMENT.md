# Development environment

How to run **your own build** of SDC Reports on your own machine, against a
throwaway database, without touching production or any company system.

> **Scope.** This covers **SDC Reports** (`apps/reports`), the app that owns a
> MySQL database through Prisma and holds Employees, Projects, Monthly ETC, the
> Standard Sheet, Hours, Job Cost, Build Readiness and Cash Flow. Other apps are
> listed under [What is not covered](#what-is-not-covered).

- **Time to first login:** about 10 minutes, most of it `npm install`.
- **Needs:** Node 22+, Docker Desktop, Git. Nothing else, and no company VPN,
  credentials or network shares.
- **Test data:** [DEV-TEST-DATA.md](DEV-TEST-DATA.md) — including a guide you can
  hand to an AI assistant to build larger datasets.

---

## 1. Quick start

From the repo root:

```bash
git clone https://github.com/steven-douglas-corporation/SDC-Tools.git
cd SDC-Tools
git switch -c feat/my-change master        # always work on a branch off master

# 1. the database
docker compose -f docker-compose.dev.yml up -d --wait

# 2. the app
cd apps/reports
npm install
cp .env.dev.example .env                   # see the warning below if you already have a .env
npx prisma migrate deploy                  # create the tables (all migrations)
npm run db:seed-dev                        # baseline data + one login per role
npm run db:tracker-migrate -- --dev-logins # Project Tracker schema (PostgreSQL) + its two dev logins
npm run dev                                # http://localhost:4006
```

Sign in at <http://localhost:4006> with any of these (password **`devpass123`**):

| Email | Role | Use it to test |
|---|---|---|
| `elt@dev.local` | ELT | everything — the all-access role |
| `manager@dev.local` | MANAGER | manager-level editing, ETC submission |
| `pm@dev.local` | PM | project-execution pages |
| `sales@dev.local` | SALES | what Sales can and cannot see |
| `all@dev.local` | ALL | the lowest-privilege role |

> **Already have an `apps/reports/.env`?** `cp -n` leaves it alone, which is
> what you want. Move it aside (`mv .env .env.prod-like`) before copying the dev
> profile, and move it back when you are done. **Never** run the seed or the dev
> server with production values in `.env`; see [Safety](#4-safety-what-stops-a-dev-build-reaching-production).

### Daily use

```bash
docker compose -f docker-compose.dev.yml up -d      # start the database (data persists)
npm run dev --prefix apps/reports                   # start the app
docker compose -f docker-compose.dev.yml down       # stop the database, keep the data
docker compose -f docker-compose.dev.yml down -v    # stop and DELETE the data (full reset)
```

**Reset to a clean baseline:** `down -v`, then `up -d --wait`, `prisma migrate
deploy`, `npm run db:seed-dev`. The seed is also safe to re-run on its own; it
rewrites only the rows it owns.

After pulling changes that add a migration, run `npx prisma migrate deploy`
again. After editing `schema.prisma`, use `npx prisma migrate dev --name <what>`.

---

## 2. Development vs production

| | Production | Your dev environment |
|---|---|---|
| Where it runs | `SERVER-APP1`, PM2, auto-deployed from `master` within ~5 min | Your machine, started by hand |
| Port | 4006 | 4006 (same, so links and the shell behave) |
| Database | MySQL on the server, real company data | MySQL 8 in Docker, `127.0.0.1:3317`, database `sdc_reports_dev`, **seeded fake data**. For real numbers, read the DataWarehouse (see [Real data](#real-data-read-the-datawarehouse)) |
| Project Tracker database | Not deployed yet | PostgreSQL 16 in Docker, `127.0.0.1:5437`, database `sdc_dev`, schema `tracker`, **empty** until you add rows |
| Sign-in | Entra ID SSO via the Scheduler broker, plus credentials | Credentials only (`*@dev.local`) |
| Total ETO parts lines (parts cost, left-to-invoice, parts list) | Live SQL Server over the LAN | **Faked**: generated PO lines (`SDC_DEV_FAKE_ETO=1`, see [DEV-TEST-DATA.md](DEV-TEST-DATA.md#3-faux-eto-and-bom-data)) |
| Total ETO BOM tree (Job Details > Procurement) | Live SQL Server | **Faked** from the same PO lines (`SDC_DEV_FAKE_ETO=1`, [`dev-fake-bom.ts`](../apps/reports/src/lib/dev-fake-bom.ts)) |
| Total ETO job mirror, cash-flow queries | Live SQL Server | **Not connected**; BOM dashboard is seeded instead |
| Power BI / Fabric | Service principal | **Not connected** |
| DataWarehouse (Postgres) | Hours, roster, position families, job postings | Read-only through the `reports_dev` login when `DATAWAREHOUSE_URL` is set ([tools/data-warehouse/README.md](../tools/data-warehouse/README.md)). Blank in the seeded profile, where hours are seeded directly and job postings are faked (`SDC_DEV_FAKE_HIRING=1`) |
| Paylocity / inventory workbooks | Files on the share | **Not read**; paths unset |
| Scheduler integration | Live, database `sdc_scheduler` | **Local only**: database `sdc_scheduler_dev` in the same MySQL container, made-up schedules, and the old Scheduler run by hand on 4003 when you need it ([Scheduler module](#scheduler-module-side-by-side-rig)) |
| Hourly auto-refresh + *Refresh Data* | On | **Off** (`SDC_DEV_DISABLE_SYNC=1`) |
| `NODE_ENV` | `production` (built with `next build`) | `development` (Turbopack, hot reload) |
| Deploys | Merge to `master` | **Nothing you do here deploys.** Open a pull request |

The practical consequence: in production a page is filled by a sync from a
company system. In dev **you put the rows in the app's database yourself**; that
is what the seed and [DEV-TEST-DATA.md](DEV-TEST-DATA.md) are for. For real
numbers, read the DataWarehouse.

### Real data: read the DataWarehouse

Seeded data cannot show a problem that only real data has (an hours code nobody
mapped, a job with years of history), so a fix built against it can be wrong and
still look right. When the work is checking numbers, reports or calculations,
check them against the DataWarehouse, through its read-only `reports_dev` login
(added 2026-11-15, see [tools/data-warehouse/README.md](../tools/data-warehouse/README.md)).

A dev clone never connects to the production Reports database, read-only or
otherwise. The rule for where data lives (direction set 2026-11-20):

| Kind of data | Examples | Lives in |
|---|---|---|
| What the app needs to run | Users, sessions, role permissions, saved views, refresh locks | The app's own database only |
| Business data from another system | Paylocity hours and roster, Total ETO jobs and parts | The DataWarehouse |
| Source data entered in the app | Monthly ETC, quoted hours, change quotes, Standard Fees pools, the Profitability Rate Matrix | The app's database, where it is entered, **and copied into the DataWarehouse** |

Reporting and dev read business data and the copied source data from the
warehouse, never from the app's production database.

**What the warehouse has today:** Paylocity punches (`"Fact"."JobHours"`), the
roster, position families and job postings.

**What it does not have yet:** anything entered in Reports. The copy of that
source data into the warehouse is **not built** (as of 2026-11-20). Until it is,
a figure that depends on it (quoted hours, ETC, a job's type or status, the
pre-2025 hours snapshot) cannot be reproduced on a dev machine. Compare with the
live app instead, and say in the pull request which figures you could not check.

To use it, put the `reports_dev` connection string in `DATAWAREHOUSE_URL` in
your own `apps/reports/.env`. The password is in Credential Manager, not in any
file in this repo.

- Keep `SDC_DEV_DISABLE_SYNC=1`. With the warehouse connected, a refresh would
  load real hours and the real roster over your seeded rows.
- The simplest check is a read-only query against the warehouse from a script,
  compared with what your change produces.
- The data is confidential. Do not paste real names, hours or dollar amounts
  into a prompt, a commit, a test fixture or a screenshot (see
  [SECURITY.md](../SECURITY.md)).

---

## 3. The pieces

| File | What it is |
|---|---|
| [`docker-compose.dev.yml`](../docker-compose.dev.yml) | A MySQL 8 container (loopback-only, port 3317, `--lower-case-table-names=1`) for Reports' own tables, and a PostgreSQL 16 container (loopback-only, port 5437) for modules that keep their data there |
| [`apps/reports/scripts/tracker/migrate.ts`](../apps/reports/scripts/tracker/migrate.ts) | `npm run db:tracker-migrate`. Applies the Project Tracker's numbered SQL migrations once each, in order. `--dev-logins` also creates the `tracker_app` and `tracker_forecast` logins and refuses any database host but this machine |
| [`apps/reports/scripts/tracker/migrate-server.ps1`](../apps/reports/scripts/tracker/migrate-server.ps1) | The same migrations, applied to the company PostgreSQL server by an administrator. Asks for the password with the typing hidden; `-PrintSql` shows what it would run and sends nothing |
| [`apps/reports/scripts/tracker/run-forecast.ts`](../apps/reports/scripts/tracker/run-forecast.ts) | `npm run tracker:forecast`. Runs the tracker's forecast as its own process, as the nightly job will |
| [`apps/reports/.env.dev.example`](../apps/reports/.env.dev.example) | The dev profile. Every real-system credential is left blank on purpose |
| [`apps/reports/prisma/seed-dev.ts`](../apps/reports/prisma/seed-dev.ts) | Baseline dataset. Deterministic, idempotent, refuses non-local databases |
| `SDC_DEV_DISABLE_SYNC` | The switch in `instrumentation.ts` and `refresh-service.ts` that stops the auto-refresh |
| `SDC_DEV_FAKE_ETO` | Serves generated parts lines from [`src/lib/dev-fake-eto.ts`](../apps/reports/src/lib/dev-fake-eto.ts), and a BOM built from them by [`src/lib/dev-fake-bom.ts`](../apps/reports/src/lib/dev-fake-bom.ts), instead of querying Total ETO |
| `SDC_DEV_FAKE_HIRING` | Serves sample Paylocity job postings from [`src/lib/dev-fake-hiring.ts`](../apps/reports/src/lib/dev-fake-hiring.ts) instead of reading the DataWarehouse |
| [`prisma/dev-data/build-readiness.ts`](../apps/reports/prisma/dev-data/build-readiness.ts) | Faux BOM / Build Readiness snapshots |

**Why `--lower-case-table-names=1`.** Reports' migrations were generated on
Windows MySQL, which lowercases table names (`user` for `User`). Linux MySQL
defaults to case-sensitive and that setting can only be chosen when the data
directory is first created. If you ever see `Table 'sdc_reports_dev.user'
doesn't exist`, your volume was created without it: `down -v` and start again.

**Why port 3317.** Clear of a MySQL already on 3306 and of the Scheduler's own
dev containers (3306/3307, in `SDC_Scheduler/docker-compose.local.yml`).

### The Project Tracker's database

The tracker is a module of Reports that keeps its data in PostgreSQL, not in Reports' MySQL
(see [apps/reports/docs/MODULES.md](../apps/reports/docs/MODULES.md)). The dev profile gives it
three connection strings, and they are deliberately different logins:

| Setting | Login | Can do |
|---|---|---|
| `TRACKER_ADMIN_DATABASE_URL` | `postgres` | Everything. Used only by `npm run db:tracker-migrate` |
| `TRACKER_DATABASE_URL` | `tracker_app` | What the app does: read everything, write everything except forecasts |
| `TRACKER_ENGINE_DATABASE_URL` | `tracker_forecast` | Writing forecasts, which the app does after every change and the forecast job does nightly: read everything, write only forecasts |

After pulling changes that add a file to `apps/reports/db/tracker/migrations`, run
`npm run db:tracker-migrate` again. A migration that has been applied is never re-run, so a
schema change is always a new numbered file. Until you do, the tracker's pages say the database
needs an update and name the missing files.

The tracker's screens are at `/tracker`. It has no seed data: the list is empty until you add a
project. Its automated tests do not use this database:
they run PostgreSQL inside the test process and need neither Docker nor these settings.

**Why port 5437.** Clear of a PostgreSQL already on 5432.

### Scheduler module (side-by-side rig)

The Scheduler module ([apps/reports/docs/scheduler/SPEC.md](../apps/reports/docs/scheduler/SPEC.md))
is built against the old Scheduler running beside it, both on one dev database, `sdc_scheduler_dev`,
in the same MySQL container. Edit in one app, watch the other. The old app owns the schema: its
boot creates and updates the tables.

**Bring-up, in order** (from the repo root unless it says otherwise):

```bash
# 1. The container. Picks up the init script mount; your data is kept.
docker compose -f docker-compose.dev.yml up -d --wait

# 2. Once per volume: the database and its three logins. A brand-new volume does this by itself.
docker exec sdc_dev_mysql sh -c "mysql -uroot -pdevpassword < /docker-entrypoint-initdb.d/sdc-scheduler-dev.sql"

# 3. The old Scheduler on 4003. Needs SDC_Scheduler/.env (below). Its first boot creates the tables.
npm run start:scheduler            # or: cd SDC_Scheduler && node server.js

# 4. Made-up schedules (job numbers 9001-9050). Run after step 3 has booted once.
cd apps/reports
npm run db:scheduler-seed-dev

# 5. Reports with the module switched on (SCHEDULER_EXPERIMENTAL=1 from .env.dev.example).
npm run dev                        # http://localhost:4006, sign in as elt@dev.local
```

`SDC_Scheduler/.env` (gitignored) for step 3:

```ini
PORT=4003
MYSQL_HOST=127.0.0.1
MYSQL_PORT=3317
MYSQL_USER=scheduler_legacy
MYSQL_PASSWORD=devpassword
MYSQL_DATABASE=sdc_scheduler_dev
AUTH_ENABLED=false
SCHEDULER_SHARED_TOKEN=<the same string as SCHEDULER_SHARED_TOKEN in apps/reports/.env>
```

Leave everything else in that file unset: SMTP, `ETO_*`, `ETC_PLANNER_URL`,
`ETC_SHARED_DATABASE_URL`, `ANTHROPIC_API_KEY`, Teams, Turnstile and the public ports. With them
unset the old app sends no email and does not start its Total ETO, roster or hours jobs. With
`AUTH_ENABLED=false` every request is treated as an admin, so keep it to your machine: it listens
on all network interfaces, and Windows may ask whether to allow it through the firewall. Say no.

**The logins** (created by [`dev/mysql-init/sdc-scheduler-dev.sql`](../dev/mysql-init/sdc-scheduler-dev.sql),
password `devpassword`, loopback only):

| Login | Can do | Used by |
|---|---|---|
| `scheduler_read` | Read `sdc_scheduler_dev` | Reports' `SCHEDULER_DATABASE_URL`: existing pages and the module's reads |
| `reports_scheduler_svc` | Read and write rows, no schema changes | `SCHEDULER_SERVICE_DATABASE_URL`: the module's writes and the seed |
| `scheduler_legacy` | Everything, on `sdc_scheduler_dev` only | The old Scheduler, whose boot changes the schema |

**What the seed writes.** A standard schedule built from the old app's sections (05, 10, 40, 50)
with every predecessor type and the six anchors (9001); a job with a baseline that has slipped
two weeks (9004); a two-machine job (9003); one over-allocated person (Devon, on 9001 and 9004); a
template; a Sales schedule (9050); billing milestones that are ready, sent, paid, past due and
past terms; a delivered job (9006) with a service request and a work order linked to a task.
Dates are laid out around the current week, so it stays current whenever you run it. Roster rows
link to the baseline seed's `DEV` employees, so run `npm run db:seed-dev` first.

**Reset.** Re-run `npm run db:scheduler-seed-dev`. It deletes and rewrites only its own projects,
roster rows and service request, leaving anything else (and the old app's settings) alone. To start
from nothing: stop the old Scheduler, then
`docker exec sdc_dev_mysql mysql -uroot -pdevpassword -e "DROP DATABASE sdc_scheduler_dev"`,
and repeat steps 2 to 4.

**Background jobs.** `SCHEDULER_JOBS_OWNER` empty means the old app runs all of them. Locally it
only has the nightly backup (02:00), service reminders (07:00) and the email digest (09:00); the
last two do nothing without SMTP. Stop the old Scheduler when you are done with it.

### What the baseline seed creates

12 employees with a reporting line across PM, mechanical, controls, build and
wire teams; 7 jobs (Custom, Duplicate, Hybrid, Service, Complete, non-billable);
quoted/actual/ETC hours for 7 sections per job; punch-level hours for the three
previous months; ETC entries for those months **locked** and the current month
**open**. Every name contains `DEV`, so it can never be mistaken for real data.

---

## 4. Safety: what stops a dev build reaching production

1. **No credentials that can write, and none for production's own database.**
   Total ETO, Power BI, the DataWarehouse and the Scheduler are only reachable
   if you put their credentials in `.env`. The dev profile leaves them blank;
   its `SCHEDULER_*` settings point at the local `sdc_scheduler_dev` only.
   The one you may add is `reports_dev` on the DataWarehouse, which is read-only
   ([Real data](#real-data-read-the-datawarehouse)).
2. **The sync switch.** `SDC_DEV_DISABLE_SYNC=1` stops the hourly pass and makes
   *Refresh Data* refuse. Without it the app tries every source on boot and
   a sync can overwrite or purge seeded rows.
3. **The seed refuses non-local databases.** It exits unless the host in
   `DATABASE_URL` is `localhost`, `127.0.0.1` or `[::1]`.
4. **The database is bound to loopback** (`127.0.0.1:3317`), so nobody else on
   the network can reach it, and its root password is a throwaway.
5. **Nothing here deploys.** The production updater only follows `master` in the
   production checkout. Your clone is a separate directory.

Rules of thumb: never copy a production `.env` into a dev clone; never point
`DATABASE_URL` at `SERVER-APP1`; never commit `.env`, a database dump or a
spreadsheet (see [SECURITY.md](../SECURITY.md)).

---

## 5. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `port is already allocated` on 3317 | Something else holds it. Change both numbers in `docker-compose.dev.yml` and `DATABASE_URL` |
| `Can't reach database server at 127.0.0.1:3317` | Container not up: `docker compose -f docker-compose.dev.yml ps`; start Docker Desktop |
| `Table '…user' doesn't exist` | Volume created without lowercase table names: `down -v`, start again |
| `Refusing to seed: DATABASE_URL host is …` | Your `.env` points somewhere other than localhost. Good. Fix it |
| `EPERM` from `prisma generate` (Windows) | A running `next dev` holds `node_modules/.prisma`. Stop it first |
| Sign-in loops back to the login page | `AUTH_URL` does not match the URL in your browser (including the port) |
| Panels say a source is unavailable / empty | Expected for sources that are not faked: Power BI, the warehouse, the BOM tree. Seed the table instead |
| *Refresh Data* says it is disabled | Expected: `SDC_DEV_DISABLE_SYNC=1` |
| Tests | `npm test --prefix apps/reports` needs no database and no Docker |

---

## 6. What is not covered

| App | Why | What it would need |
|---|---|---|
| SDC Scheduler, beyond the module rig | Part of this repository (ADR 0007); has its own `docker-compose.local.yml` and MySQL | Its README and compose file in `SDC_Scheduler/` are authoritative. Running it against `sdc_scheduler_dev` is covered in [Scheduler module](#scheduler-module-side-by-side-rig) |
| Calendar | MySQL, but no schema bootstrap in the repo to build a database from | A schema export from production, with data removed |
| Assemblies Library, State Logic Builder | Azure SQL and UNC file shares | An Azure SQL dev database and share |
| Build Readiness Report (standalone) | Reads Total ETO (SQL Server) | A SQL Server container and a copy of the views it queries |
| Desktop shell | Electron + Entra ID login | An Entra test tenant |
| Linking Reports ↔ Scheduler sign-in locally | Needs Entra ID or company-email accounts | The rig shares a token, but the `*@dev.local` logins are not company emails, so the Scheduler will not create accounts for them |

These are gaps in what is *documented here*, not things that cannot be done.
