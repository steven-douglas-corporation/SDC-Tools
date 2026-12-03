# sdc-notify

The one place every job and app on `SERVER-APP1` reports a failure to. It posts to Teams, falls
back to email when Teams fails, and notices jobs that did not run. The reasons are in
[ADR 0009](../../docs/adr/0009-one-notify-service-for-operational-alerts.md).

It is for operational alerts to the people who run SDC Tools. Messages to end users (a work
order email, an @mention) stay with the app that owns them.

## What it does

| When                                              | What is posted                                            |
| ------------------------------------------------- | --------------------------------------------------------- |
| A job or app reports a problem for the first time | One post                                                  |
| The same problem is reported again                | Nothing; it is counted                                    |
| The problem is still open the next business day   | One reminder after 8:00 AM Eastern, on up to five days    |
| The problem clears                                | One "Resolved" post                                       |
| A job reports success                             | Nothing                                                   |
| An expected job has not reported success in time  | One post: "… has not run"                                 |
| The Teams post fails                              | The same message by email, if email is set up             |
| Teams and email both fail                         | The message is kept and retried every minute for 24 hours |

## Calling it

It listens on `http://127.0.0.1:4016` and only accepts calls from the server itself.

| Call            | Body                                                                         | Use                                         |
| --------------- | ---------------------------------------------------------------------------- | ------------------------------------------- |
| `POST /checkin` | `{ "name", "status": "ok" \| "fail", "detail"? }`                            | A scheduled job, at the end of every run    |
| `POST /alert`   | `{ "source", "key", "title", "detail"?, "severity"?: "error" \| "warning" }` | An app reporting a problem                  |
| `POST /resolve` | `{ "source", "key", "detail"? }`                                             | The same app, when the problem is gone      |
| `GET /status`   |                                                                              | Open problems, check-ins, what is turned on |
| `GET /health`   |                                                                              | `{ "ok": true }`                            |

`source` and `key` together name one problem: `source` is who is reporting (`sdc-reports`),
`key` is what (`hours-load`). Use the same pair every time the same thing is wrong, so repeats
are counted and not posted again.

Callers are in [`clients/`](clients). Each returns true or false and never throws, because an
alert that cannot be sent must not fail the job that raised it.

```powershell
. "D:\AI Projects\Centrailized library\tools\notify\clients\SdcNotify.ps1"
Send-SdcCheckIn -Name 'nightly-backup' -Status fail -Detail '2 item(s) failed'
```

```python
import sdc_notify
sdc_notify.checkin("warehouse-hourly-load", "ok")
```

```js
const notify = require("../../tools/notify/clients/notify.cjs");
await notify.alert({ source: "sdc-scheduler", key: "eto-sync", title: "ETO sync failed", detail: err.message });
```

## Expected jobs

[`config.json`](config.json) lists the jobs that must check in and how long each may go without
a success:

| Name                    | Job                                   | Late after |
| ----------------------- | ------------------------------------- | ---------- |
| `nightly-backup`        | `SDC Nightly DB Backup` (19:00 daily) | 26 hours   |
| `warehouse-hourly-load` | `\DataWarehouse\Hourly load` (hourly) | 3 hours    |

A job that has never checked in is measured from when the service first saw it in the list. So
adding a job here before the job itself calls in produces a "has not run" post once that time
has passed. Add the call to the job first, or in the same change.

`teamsWebhookEnvBySource` sends one source to a different Teams channel: map the source name to
the name of an environment variable that holds that channel's webhook.

## Settings

Copy [`.env.example`](.env.example) to `.env` on the server. The service starts without any of
them and prints which channels are on.

| Setting                      | Purpose                                                           |
| ---------------------------- | ----------------------------------------------------------------- |
| `NOTIFY_TEAMS_WEBHOOK_URL`   | The Teams channel alerts post to                                  |
| `NOTIFY_MAIL_*`              | Email fallback through Microsoft Graph; values come from IT       |
| `NOTIFY_MAIL_SECRET_EXPIRES` | The day the mail secret expires; the service warns 30 days before |
| `NOTIFY_PORT`                | Defaults to 4016 ([port registry](../../docs/PORTS.md))           |
| `NOTIFY_DATA_DIR`            | Where `state.json` and `notify.log` are kept; defaults to `data/` |

`data/notify.log` has one line for every message sent, not sent or given up on. It never holds
the webhook address or the mail secret.

## Running it

```powershell
pm2 start ecosystem.config.js --only sdc-notify
```

```powershell
npm test --prefix tools/notify
```

It needs Node 22.18 or later, which runs the TypeScript directly. There is nothing to install
and no build step.

### The watchdog

If the service is down, nothing alerts. [`watchdog.ps1`](watchdog.ps1) covers that: it checks
`/health`, and posts straight to Teams once when the service stops answering and once when it
is back. Register it as a scheduled task that runs every 10 minutes as SYSTEM, outside pm2:

```powershell
schtasks /Create /TN "SDC Notify Watchdog" /SC MINUTE /MO 10 /RU SYSTEM /RL HIGHEST /TR "powershell.exe -NoProfile -ExecutionPolicy Bypass -File \"D:\AI Projects\Centrailized library\tools\notify\watchdog.ps1\""
```

## Not done yet

- **Email has not been sent for real.** The Graph code is tested against a stand-in, not
  against Microsoft. It needs the app registration requested from IT on 2026-12-03.
- **Nothing calls the service yet.** The backup script, the warehouse load, Reports, the
  Scheduler and the Calendar still alert their own way (or not at all). Each moves over in its
  own pull request.
- **It is not deployed.** Starting it under pm2, creating `.env` and registering the watchdog
  are server changes still to be made.
