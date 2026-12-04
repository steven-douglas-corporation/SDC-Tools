-- SDC Project Tracker: a project has a topic.
--
-- A topic is the part of the business a project's work belongs to: Job costing and profit,
-- Scheduler, Data warehouse. It is not the department the project is for (0011) or the one
-- doing the work (0012): several departments have projects on one topic, and one department
-- has projects on several.
--
-- It exists so that work can be added up by subject. The first use is the summary of changes
-- on the app's Version History page: a pull request names a card, the card belongs to a
-- project, and the project's topic is the pull request's.
--
-- The list is kept here, in one table, and edited on the Topics tab of Internal Projects by
-- someone who may arrange the portfolio. It is the company's one list of topics: anything else
-- that needs one reads this table, and does not keep its own.
--
--   name        what people see. Unique, whatever the capitals.
--   sort_order  the order they are listed in.
--   active      false once a topic is retired. Kept, never deleted, so a project that had it
--               still says so; it is just no longer offered for a new choice.
--
-- A project's topic is optional, like its start date: nothing refuses a project without one.
-- The list below is a first draft to be edited, not a decision.

CREATE TABLE tracker.topic (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        text        NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 80),
    sort_order  integer     NOT NULL DEFAULT 0,
    active      boolean     NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX topic_name ON tracker.topic (lower(name));
COMMENT ON TABLE tracker.topic IS
    'The parts of the business that work is grouped by. The company''s one list of topics.';

INSERT INTO tracker.topic (name, sort_order) VALUES
    ('Job costing and profit',         10),
    ('Hours and labor',                20),
    ('ETC and forecasting',            30),
    ('Purchasing and open POs',        40),
    ('Cash flow and finance',          50),
    ('Scheduler',                      60),
    ('Data warehouse',                 70),
    ('Internal Projects',              80),
    ('One app, sign-on and launcher',  90),
    ('Engineering automation',        100),
    ('IT, security and deployment',   110),
    ('Other apps',                    120);

ALTER TABLE tracker.project
    ADD COLUMN topic_id bigint REFERENCES tracker.topic(id);
CREATE INDEX project_topic ON tracker.project (topic_id) WHERE topic_id IS NOT NULL;

ALTER TYPE tracker.project_tracked_field ADD VALUE IF NOT EXISTS 'topic';

GRANT SELECT ON tracker.topic TO tracker_service, tracker_engine, tracker_readonly;
GRANT INSERT, UPDATE ON tracker.topic TO tracker_service;

-- A pull request's topic, when it is given one directly.
--
-- Most pull requests will get their topic from the card they name. This table is for the rest:
-- the pull requests merged before cards were asked for, sorted once by hand, and any later one
-- that names no card. A row here wins over anything worked out, because a person chose it.
-- The pull request itself is recorded in the warehouse (integration.pull_request); only its
-- number is held here, so the tracker does not depend on that table.
CREATE TABLE tracker.pull_request_topic (
    pull_request_number integer     PRIMARY KEY CHECK (pull_request_number > 0),
    topic_id            bigint      NOT NULL REFERENCES tracker.topic(id),
    set_by              bigint      REFERENCES tracker.person(id),
    set_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pull_request_topic_topic ON tracker.pull_request_topic (topic_id);
COMMENT ON TABLE tracker.pull_request_topic IS
    'The topic of a pull request that was given one directly, by its number.';

GRANT SELECT ON tracker.pull_request_topic TO tracker_service, tracker_engine, tracker_readonly;
GRANT INSERT, UPDATE, DELETE ON tracker.pull_request_topic TO tracker_service;
