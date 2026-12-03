"""Tests for total_eto_copy.py: names, types and what is left out. No database needed.

    python -m unittest discover -s total_eto
"""
import tomllib
import unittest

from total_eto_copy import (DEFAULT_SETTINGS, CopyRules, SourceColumn, clean, plan_copy, select_expression, snake,
                            warehouse_names, warehouse_type)

RESERVED = frozenset({"order", "user", "group", "desc", "default"})


def col(name: str, type_: str = "int", precision: int = 0, scale: int = 0) -> SourceColumn:
    return SourceColumn(name, type_, precision, scale)


class NamesTest(unittest.TestCase):
    def test_total_eto_spellings(self):
        for source, expected in {
            "tblPurchaseOrderDetails": "tbl_purchase_order_details",
            "ProjectID": "project_id",
            "POPartID": "po_part_id",
            "EmpBaseHourlyCost": "emp_base_hourly_cost",
            "Password2": "password2",
            "Company Zip/Postal Code": "company_zip_postal_code",
            "already_snake": "already_snake",
            "2ndApprover": "c_2nd_approver",
            "#": "unnamed",
        }.items():
            self.assertEqual(snake(source), expected, source)

    def test_reserved_words_get_an_underscore(self):
        self.assertEqual(warehouse_names(["Order", "Desc", "Qty"], RESERVED),
                         {"Order": "order_", "Desc": "desc_", "Qty": "qty"})

    def test_names_that_collide_are_numbered(self):
        self.assertEqual(warehouse_names(["PartID", "Part_ID", "PartId"], RESERVED),
                         {"PartID": "part_id", "Part_ID": "part_id_2", "PartId": "part_id_3"})


class TypesTest(unittest.TestCase):
    def test_types(self):
        self.assertEqual(warehouse_type(col("a", "int")), "integer")
        self.assertEqual(warehouse_type(col("a", "tinyint")), "smallint")
        self.assertEqual(warehouse_type(col("a", "bit")), "boolean")
        self.assertEqual(warehouse_type(col("a", "decimal", 18, 4)), "numeric(18,4)")
        self.assertEqual(warehouse_type(col("a", "datetime")), "timestamp")
        self.assertEqual(warehouse_type(col("a", "ntext")), "text")
        self.assertEqual(warehouse_type(col("a", "uniqueidentifier")), "uuid")
        self.assertEqual(warehouse_type(col("a", "image")), "bytea")
        self.assertEqual(warehouse_type(col("a", "geography")), "text")

    def test_types_the_driver_cannot_read_are_cast(self):
        self.assertEqual(select_expression(col("Qty", "int")), "[Qty]")
        self.assertEqual(select_expression(col("Odd]Name", "int")), "[Odd]]Name]")
        self.assertEqual(select_expression(col("Value", "sql_variant")), "CAST([Value] AS nvarchar(max))")
        self.assertEqual(select_expression(col("Shape", "geography")), "CAST([Shape] AS nvarchar(max))")

    def test_zero_bytes_are_removed_from_text_only(self):
        self.assertEqual(clean("a\x00b"), "ab")
        self.assertEqual(clean(b"a\x00b"), b"a\x00b")
        self.assertIsNone(clean(None))


class PlanTest(unittest.TestCase):
    RULES = CopyRules(exclude_tables=("tblEventLog", "i[A-Z]*", "tbl*Tokens"),
                      exclude_columns=frozenset({"tblemployee.empbasehourlycost"}),
                      sensitive_words=("password", "token", "mfa"))
    TABLES = {
        "tblProjects": [col("ProjectID"), col("Order", "nvarchar")],
        "tblEmployee": [col("EmployeeID"), col("Password", "nvarchar"), col("KioskPassword", "nvarchar"),
                        col("MfaToken", "varchar"), col("RequirePasswordChange", "bit"),
                        col("EmpBaseHourlyCost", "decimal", 18, 2)],
        "tblEventLog": [col("EventID")],
        "iEmployees": [col("Employee #", "nvarchar")],
        "inventory": [col("PartID")],                 # lowercase i: not an import template
        "tblAppServiceTokens": [col("Token", "nvarchar")],
        "tblSecrets": [col("Password", "nvarchar")],
    }

    def plans(self, only=()):
        plans, excluded = plan_copy(self.TABLES, self.RULES, RESERVED, only)
        return {p.source_table: p for p in plans}, excluded

    def test_excluded_tables(self):
        plans, excluded = self.plans()
        self.assertEqual(excluded, ["iEmployees", "tblAppServiceTokens", "tblEventLog"])
        self.assertEqual(sorted(plans), ["inventory", "tblEmployee", "tblProjects", "tblSecrets"])

    def test_sensitive_columns_are_left_out_and_recorded(self):
        employee = self.plans()[0]["tblEmployee"]
        self.assertEqual([c["name"] for c in employee.columns], ["employee_id", "require_password_change"])
        self.assertEqual({s["source"] for s in employee.skipped},
                         {"Password", "KioskPassword", "MfaToken", "EmpBaseHourlyCost"})
        self.assertNotIn("[Password]", employee.select_sql)
        self.assertNotIn("MfaToken", employee.select_sql)
        self.assertNotIn("EmpBaseHourlyCost", employee.select_sql)

    def test_select_and_columns(self):
        projects = self.plans()[0]["tblProjects"]
        self.assertEqual(projects.table, "tbl_projects")
        self.assertEqual(projects.select_sql, "SELECT [ProjectID], [Order] FROM [dbo].[tblProjects]")
        self.assertEqual(projects.columns[1],
                         {"source": "Order", "name": "order_", "source_type": "nvarchar", "type": "text"})

    def test_a_table_with_nothing_left_is_not_copied(self):
        secrets = self.plans()[0]["tblSecrets"]
        self.assertEqual(secrets.columns, [])
        self.assertEqual(secrets.select_sql, "")

    def test_only(self):
        plans, _ = self.plans(only=["TBLPROJECTS"])
        self.assertEqual(list(plans), ["tblProjects"])


class SettingsFileTest(unittest.TestCase):
    """The shipped settings must keep out what was found in Total ETO on 2026-12-02."""

    def setUp(self):
        with open(DEFAULT_SETTINGS, "rb") as f:
            self.settings = tomllib.load(f)
        self.rules = CopyRules.from_settings(self.settings["copy"])

    def test_no_password_in_the_file(self):
        self.assertNotIn("password", self.settings["source"])
        self.assertNotIn("password", self.settings["warehouse"])

    def test_tables(self):
        for table in ("tblEventLog", "tblAppServiceTokens", "tblEmployeeAppServiceTokens", "tblKioskAuthenticator",
                      "tblTemporaryPasscode", "tblSystemProperties", "_tempBackupSecurity20260219",
                      "iEmployees", "iCompanies", "iGLs", "iHourTypes", "sysdiagrams"):
            self.assertTrue(self.rules.table_excluded(table), table)
        for table in ("tblProjects", "tblSpec", "tblEmployee", "tblInventory", "tblImport", "tblPurchaseOrderDetails"):
            self.assertFalse(self.rules.table_excluded(table), table)

    def test_columns(self):
        for table, column in (("tblEmployee", "Password"), ("tblEmployee", "Password2"),
                              ("tblEmployee", "KioskPassword"), ("tblEmployee", "MfaToken"),
                              ("tblEmployee", "InventorSessionToken"), ("tblEmployee", "SolidworksSessionToken"),
                              ("tblEmployee", "EmpBaseHourlyCost"), ("tblKiosk", "Password"),
                              ("tblApplication", "License")):
            self.assertIsNotNone(self.rules.column_skip_reason(table, col(column, "nvarchar")), f"{table}.{column}")
        self.assertIsNone(self.rules.column_skip_reason("tblEmployee", col("EmpName", "nvarchar")))


if __name__ == "__main__":
    unittest.main()
