// Caller for Node apps (works with require and with import).
//
//   const notify = require("../../tools/notify/clients/notify.cjs");
//   await notify.alert({ source: "sdc-scheduler", key: "eto-sync", title: "ETO sync failed", detail: err.message });
//   await notify.resolve({ source: "sdc-scheduler", key: "eto-sync" });
//   await notify.checkin("nightly-backup", "ok");
//
// Every function resolves to true or false and never throws: an alert that
// cannot be sent must not fail the job that raised it. A failure is written to
// the caller's own log.

const BASE = process.env.SDC_NOTIFY_URL || "http://127.0.0.1:4016";

async function post(path, body) {
  try {
    const res = await fetch(BASE + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return true;
  } catch (err) {
    console.error(`[notify] could not reach sdc-notify (${path}): ${err && err.message ? err.message : err}`);
    return false;
  }
}

module.exports = {
  alert: ({ source, key, title, detail, severity }) => post("/alert", { source, key, title, detail, severity }),
  resolve: ({ source, key, detail }) => post("/resolve", { source, key, detail }),
  checkin: (name, status, detail) => post("/checkin", { name, status, detail }),
};
