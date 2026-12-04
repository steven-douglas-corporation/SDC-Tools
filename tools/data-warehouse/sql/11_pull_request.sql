-- DataWarehouse (PostgreSQL): every pull request merged to master, and its size.
--
-- Run after 10_deploy_history.sql, as the database owner (signed in as yourself:
-- SET ROLE dw_loader;). Safe to re-run: everything is created only when missing.
-- Then run 05_access.sql again (as an admin): it gives the deploy_recorder login
-- the right to add rows here.
--
-- integration.deploy_pull_request says which deploy carried a pull request. This
-- says what the pull request was: who wrote it, when it merged and how many lines
-- it changed. One row per pull request, however many deploys it rode in. The
-- Version History page's summary by developer reads it.
--
-- apps/reports/scripts/load-deploy-history.mjs fills it after each deploy, from
-- git in the production folder: every pull request on master that is not here
-- yet. The first run adds the whole history. Rows are only ever added.
--
-- Lines are counted from the merge against master as it was just before, and
-- leave out lock files (package-lock.json and the like), which a dependency
-- update rewrites by the thousand.

CREATE TABLE IF NOT EXISTS integration.pull_request (
    pull_request_number integer     PRIMARY KEY CHECK (pull_request_number > 0),
    title               text        NOT NULL,
    author              text        NOT NULL,    -- the name on the commits, as git has it
    merged_at           timestamptz NOT NULL,
    merge_commit        text        NOT NULL,    -- the commit it landed on master as
    lines_added         integer     NOT NULL CHECK (lines_added >= 0),
    lines_deleted       integer     NOT NULL CHECK (lines_deleted >= 0),
    files_changed       integer     NOT NULL CHECK (files_changed >= 0),
    loaded_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_pull_request_merged_at
    ON integration.pull_request (merged_at);
