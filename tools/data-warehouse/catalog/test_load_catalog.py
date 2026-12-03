"""Tests for load_catalog.py: the design file's rules. No database needed.

    python -m unittest discover -s catalog
"""
import tomllib
import unittest

from load_catalog import DEFAULT_MODEL, ModelError, build_rows


def model(**overrides) -> dict:
    base = {
        "dimension": [
            {"name": "date", "design_status": "roadmap", "description": "Days", "source": "Generated"},
            {"name": "job", "design_status": "roadmap", "description": "Jobs", "source": "Total ETO"},
        ],
        "fact": [
            {"name": "job_hours", "subject_area": "labor_and_schedule", "design_status": "roadmap",
             "grain": "One punch", "source": "Paylocity", "keys": ["date"], "codes": ["job"]},
        ],
    }
    base.update(overrides)
    return base


class BuildRowsTest(unittest.TestCase):
    def test_rows_carry_schema_names_and_file_order(self):
        tables, links = build_rows(model())
        self.assertEqual([t[0] for t in tables], ["dimension.date", "dimension.job", "fact.job_hours"])
        self.assertEqual([t[7] for t in tables], [1, 2, 3])
        self.assertEqual(links, [("fact.job_hours", "dimension.date", "key"),
                                 ("fact.job_hours", "dimension.job", "code")])

    def test_a_fact_cannot_use_a_dimension_the_file_does_not_list(self):
        bad = model()
        bad["fact"][0]["keys"] = ["date", "customer"]
        with self.assertRaisesRegex(ModelError, "customer is not a dimension"):
            build_rows(bad)

    def test_a_dimension_cannot_be_both_key_and_code(self):
        bad = model()
        bad["fact"][0]["keys"] = ["date", "job"]
        with self.assertRaisesRegex(ModelError, "job is in both keys and codes"):
            build_rows(bad)

    def test_names_must_be_lowercase_with_underscores(self):
        bad = model()
        bad["dimension"][0]["name"] = "DateKey"
        with self.assertRaisesRegex(ModelError, "lowercase with underscores"):
            build_rows(bad)

    def test_every_problem_is_reported_at_once(self):
        bad = model()
        bad["fact"][0]["grain"] = ""
        bad["fact"][0]["subject_area"] = "misc"
        bad["dimension"][1]["design_status"] = "built"
        with self.assertRaises(ModelError) as caught:
            build_rows(bad)
        self.assertEqual(len(str(caught.exception).splitlines()), 3)

    def test_duplicates_and_unknown_sections_are_refused(self):
        bad = model(measure=[{"name": "x"}])
        bad["dimension"].append(dict(bad["dimension"][0]))
        with self.assertRaisesRegex(ModelError, r"listed twice[\s\S]*unknown section \[measure\]"):
            build_rows(bad)


class ModelFileTest(unittest.TestCase):
    def test_the_real_design_file_is_valid(self):
        with open(DEFAULT_MODEL, "rb") as f:
            tables, links = build_rows(tomllib.load(f))
        names = {t[0] for t in tables}
        self.assertIn("fact.job_hours", names)
        self.assertIn(("fact.job_hours", "dimension.job", "key"), links)
        self.assertIn(("fact.job_hours", "dimension.function", "code"), links)
        # Every link points at tables in the file, so the foreign keys will hold.
        for fact, dimension, _ in links:
            self.assertIn(fact, names)
            self.assertIn(dimension, names)


if __name__ == "__main__":
    unittest.main()
