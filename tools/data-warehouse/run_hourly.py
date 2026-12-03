"""The warehouse's hourly run: every load, in order, in one scheduled task.

    1. total_eto_copy     Total ETO's tables into raw_total_eto
    2. paylocity_ingest   new Paylocity files, then the refresh of dimensions and facts

The order is the point: the refresh at the end of step 2 reads what step 1 just copied.

No step can stop another. Each runs as its own process with its own log file and a time
limit. If one fails, crashes, hangs or cannot even be started, that is written down and
the next one still runs. Each job records its own outcome in integration.batch, which is
what integration.job_health watches; this script's exit code (1 when any step failed) is
only for Task Scheduler's "last result" column.

    python run_hourly.py            run every step
    python run_hourly.py --list     show the steps and where they log; run nothing

It expects the layout of D:\\DataWarehouse (and of this folder in the repo): the jobs in
folders beside this file. Logs go to the logs folder beside it, or to DW_LOG_DIR.
"""
from __future__ import annotations

import argparse
import datetime as dt
import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent


@dataclass(frozen=True)
class Step:
    name: str                 # also the log file's name
    command: tuple[str, ...]  # after the Python executable; paths relative to this file's folder
    minutes: int              # time limit; the step is stopped when it runs longer


# In the order they run. To add a load, add a line; nothing else changes.
STEPS = (
    Step("total_eto_copy", ("total_eto/total_eto_copy.py",), minutes=15),
    Step("paylocity_ingest", ("ingest/paylocity_ingest.py", "--settings", "ingest/settings.toml"), minutes=40),
)


def stamp() -> str:
    return dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def run_step(step: Step, log_dir: Path, root: Path = ROOT, python: str = sys.executable) -> str | None:
    """Run one step. Returns None when it succeeded, else why it did not. Never raises."""
    try:
        log_dir.mkdir(parents=True, exist_ok=True)
        with open(log_dir / f"{step.name}.log", "ab") as log:
            done = subprocess.run([python, *step.command], cwd=root, stdout=log, stderr=subprocess.STDOUT,
                                  stdin=subprocess.DEVNULL, timeout=step.minutes * 60)
        return None if done.returncode == 0 else f"exit code {done.returncode}"
    except subprocess.TimeoutExpired:
        return f"stopped after {step.minutes} minutes"
    except BaseException as error:        # noqa: BLE001 - anything at all: the next step must still run
        if isinstance(error, KeyboardInterrupt):
            raise
        return f"could not run: {error}"


def run_all(steps=STEPS, log_dir: Path | None = None, root: Path = ROOT, python: str = sys.executable) -> dict[str, str | None]:
    """Run every step in order, whatever happens to the ones before. Returns name -> failure reason or None."""
    log_dir = log_dir or Path(os.environ.get("DW_LOG_DIR", root / "logs"))
    results: dict[str, str | None] = {}
    for step in steps:
        note(log_dir, f"{step.name}: started")
        results[step.name] = run_step(step, log_dir, root, python)
        note(log_dir, f"{step.name}: {results[step.name] or 'ok'}")
    return results


def note(log_dir: Path, message: str) -> None:
    """One line in run_hourly.log. A log that cannot be written must not stop a load."""
    line = f"{stamp()} {message}"
    print(line, flush=True)
    try:
        log_dir.mkdir(parents=True, exist_ok=True)
        with open(log_dir / "run_hourly.log", "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--list", action="store_true", help="show the steps; run nothing")
    args = parser.parse_args()
    log_dir = Path(os.environ.get("DW_LOG_DIR", ROOT / "logs"))
    if args.list:
        for step in STEPS:
            script = ROOT / step.command[0]
            print(f"{step.name}: {sys.executable} {' '.join(step.command)}  (limit {step.minutes} min, "
                  f"log {log_dir / (step.name + '.log')}){'' if script.exists() else '  MISSING: ' + str(script)}")
        return 0
    results = run_all(log_dir=log_dir)
    return 1 if any(results.values()) else 0


if __name__ == "__main__":
    sys.exit(main())
