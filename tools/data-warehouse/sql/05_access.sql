-- DataWarehouse (PostgreSQL): logins for the apps that read the warehouse, and the one
-- that records deploys.
--
-- Run after 08_catalog.sql, and again after 10_deploy_history.sql, as an admin (postgres or jculp). Safe to re-run: the
-- role is only created when missing, and grants are re-applied. Passwords are
-- not set here (no secrets in the repo): set one with
--   ALTER ROLE reports_app PASSWORD '...';
-- and give it to the app through its .env.

-- reports_app: the reports app (apps/reports). Read-only.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reports_app') THEN
        CREATE ROLE reports_app LOGIN;
    END IF;
END
$$;

GRANT CONNECT ON DATABASE "DataWarehouse" TO reports_app;

GRANT USAGE ON SCHEMA integration, raw_paylocity, paylocity, reference, dimension, fact, catalog TO reports_app;
GRANT SELECT ON ALL TABLES IN SCHEMA integration, raw_paylocity, paylocity, reference, dimension, fact, catalog TO reports_app;

-- Tables and views dw_loader creates later are readable too, without re-running this.
ALTER DEFAULT PRIVILEGES FOR ROLE dw_loader IN SCHEMA integration, raw_paylocity, paylocity, reference, dimension, fact, catalog
    GRANT SELECT ON TABLES TO reports_app;

-- reports_dev: a developer laptop running the reports app against the warehouse. Read-only.
-- It is a member of reports_app, so it can read exactly what the live app can and nothing more,
-- and its password can be changed or the login dropped without touching the live app.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'reports_dev') THEN
        CREATE ROLE reports_dev LOGIN;
    END IF;
END
$$;

GRANT reports_app TO reports_dev;
COMMENT ON ROLE reports_dev IS 'Read-only, for a developer laptop running Reports. Same rights as reports_app.';

-- deploy_recorder: the server updater's login for the deploy history
-- (10_deploy_history.sql). It can read and add rows in the two deploy tables and
-- nothing else: no other table, and no changing or removing a row once written.
-- Its password goes into apps/reports/.env as DEPLOY_HISTORY_DATABASE_URL.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'deploy_recorder') THEN
        CREATE ROLE deploy_recorder LOGIN;
    END IF;
    -- Nothing to grant until 10_deploy_history.sql has been run.
    IF to_regclass('integration.deploy') IS NOT NULL THEN
        GRANT USAGE ON SCHEMA integration TO deploy_recorder;
        GRANT SELECT, INSERT ON integration.deploy, integration.deploy_pull_request TO deploy_recorder;
    END IF;
    -- Nor here until 11_pull_request.sql has been run.
    IF to_regclass('integration.pull_request') IS NOT NULL THEN
        GRANT SELECT, INSERT ON integration.pull_request TO deploy_recorder;
    END IF;
END
$$;

GRANT CONNECT ON DATABASE "DataWarehouse" TO deploy_recorder;
COMMENT ON ROLE deploy_recorder IS 'The server updater, for the deploy history. Adds rows to integration.deploy and integration.deploy_pull_request; cannot change or remove them.';
