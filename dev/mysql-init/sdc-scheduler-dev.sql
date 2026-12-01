-- Local development only: the Scheduler module's database and its dev logins.
-- Mounted into the MySQL container by docker-compose.dev.yml. MySQL runs every
-- file in /docker-entrypoint-initdb.d once, when the data volume is first
-- created. A volume that already exists needs it applied once by hand:
--
--   docker compose -f docker-compose.dev.yml up -d --wait
--   docker exec sdc_dev_mysql sh -c "mysql -uroot -pdevpassword < /docker-entrypoint-initdb.d/sdc-scheduler-dev.sql"
--
-- Safe to run again: every statement is "if not exists" or a repeatable GRANT.
-- The passwords are throwaways for a database that only listens on 127.0.0.1,
-- the same as the root password in docker-compose.dev.yml. Never reuse them.
--
-- The schema is NOT created here. The old Scheduler (SDC_Scheduler/db.js)
-- creates and migrates its own tables every time it boots; run it once against
-- this database. See docs/DEV-ENVIRONMENT.md, "Scheduler module".

CREATE DATABASE IF NOT EXISTS sdc_scheduler_dev
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

-- Read login: what Reports' SCHEDULER_DATABASE_URL uses (production has an
-- existing read-only login for the same purpose).
CREATE USER IF NOT EXISTS 'scheduler_read'@'%' IDENTIFIED BY 'devpassword';
GRANT SELECT ON sdc_scheduler_dev.* TO 'scheduler_read'@'%';

-- Service login: what the Scheduler module writes with
-- (SCHEDULER_SERVICE_DATABASE_URL). Rows only, no schema changes, matching the
-- production login in apps/reports/docs/scheduler/SPEC.md section 4.
CREATE USER IF NOT EXISTS 'reports_scheduler_svc'@'%' IDENTIFIED BY 'devpassword';
GRANT SELECT, INSERT, UPDATE, DELETE ON sdc_scheduler_dev.* TO 'reports_scheduler_svc'@'%';

-- The old Scheduler's own login. Its boot runs CREATE TABLE and ALTER TABLE,
-- so it needs schema rights, but only on this one database (production runs it
-- as a broader login; it never needs the Reports database).
CREATE USER IF NOT EXISTS 'scheduler_legacy'@'%' IDENTIFIED BY 'devpassword';
GRANT ALL PRIVILEGES ON sdc_scheduler_dev.* TO 'scheduler_legacy'@'%';

FLUSH PRIVILEGES;
