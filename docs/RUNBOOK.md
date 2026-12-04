# Operations runbook — SDC Tools on SERVER-APP1

Everything here runs on one Windows Server box, `SERVER-APP1`, supervised by
pm2 from the production checkout at `D:\AI Projects\Centrailized library`.
pm2 runs under a service account: open a terminal as that account (or the
account that ran `pm2 start`) or `pm2 list` shows an empty table.

## The processes

| pm2 name | App | Port | Health | cwd |
|---|---|---|---|---|
| `sdc-updater-hub` | Server updater (monorepo incl. Scheduler, plus State Logic updater, in one process) | 4014 trigger (State Logic) | log only | repo root |
| `sdc-assemblies` | Assemblies Library | 4001 | `GET /health` | `apps/assemblies` |
| `sdc-readiness` | Build Readiness | 4002 | `GET /health` | `apps/build-readiness` |
| `sdc-scheduler` | SDC Scheduler | 4003 | `GET /health` | `SDC_Scheduler` |
| `sdc-statelogic` | State Logic Builder | 4004 | `GET /health` | `apps/state-logic` |
| `sdc-calendar` | SDC Calendar | 4005 | `GET /api/health` | `apps/calendar` |
| `sdc-reports` | SDC Reports (Next.js) | 4006 | `GET /api/health` | `apps/reports` |

`docs/PORTS.md` is the port registry. Logs: `pm2 logs <name>`; files under
`%USERPROFILE%\.pm2\logs\`, rotated daily by `pm2-logrotate`.

## How code reaches production

1. A commit lands on `master` (via PR — see `BRANCH-PROTECTION.md`).
2. Within 5 minutes `scripts/sdc-main-updater.js` (inside `sdc-updater-hub`)
   sees the new SHA on GitHub, fetches, and checks out only the changed files
   that this repo owns. It refuses to act if the server's HEAD is ahead of or
   diverged from `origin/master` (that protects local work; it also means a
   local commit on the server **stops deploys** until it is pushed).
3. It runs `npm install` if a root `package.json` changed, rebuilds
   `apps/assemblies`, `apps/build-readiness` and `apps/calendar` when their files
   changed, and restarts `sdc-assemblies sdc-readiness sdc-calendar`.
4. Reports is special (`apps/reports/scripts/deploy.mjs`, design in
   `deploy-lib.mjs`). It keeps **two build folders**, `.next-a` and `.next-b`;
   the app serves the one named in `apps/reports/.active-dist`.
   - **Source-only change** (the usual case): the app **keeps running** while
     the new build is made in the spare folder. Then `pm2 stop`, free port 4006,
     point `.active-dist` at the new folder, `pm2 start`, and wait for
     `/api/health` to answer. Downtime is the few seconds that takes. A build
     that fails never touches the running app; a new build that does not come up
     is rolled back to the previous folder automatically.
   - **Changed `package.json`, `package-lock.json`, `prisma/schema.prisma` or
     `prisma/migrations/`**: these still need the app stopped (an install and
     `prisma generate` both fight the running app for files it holds open), so
     the order is `pm2 stop`, install, `prisma migrate deploy`, `prisma
     generate`, build, start. Expect ~60 s of downtime on 4006. The build still
     goes into the spare folder, so a failed build restarts the app on the
     build that was already serving.
   The updater loads its code when it starts, so the first Reports deploy after
   this arrived still ran the old stop-first flow. Run `pm2 restart
   sdc-updater-hub` once after it; every deploy after that uses the above.
5. State Logic has its own updater in the same hub, following its own upstream
   repo. The Scheduler is deployed by the main updater like the other apps
   (ADR 0007).

To deploy Reports by hand (same steps the updater takes; builds beside the
running app, then switches):

```bash
cd "D:\AI Projects\Centrailized library\apps\reports" && npm run deploy
```

It does not run `npm install` or the Prisma steps. After a dependency or schema
change, stop Reports first and run those by hand, then `npm run deploy`.
Individual steps: `node scripts/deploy.mjs build | activate | restart`.

## Deploy history

Every deploy the main updater makes is recorded as one line of JSON in
`D:\AI Projects\Centrailized library\deploy-history\deploys.jsonl` (not in git;
`scripts/deploy-record.js` lists the fields). Each line has when it started and
how long it took, the commit the server was on and the one it moved to, the
pull requests in between (number, title, author), each build or restart step
and whether it worked, and an outcome: `ok`, `partial` (the code moved but a
step failed) or `failed`.

A failed deploy is recorded too. One that fails before the code moves is tried
again every 5 minutes; it is written once, not once per try.

To read the last five:

```powershell
Get-Content "D:\AI Projects\Centrailized library\deploy-history\deploys.jsonl" -Tail 5 | ForEach-Object { $_ | ConvertFrom-Json } | Format-Table startedAt, outcome, @{ n = "PRs"; e = { $_.pullRequests.number -join ", " } }, error
```

Not recorded: a deploy done by hand (`npm run deploy`), and State Logic, which
has its own updater. Writing the record cannot fail a deploy: if the file
cannot be written the updater says so in its log and carries on.

After each deploy the updater also copies the file into the DataWarehouse:
`integration.deploy` (one row per deploy) and `integration.deploy_pull_request`
(its pull requests). The file is written first and stays the first record, so
do not delete the folder: if the database is down the copy is skipped, the
updater's log says so, and the next deploy's copy makes it up. To run the copy
by hand (it adds only what is missing):

```bash
cd "D:\AI Projects\Centrailized library\apps\reports" && node scripts/load-deploy-history.mjs
```

First-time set-up of the database copy, by an administrator, once:

1. `tools/data-warehouse/sql/10_deploy_history.sql` as `dw_loader`, then
   `05_access.sql` as an admin. That makes the two tables and the
   `deploy_recorder` login, which can add rows to those tables and do nothing
   else.
2. Give the login a password: `ALTER ROLE deploy_recorder PASSWORD '...';`
3. Put its connection string in `apps/reports/.env` as
   `DEPLOY_HISTORY_DATABASE_URL`. No restart is needed: the copy reads it each
   time it runs.

Until step 3 is done the copy says the setting is missing and does nothing;
the file keeps every deploy, and they are all copied the first time it works.

Recording began when `sdc-updater-hub` was first restarted after this arrived
(the updater loads its code when it starts).

Deploys from before that are added once, from git's own log of the production
folder (every time the folder was brought up to master, with the real time):

```bash
cd "D:\AI Projects\Centrailized library\apps\reports" && node scripts/backfill-deploy-history.mjs          # lists them, writes nothing
cd "D:\AI Projects\Centrailized library\apps\reports" && node scripts/backfill-deploy-history.mjs --write  # adds them
```

Those show on the page as "Updated", not "Deployed": the log says the code
arrived, not whether the build and restart worked. Git drops entries from that
log after about 90 days, so run it soon; it adds only what is missing.

## Restart, stop, start

```bash
pm2 restart sdc-assemblies            # any app except Reports
pm2 stop sdc-reports && pm2 start sdc-reports   # Reports: never bare restart (see below)
pm2 restart sdc-updater-hub           # after changing anything under scripts/
pm2 save                              # after add/delete so it survives a reboot
```

To see or change which build Reports serves: `apps/reports/.active-dist`
holds `.next-a` or `.next-b` (or `.next` before the first switch). Do not edit it
while the app is running; use `node scripts/deploy.mjs restart`, or stop the app,
change it, and start it.

Reports must be **stopped, then started**. A bare `pm2 restart` races the
previous `next start` for port 4006 and can leave a zombie holding the port
while pm2 reports success; `scripts/free-port.mjs` exists because of that.

## Health check, all apps

```bash
for p in 4001 4002 4003 4004; do curl -s -o /dev/null -w "$p %{http_code}\n" http://localhost:$p/health; done
for p in 4005 4006; do curl -s -o /dev/null -w "$p %{http_code}\n" http://localhost:$p/api/health; done
```

## Rollback

Revert the commit on `master` and push. The updater deploys the revert within
five minutes. To go back **immediately** on Reports, the previous build is still
on disk: stop Reports, put the other folder's name (`.next-a` / `.next-b`) in
`apps/reports/.active-dist`, run `node scripts/free-port.mjs 4006`, start Reports.
(Only the build before the current one is kept.)

Reverting the change that introduced the two-folder deploy is safe too: when
`apps/reports/scripts/deploy.mjs` is no longer in the tree, the updater (even
one that loaded its code before the revert) falls back to the original
stop-first steps, building into `.next`. Never force-push or reset `master`: the
updater only moves forward, and a rewritten history makes it skip every update. For Reports, a bad Prisma migration needs `npx prisma migrate
resolve --rolled-back <name>` before the revert deploys; the schema is the one
thing a revert does not undo on its own.

## Environment files

Each app reads `.env` from its own directory. They are not in git. The
`.env.example` beside each is the authoritative list of variables. Back them up
with the server; a fresh clone cannot start an app without them.

Reports reads Paylocity hours, the roster and position families from the PostgreSQL
DataWarehouse via `DATAWAREHOUSE_URL` (see `tools/data-warehouse/README.md`); the files
are no longer on the SFTP share.

## Desktop shell releases

Bumping `"version"` in `apps/shell/package.json` on `master` builds an
installer in GitHub Actions and publishes a Release; installed shells update
within about 30 minutes. Shells installed before 2026-09-13 (v2.1.0) point at
the retired personal repo and need one manual install of a current installer.

## Database backups

Every MySQL database and the PostgreSQL `DataWarehouse` are dumped nightly by the Windows
scheduled task **"SDC Nightly DB Backup"** (19:00 server time, which is Eastern; runs as
SYSTEM). It is not part of any app and is not managed by pm2, so it keeps running when an app
is down. Script, setup and restore steps: [`tools/backup/README.md`](../tools/backup/README.md).

- **Where:** `D:\Backups\mysql` (one gzip file per database, plus users and grants) and
  `D:\Backups\postgres` (the warehouse dump and its roles). Kept 7 days. Log:
  `D:\Backups\logs\backup_<date>.log`.
- **Did last night's run work?** Open the newest log; a good run ends with `Backup OK`. Task
  Scheduler shows the last result too. A failure posts to the Teams alert chat (the daily "OK"
  post is off by default) and the task shows as failed.
- **Run it now** (administrator PowerShell): `Start-ScheduledTask -TaskName 'SDC Nightly DB Backup'`.
- **Restore:** always into a scratch name first and compare table and row counts with live. A
  MySQL dump contains `CREATE DATABASE` and `USE`, so loading it unchanged overwrites the live
  database of that name. The steps are in the README.
- **Secrets stay on the server** in `D:\Backups\config` and `D:\Backups\teams-webhook.txt`
  (administrators and SYSTEM only). Never commit them.
- **Not covered:** the backups are on the same server (copy them to a restricted network share
  before relying on them), the servers' config files and apps' `.env` files, and
  `D:\DataWarehouse\paylocity\archive`. The Scheduler's own 02:00 backup was removed in PR #335
  (merged); it stops once that release is running on the server.

## Known sharp edges

- The Scheduler is deployed by the main updater like the other apps (ADR 0007);
  its old `git reset --hard` updater is no longer started. Still never edit the
  Scheduler in place on the server: an update overwrites local changes to any
  file it changes.
- The updater's "local HEAD is ahead" guard: if someone commits on the server
  without pushing, deploys silently stop. `pm2 logs sdc-updater-hub` says so.
- Port 4006 zombies — see Reports above.
- Total ETO (MSSQL) binding failures that look like an upstream outage are
  usually a bundling fault; see `apps/reports/DEVLOG.md` and
  `lib/totaleto-connection.ts`.
