# Nightly database backup (SERVER-APP1)

Backs up **every MySQL database** and the **PostgreSQL `DataWarehouse`** every night.
Runs from a Windows scheduled task, not from any app, so it keeps working when an app is down.

| File | What it is |
|---|---|
| `run-backup.ps1` | The backup. Copy it to `D:\Backups\run-backup.ps1` on the server. |
| `register-task.ps1` | Creates the scheduled task. Run once from an **administrator** PowerShell. |

## What it does

Task **"SDC Nightly DB Backup"**: daily at **19:00 server time** (the server is on Eastern time),
running as `SYSTEM`, 2-hour limit, catches up if the server was off.

1. MySQL: lists every database except `information_schema`, `performance_schema` and `sys`, and
   writes one gzip file each to `D:\Backups\mysql` (new databases are picked up automatically).
   Includes procedures, triggers and events. Plus one file with the users and their grants.
   **The users-and-grants file and the dump of the `mysql` database contain MySQL password hashes.**
2. PostgreSQL: `pg_dump` of `DataWarehouse` (custom format) and the roles (globals only, **no
   Postgres password hashes**) to `D:\Backups\postgres`.
3. Checks each file: size, a "Dump completed" marker for MySQL, `pg_restore --list` for Postgres.
4. Housekeeping, at the start and again after the dumps: removes `*.partial` leftovers of a killed run
   and deletes files older than 7 days. **The newest file of each kind is always kept**, so a database
   that keeps failing leaves its last good copy, and a failure can never stop cleanup. (Files for a
   database that was dropped keep their newest copy until someone deletes it.)
   Files are written as `*.partial` and renamed only after they pass the checks, so a half-written file
   never looks like a backup.
5. Posts to a Teams chat on failure only. Add `-NotifyOnSuccess $true` to the task's command line for a daily "backup OK" post too.
   A success post names nothing. A failure post lists which dumps failed (for example a database name)
   but no data, customers or details. The log is `D:\Backups\logs\backup_<date>.log`.

It refuses to start with under 10 GB free on `D:` and will not run two copies at once. Exit code 1 means
something failed, so Task Scheduler shows the run as failed.

## What is NOT in this repo (and must never be)

Everything secret lives in `D:\Backups` on the server only, with access limited to administrators and SYSTEM:

| Path on the server | Holds |
|---|---|
| `D:\Backups\config\mysql-backup.cnf` | Login for the MySQL `sdc_backup` user |
| `D:\Backups\config\pgpass.conf` | Password for the Postgres `sdc_backup` role |
| `D:\Backups\teams-webhook.txt` | The Teams workflow webhook URL (anyone with it can post to the chat) |

Do not commit these. The scripts only read them.

## Setting it up from scratch

1. Create `D:\Backups\{mysql,postgres,logs,config}` and limit the folder to Administrators and SYSTEM
   (remove `Users`).
2. MySQL: create a read-only `sdc_backup@localhost` user with `SELECT, SHOW VIEW, TRIGGER, EVENT, PROCESS ON *.*`.
   Put its login in `config\mysql-backup.cnf` (`[client]` with `user=`, `password=`, `host=127.0.0.1`, `port=3306`).
3. Postgres: create a `sdc_backup` login role, `GRANT pg_read_all_data` to it, and put
   `127.0.0.1:5432:*:sdc_backup:<password>` in `config\pgpass.conf`.
4. Create a Teams **Workflows** webhook ("Send webhook alerts to a chat") and save its URL in `teams-webhook.txt`.
5. Copy `run-backup.ps1` to `D:\Backups`, run it once by hand, and check the files and the log.
6. From an administrator PowerShell run `register-task.ps1`.
7. Send a test post to Teams: `powershell -File D:\Backups\run-backup.ps1 -TestTeams`. It exits 0 only if
   Teams accepted the post, and 1 if the webhook is missing or unreachable.

## Restoring

Always restore into a **scratch name first** and compare table and row counts with the live database.
A MySQL dump contains `CREATE DATABASE` and `USE` lines, so loading it as-is **overwrites the live
database of that name**.

- **MySQL:** decompress (`.sql.gz`), change the database name on the `CREATE DATABASE` and `USE` lines
  to a scratch name, then load it with `mysql`. Users and grants are in `_users_and_grants_*.sql.gz`.
- **PostgreSQL:** `createdb` a scratch database, then
  `pg_restore -d <scratch> --no-owner --no-privileges --exit-on-error DataWarehouse_<stamp>.dump`.
  The roles file (`globals_*.sql`) has no passwords, so after restoring roles every login needs a new
  password (the apps' passwords are in their `.env` files).

Both restores were tested on 2026-12-02 against the live data (tables and row counts matched; one
warehouse table had one row added after the dump, as expected). Repeat a restore test about once a quarter.
The MySQL users-and-grants file writes password hashes as hex (`print_identified_with_as_hex`). On
2026-12-03 its `CREATE USER` lines were loaded as throwaway accounts: all 7 hashes came out identical
to the real ones (the `GRANT` lines were not run). The `mysql` database dump holds the same accounts
as a second copy.

## Limits

- The backups are on `D:` of the same server. Copy them somewhere off the machine (a restricted network
  share) before relying on them. This is not done yet.
- Treat the backup files as secrets: they hold all company database content and the MySQL password
  hashes. Any copy (including a network share) must be limited to administrators.
- Not covered: server and database configuration files (`my.ini`, `pg_hba.conf`), the apps' `.env` files,
  and `D:\DataWarehouse\paylocity\archive` (the original Paylocity files).
- A logical dump rebuilds the databases from text. It is not a full-server image.
