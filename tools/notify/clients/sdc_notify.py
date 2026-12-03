"""Caller for Python jobs. Standard library only.

    import sdc_notify
    sdc_notify.checkin("warehouse-hourly-load", "ok")
    sdc_notify.checkin("warehouse-hourly-load", "fail", "paylocity_ingest: exit code 1")
    sdc_notify.alert("warehouse", "total-eto-copy", "Total ETO copy failed", detail=str(err))
    sdc_notify.resolve("warehouse", "total-eto-copy")

Every function returns True or False and never raises: an alert that cannot be
sent must not fail the job that raised it. A failure is written to stderr.
"""

import json
import os
import sys
import urllib.request

BASE = os.environ.get("SDC_NOTIFY_URL", "http://127.0.0.1:4016")


def _post(path, body):
    try:
        data = json.dumps({k: v for k, v in body.items() if v is not None}).encode("utf-8")
        req = urllib.request.Request(BASE + path, data=data, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=5) as res:
            return 200 <= res.status < 300
    except Exception as err:  # noqa: BLE001 - never let alerting break the caller
        print(f"[notify] could not reach sdc-notify ({path}): {err}", file=sys.stderr)
        return False


def alert(source, key, title, detail=None, severity="error"):
    return _post("/alert", {"source": source, "key": key, "title": title, "detail": detail, "severity": severity})


def resolve(source, key, detail=None):
    return _post("/resolve", {"source": source, "key": key, "detail": detail})


def checkin(name, status, detail=None):
    return _post("/checkin", {"name": name, "status": status, "detail": detail})
