-- DataWarehouse (PostgreSQL): the history of deploys to SERVER-APP1.
--
-- Run after 09_total_eto_raw.sql, as the database owner (signed in as yourself:
-- SET ROLE dw_loader;). Safe to re-run: everything is created only when missing.
-- Then run 05_access.sql again (as an admin): it creates the deploy_recorder
-- login and gives it the right to add rows here.
--
-- The server updater (scripts/sdc-main-updater.js) writes one line per deploy to
-- deploy-history\deploys.jsonl in the repository on the server. That file comes
-- first, so a deploy is recorded even when this database is down.
-- apps/reports/scripts/load-deploy-history.mjs copies every line not yet here
-- into these two tables after each deploy; a load that is missed is made up by
-- the next one.
--
-- These sit in integration with the other records of what ran and when
-- (integration.batch). Rows are only ever added: deploy_recorder cannot change
-- or remove one. reports_app reads them through 05_access.sql's default
-- privileges, like every other table dw_loader makes here.

-- One row per deploy the updater made or tried to make.
CREATE TABLE IF NOT EXISTS integration.deploy (
    deploy_id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    started_at     timestamptz NOT NULL UNIQUE,     -- the updater runs one deploy at a time, so this names it
    finished_at    timestamptz NOT NULL,
    duration_ms    integer     NOT NULL CHECK (duration_ms >= 0),
    before_commit  text,                            -- the commit the server was on
    target_commit  text,                            -- the commit on master it was moving to
    after_commit   text,                            -- the commit it ended on: target_commit unless it failed early
    outcome        text        NOT NULL
                   CHECK (outcome IN ('ok', 'partial', 'failed')),  -- partial: the code moved but a step failed
    error_message  text,                            -- what stopped it, when outcome is 'failed'
    files_changed  integer     NOT NULL DEFAULT 0,
    files_skipped  integer     NOT NULL DEFAULT 0,  -- left alone because another updater owns them
    steps          jsonb       NOT NULL DEFAULT '[]',  -- [{"step": "Build Reports", "ok": true, "detail": "..."}] in order
    restarted      jsonb       NOT NULL DEFAULT '[]',  -- ["sdc-reports", ...] the PM2 apps restarted
    other_commits  jsonb       NOT NULL DEFAULT '[]',  -- commits on master with no pull request: [{"commit", "subject", "author", "at"}]
    is_approximate boolean     NOT NULL DEFAULT false, -- true: worked out later from git history, not recorded at the time
    loaded_at      timestamptz NOT NULL DEFAULT now()
);

-- The pull requests a deploy included, in the order they merged.
CREATE TABLE IF NOT EXISTS integration.deploy_pull_request (
    deploy_id           bigint  NOT NULL REFERENCES integration.deploy (deploy_id) ON DELETE CASCADE,
    pull_request_number integer NOT NULL CHECK (pull_request_number > 0),
    position            integer NOT NULL,           -- 1 is the first merged
    title               text    NOT NULL,
    author              text    NOT NULL,
    merged_at           timestamptz,
    merge_commit        text,
    PRIMARY KEY (deploy_id, pull_request_number)
);

-- "Which deploy did pull request 340 go out in?" A pull request can be in more
-- than one: a deploy that failed, then the one that worked.
CREATE INDEX IF NOT EXISTS ix_deploy_pull_request_number
    ON integration.deploy_pull_request (pull_request_number);
