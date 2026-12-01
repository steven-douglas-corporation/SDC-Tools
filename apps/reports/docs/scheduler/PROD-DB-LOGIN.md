# Scheduler module: production database login

The Scheduler module writes `sdc_scheduler` through a login of its own
([SPEC.md](SPEC.md) section 4). An administrator creates it once on the app server's MySQL. This
file holds the SQL; the password is never written here or anywhere else in this repository.

| Env var (in `apps/reports/.env` on the app server) | Login                                  | Rights                                                      |
| -------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------- |
| `SCHEDULER_DATABASE_URL`                           | the existing read-only login, unchanged | SELECT                                                      |
| `SCHEDULER_SERVICE_DATABASE_URL`                   | `reports_scheduler_svc` (new)          | SELECT, INSERT, UPDATE, DELETE on `sdc_scheduler.*`; no DDL |

## SQL

Run as a MySQL administrator. Replace `<password>` with a new random password when you run it;
do not save the filled-in statement in a file. Both apps run on the same server, so the login is
limited to `localhost`.

```sql
CREATE USER 'reports_scheduler_svc'@'localhost' IDENTIFIED BY '<password>';

-- Rows only. No CREATE, ALTER, DROP, INDEX, REFERENCES or GRANT OPTION: while both apps run,
-- the old app's db.js owns the schema (SPEC.md section 4).
GRANT SELECT, INSERT, UPDATE, DELETE ON sdc_scheduler.* TO 'reports_scheduler_svc'@'localhost';
```

Check what it holds:

```sql
SHOW GRANTS FOR 'reports_scheduler_svc'@'localhost';
```

Expected: `GRANT USAGE ON *.* ...` and `GRANT SELECT, INSERT, UPDATE, DELETE ON sdc_scheduler.* ...`,
nothing else.

## The env var

```
SCHEDULER_SERVICE_DATABASE_URL=mysql://reports_scheduler_svc:<password>@localhost:3306/sdc_scheduler
```

A password with `@`, `:`, `/` or `#` in it must be URL-encoded in the connection string. Restart
`sdc-reports` after setting it. Until it is set, the module reads but cannot save, and its page
says so.

## Removing it

```sql
DROP USER 'reports_scheduler_svc'@'localhost';
```
