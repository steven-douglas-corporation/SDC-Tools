"""Tests for run_hourly.py: no step can stop another. Runs small real processes; no database.

    python -m unittest test_run_hourly
"""
import tempfile
import unittest
from pathlib import Path

import run_hourly
from run_hourly import STEPS, Step, run_all


class RunAllTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.logs = self.root / "logs"
        (self.root / "ok.py").write_text("import sys; print('ran', sys.argv[1]); open(sys.argv[1] + '.done', 'w').close()")
        (self.root / "fail.py").write_text("print('about to fail'); raise SystemExit(3)")
        (self.root / "crash.py").write_text("raise RuntimeError('boom')")
        (self.root / "hang.py").write_text("import time; time.sleep(60)")

    def tearDown(self):
        self.tmp.cleanup()

    def run_steps(self, *steps):
        return run_all(steps, self.logs, self.root)

    def test_every_step_runs_after_a_failure_a_crash_and_a_missing_script(self):
        results = self.run_steps(Step("first", ("fail.py",), 1), Step("second", ("crash.py",), 1),
                                 Step("third", ("not_there.py",), 1), Step("last", ("ok.py", "last"), 1))
        self.assertEqual(results["first"], "exit code 3")
        self.assertEqual(results["second"], "exit code 1")
        self.assertIsNotNone(results["third"])
        self.assertIsNone(results["last"])
        self.assertTrue((self.root / "last.done").exists())

    def test_a_hung_step_is_stopped_and_the_next_runs(self):
        results = self.run_steps(Step("hung", ("hang.py",), 0), Step("next", ("ok.py", "next"), 1))
        self.assertEqual(results["hung"], "stopped after 0 minutes")
        self.assertIsNone(results["next"])

    def test_a_python_that_cannot_start_does_not_stop_the_run(self):
        results = run_all((Step("a", ("ok.py", "a"), 1), Step("b", ("ok.py", "b"), 1)), self.logs, self.root,
                          python=str(self.root / "no_such_python.exe"))
        self.assertTrue(all(r and r.startswith("could not run") for r in results.values()))
        self.assertEqual(list(results), ["a", "b"])

    def test_each_step_has_its_own_log_and_the_run_has_a_summary(self):
        self.run_steps(Step("first", ("fail.py",), 1), Step("last", ("ok.py", "last"), 1))
        self.assertIn("about to fail", (self.logs / "first.log").read_text())
        self.assertIn("ran last", (self.logs / "last.log").read_text())
        summary = (self.logs / "run_hourly.log").read_text()
        self.assertIn("first: exit code 3", summary)
        self.assertIn("last: ok", summary)

    def test_logs_are_appended_not_replaced(self):
        self.run_steps(Step("last", ("ok.py", "last"), 1))
        self.run_steps(Step("last", ("ok.py", "last"), 1))
        self.assertEqual((self.logs / "last.log").read_text().count("ran last"), 2)


class StepsTest(unittest.TestCase):
    def test_total_eto_runs_before_the_paylocity_load_and_its_refresh(self):
        self.assertEqual([s.name for s in STEPS], ["total_eto_copy", "paylocity_ingest"])

    def test_scripts_exist_and_the_limits_fit_inside_the_hour(self):
        for step in STEPS:
            self.assertTrue((run_hourly.ROOT / step.command[0]).exists(), step.command[0])
        self.assertLess(sum(s.minutes for s in STEPS), 60)


if __name__ == "__main__":
    unittest.main()
