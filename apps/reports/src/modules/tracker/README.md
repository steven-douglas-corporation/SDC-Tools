# Internal Projects module

Projects, tasks, statuses and a completion forecast. Built as a module of this app; see
[docs/MODULES.md](../../../docs/MODULES.md) for the conventions and
[the design notes](../../../../../docs/project-tracker/DESIGN.md) for what was decided and why.

Its screens are visible only to roles holding `tracker:view`, which ships off for everyone but
ELT. What exists:

```
forecast/engine.ts    the forecast itself: schedule(), simulate(), summarize(), verify(). No database.
service/              the only code that touches the tracker's tables
  database.ts           the small database interface the service is written against
  access.ts             project roles and global roles
  projects.ts           people records, projects, members, stack ranks
  tasks.ts              tasks, status changes, dependencies, comments, archiving
  checklist.ts          a card's checklist: small steps to tick off, with no hours and no effect on the forecast
  people.ts             project members, capacity, time off, holidays
  forecast.ts           load inputs from the tables, run the engine, store the result
  schema-status.ts      whether the database has every migration this code needs
  departments.ts        the company's departments, copied from the roster; which one a project is for
  queries.ts            what the project list and the board read
  search.ts             finding cards by their words, for the API's search
  timeline.ts           what the timelines read: one project's cards, or all projects as rows
  dependencies.ts       what a dependency means when cards sit under cards (no SQL)
  task-detail.ts        what the task page reads, including history in words
db.ts                 the PostgreSQL connections (service login and engine login)
current-actor.ts      turns the signed-in user into a tracker person; ELT is all-access; copies people and departments in
org-units.ts          the departments, worked out from the employee roster and the org chart's groups
actions.ts            "use server" entry points for the screens
api.ts                shared by the read-only API routes: checks the signed-in person, or a service token
api-token.ts          service tokens for callers that are not a person: where they are kept, what they may do
pr-check.ts           asks Claude whether a pull request does what a card asks; returns a verdict and changes nothing
components/           the screens' React components, and format.ts for dates and forecast reasons
```

Elsewhere in the app:

```
src/app/(app)/tracker/          the pages: project list, board, timeline, task, people and time
src/app/api/tracker/            read-only JSON routes for the same data
db/tracker/migrations/          0001 schema, 0002 roles, 0003 work kinds, 0004 done count, 0005 kind required, 0006 requested by, 0007 checklist, 0008 migration record readable, 0009 project priority dropped, 0010 project justification and value, 0011 project department, 0012 project done-by department, 0013 card start date, 0014 project start date (PostgreSQL 15+)
scripts/tracker/migrate.ts      applies the migrations (npm run db:tracker-migrate)
scripts/tracker/migrate-server.ps1  applies them to the company server, and creates the two logins
scripts/tracker/run-forecast.ts the forecast as its own process, for the nightly job
scripts/tracker/new-api-token.ts  makes a service token for the API and the entry to put in .env
scripts/tracker/check-pr-cards.ts  dry run of pr-check.ts on named pull requests: prints verdicts, writes nothing
tests/tracker-*.test.ts         engine, schema, service and wording tests
```

## Tests

They run with the app's normal `npm test`. No database server is needed: the schema and service
tests use PGlite, which is Postgres compiled to WebAssembly and runs inside the test process.

## Settings

| Variable                      | Used by                                                          | Database role     |
| ----------------------------- | ---------------------------------------------------------------- | ----------------- |
| `TRACKER_DATABASE_URL`        | the app, for everything people do                                | `tracker_service` |
| `TRACKER_ENGINE_DATABASE_URL` | the app, to redo the forecast after each change; the nightly job | `tracker_engine`  |

| `TRACKER_API_TOKENS` | the API, to recognise callers that are not a signed-in person | none |

The app needs both. With only the first, cards still save, but the dates on screen are not worked out again after a change and go stale without saying so.

Neither is set on the server yet. Until `TRACKER_DATABASE_URL` is set the module is off. On the server the schema and the two logins (`tracker_app`, `tracker_forecast`) come from `scripts/tracker/migrate-server.ps1`, which an administrator runs by hand; it creates the logins without passwords, so one has to be set for each before these two settings can be filled in. Run it again before deploying code that needs a new migration. If that is missed, the tracker's pages and API say the database needs an update and stay off until it has one (`service/schema-status.ts`); a new migration file must also be added to the list in that file. For local development both are in `.env.dev.example`, along with `TRACKER_ADMIN_DATABASE_URL`, which only `npm run db:tracker-migrate` uses; see docs/DEV-ENVIRONMENT.md at the repo root.

## The API

`src/app/api/tracker/` answers the same service functions as JSON. It only reads.

| Route                                   | Gives                                                          | Who may call                           |
| --------------------------------------- | -------------------------------------------------------------- | -------------------------------------- |
| `GET /api/tracker/projects`             | the projects, with forecast and risk                           | a signed-in person                     |
| `GET /api/tracker/projects/KEY`         | one project's statuses and cards                               | a signed-in person                     |
| `GET /api/tracker/projects/KEY/tasks/N` | one card in full                                               | a signed-in person                     |
| `GET /api/tracker/search?q=...`         | cards by their words: key, title, kind, status, project, dates | a signed-in person, or a service token |

Search takes `q`, `project`, `status` (`open`, `todo`, `in_progress`, `blocked`, `done`, `cancelled`),
`kind`, `archived` (`exclude`, `include`, `only`) and `limit` (25 unless said, up to 100).

A signed-in person sees the projects they are on (ELT sees all). A service token is not a person
and is on no project, so it reads every project. That is why tokens work on search only, and why
search leaves out descriptions, comments, people and hours.

To give a caller a token, run `npx tsx scripts/tracker/new-api-token.ts <caller-name>` (for
example `github-actions`). Give the token it prints to the caller as a secret, add the entry it
prints to `TRACKER_API_TOKENS` in the server's `.env`, and restart the app. To withdraw a token,
take its entry out and restart. The caller sends `Authorization: Bearer <token>`. To let tokens
reach another route, add its path to `TOKEN_PATHS` in `api-token.ts` and pass the request to
`trackerApi`; think first about what that route gives to a caller who can see every project.

## Rules worth knowing before changing anything

- All effort is in hours of project work. "1 Day" is 6 hours, the global project day.
- People type planned start, estimated completion and due dates. The forecast writes its own
  dates to `task_forecast` and never touches the typed ones.
- The first estimated completion date typed becomes the baseline and is never replaced.
- Tasks are archived, never deleted. The screens call P80 the Safe date; the data and the code say P80.
- Every card has a kind (Epic, Feature, Story, Task, Bug, Issue, Milestone; Task by default). A card sits only under a
  card of a higher kind; the service says why not in words and a database trigger enforces it.
  A card with cards under it carries no hours in the forecast: `rollUp()` in `service/queries.ts`
  adds up what is under it for both the board and the task page.
- The simulation is slow. It runs from `scripts/tracker/run-forecast.ts`, never inside the web
  process.
