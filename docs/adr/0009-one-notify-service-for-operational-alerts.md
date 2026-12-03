# ADR 0009 — One notify service for operational alerts

**Status:** Proposed, 2026-12-03.

## Context

Operational alerts tell the people who run SDC Tools that something on `SERVER-APP1` needs
attention: a backup failed, a data load is behind, an app is down. They are not messages to
end users (a work order email, an @mention); those stay with the app that owns them.

A read-only survey of the server on 2026-12-03 found:

- **Four separate Teams posts, each written on its own.** Reports
  (`DATA_ALERT_TEAMS_WEBHOOK_URL`), the Scheduler and the Calendar (`TEAMS_WEBHOOK_URL` each)
  and the nightly backup script (`D:\Backups\teams-webhook.txt`). Only Reports and the backup
  have a webhook set, so the Scheduler and the Calendar alert nowhere.
- **No working email.** Only the Scheduler has sending code (SMTP), and `SMTP_HOST` has never
  been set, so nothing has been sent.
- **Three languages need to alert.** The apps are Node, the warehouse load is Python and the
  backup is PowerShell. A shared library would be written three times.
- **Nothing notices silence.** The backup script cannot report a night it never ran. The hourly
  warehouse load has no alerting of its own. Nothing reports a pm2 app that stays down. The
  Scheduler's old 02:00 backup failed on all 53 logged nights from 2026-10-06 to 2026-12-02 and
  nobody was told.
- **Settings are in three kinds of place**: `.env` files, a text file and Windows Credential
  Manager.

## Decision

One small service, `sdc-notify` (`tools/notify`), that everything on the server calls over
HTTP on localhost. It owns delivery; callers only say what happened.

| Topic           | Decision                                                                                                                                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Interface       | `POST /alert`, `POST /resolve`, `POST /checkin` on `127.0.0.1:4016`. Any language that can make a web request can use it. Thin callers for PowerShell, Python and Node are in `tools/notify/clients`.            |
| Delivery        | Teams first. If the Teams post fails, email. If both fail, the message is kept and retried every minute for 24 hours.                                                                                            |
| Failure only    | A success posts nothing. The one exception is a single "resolved" post when an open problem clears.                                                                                                              |
| Quiet rules     | One post when a problem opens, one reminder per business day while it stays open (five at most), one post when it clears. Repeats in between are counted, not posted.                                            |
| Check-ins       | A job reports "I ran OK". Each expected job has a maximum age in `config.json`; the service raises a problem when a check-in is late. This is what catches the run that never happened.                          |
| Email           | Microsoft Graph `sendMail` from one shared mailbox, with an app registration restricted to that mailbox. Requested from IT on 2026-12-03. Until its settings exist, the fallback is off and the service says so. |
| Storage         | A JSON state file and an append-only log beside the service. No database.                                                                                                                                        |
| Who can call it | Processes on the server only. It listens on localhost and is not opened in the firewall.                                                                                                                         |
| Watching itself | A scheduled task outside pm2 (`watchdog.ps1`) checks `/health` and posts straight to Teams if the service is down.                                                                                               |
| Language        | TypeScript, run directly by Node with no build step and no dependencies.                                                                                                                                         |

### How this fits ADR 0006

ADR 0006 says no new app is started. An app there means something people open and use: a web
app with screens and a sign-in. This service is a tool, not an app, so that rule does not
apply to it. It has no screens, no users and no business data, and it sits under `tools/`
beside the backup script and the warehouse load.

It is also kept out of the one app deliberately:

- It must keep working when the one app is down or mid-deploy, because that is one of the
  things it reports. A monitor inside the thing it monitors goes quiet at the wrong moment.
- For the same reason it does not use MySQL or PostgreSQL: it has to be able to say that a
  database is down.

Reports keeps deciding _whether_ the hours data is out of date. It hands the message to this
service and drops its own Teams code.

## Consequences

- The backup script, the warehouse load, Reports, the Scheduler and the Calendar each replace
  their own Teams code with one call. That is done caller by caller, in separate pull requests.
- Webhook addresses and mail settings live in one `.env`, readable by administrators only.
- Port 4016 is taken from the reserved block in `docs/PORTS.md`.
- A caller that cannot reach the service writes the failure to its own log and carries on. An
  alert that cannot be sent must never fail the job that raised it.
- If the service and the watchdog are both down, nothing alerts. The watchdog is a Windows
  scheduled task so that it does not share pm2 with the service.
- The app registration's secret expires. Its expiry date is a setting, and the service raises
  a problem 30 days before.
- The Scheduler's own emails to users stay off until the Scheduler is given a way to send
  them. That is separate work.

## Rejected

- **A shared library per language.** Three copies of the delivery and quiet rules, which is
  how the four separate Teams posts came about.
- **A module inside Reports.** Simplest to build, but it stops alerting whenever Reports is
  down, restarting or being deployed, and Reports is deployed several times a day.
- **Separate frameworks for the warehouse and the apps.** They share one server, one Teams
  channel and the same few people reading the alerts. The only real difference is language,
  and the HTTP interface removes it.
- **SMTP through an Office 365 mailbox.** Needs a password sign-in that Microsoft is phasing
  out and an exemption from multi-factor sign-in. IT is needed either way, so the request went
  straight to Graph.
- **A hosted monitoring product.** Not needed at this size, and it would send job names and
  failure details to an outside service.
