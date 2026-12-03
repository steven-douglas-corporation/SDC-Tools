"""Copy Total ETO's tables into the warehouse's raw layer (raw_total_eto).

Total ETO is read, never written. Each run:

  1. Lists every table and column in Total ETO's SQL Server database.
  2. Leaves out the tables and columns named in settings.toml, and any column
     that looks like a sign-in secret.
  3. For each remaining table, refills its copy in raw_total_eto with the rows
     Total ETO holds now (a full replace: the tables are small). The warehouse
     table is created when missing and rebuilt when Total ETO's columns change.
  4. Drops copies of tables that are gone from Total ETO or are now excluded.

It all happens in one warehouse transaction, so nobody ever reads a half-filled
copy: a query against a table being refilled waits until the run is finished.
A table that fails keeps its previous rows; the run
is then recorded as failed, with the reason, in integration.batch and
integration.copied_table.

    python total_eto_copy.py              copy
    python total_eto_copy.py --dry-run    list what would be copied; changes nothing
    python total_eto_copy.py --only tblProjects --only tblSpec

Create the schema first with sql/09_total_eto_raw.sql.
"""
from __future__ import annotations

import argparse
import fnmatch
import logging
import os
import re
import sys
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Iterator, Protocol

SOURCE = "total_eto"
JOB_NAME = "total_eto_copy"
SCHEMA = "raw_total_eto"
SOURCE_KEYRING_SERVICE = "datawarehouse-total-eto"
DATABASE_KEYRING_SERVICE = "datawarehouse-postgres"     # the same entry the Paylocity loader uses
DEFAULT_SETTINGS = Path(__file__).resolve().parent / "settings.toml"
FETCH_ROWS = 5000

log = logging.getLogger(JOB_NAME)


# ── Names ────────────────────────────────────────────────────────────────────

def snake(name: str) -> str:
    """Total ETO's spelling to the warehouse's: lowercase with underscores (ADR 0006).

    tblPurchaseOrderDetails -> tbl_purchase_order_details, ProjectID -> project_id,
    "Company Zip/Postal Code" -> company_zip_postal_code.
    """
    s = re.sub(r"[^A-Za-z0-9]+", "_", name)
    s = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", s)
    s = re.sub(r"(?<=[A-Z])(?=[A-Z][a-z])", "_", s)
    s = re.sub(r"_+", "_", s).strip("_").lower()
    if not s:
        s = "unnamed"
    return f"c_{s}" if s[0].isdigit() else s


def warehouse_names(source_names: Iterable[str], reserved: frozenset[str]) -> dict[str, str]:
    """A warehouse name for each source name, in the order given.

    A name Postgres reserves (order, user, group) gets a trailing underscore so
    nobody has to quote it. Two source names that would land on the same
    warehouse name are numbered: the first keeps it, the next gets _2.
    """
    taken: set[str] = set()
    result: dict[str, str] = {}
    for source in source_names:
        base = snake(source)
        if base in reserved:
            base += "_"
        name, n = base, 1
        while name in taken:
            n += 1
            name = f"{base}_{n}"
        taken.add(name)
        result[source] = name
    return result


# ── Types ────────────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class SourceColumn:
    name: str
    type: str            # SQL Server's type name: int, nvarchar, decimal, ...
    precision: int = 0
    scale: int = 0


_SIMPLE_TYPES = {
    "int": "integer", "bigint": "bigint", "smallint": "smallint", "tinyint": "smallint",
    "bit": "boolean", "float": "double precision", "real": "real",
    "money": "numeric(19,4)", "smallmoney": "numeric(10,4)",
    "datetime": "timestamp", "datetime2": "timestamp", "smalldatetime": "timestamp",
    "date": "date", "time": "time",
    "char": "text", "varchar": "text", "nchar": "text", "nvarchar": "text", "text": "text", "ntext": "text",
    "xml": "text", "sql_variant": "text", "sysname": "text",
    "uniqueidentifier": "uuid",
    "binary": "bytea", "varbinary": "bytea", "image": "bytea", "timestamp": "bytea", "rowversion": "bytea",
}


def warehouse_type(column: SourceColumn) -> str:
    """The Postgres type for a SQL Server column. Unknown types come across as text."""
    if column.type in ("decimal", "numeric"):
        return f"numeric({column.precision},{column.scale})" if column.precision else "numeric"
    return _SIMPLE_TYPES.get(column.type, "text")


def select_expression(column: SourceColumn) -> str:
    """How the column is read from SQL Server. Types the driver can't hand over are cast to text."""
    quoted = "[" + column.name.replace("]", "]]") + "]"
    known = column.type in _SIMPLE_TYPES or column.type in ("decimal", "numeric")
    if column.type in ("sql_variant", "xml") or not known:
        return f"CAST({quoted} AS nvarchar(max))"
    return quoted


def clean(value):
    """Postgres text cannot hold a zero byte; SQL Server's can."""
    if isinstance(value, str) and "\x00" in value:
        return value.replace("\x00", "")
    return value


# ── What to copy ─────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class CopyRules:
    exclude_tables: tuple[str, ...] = ()
    exclude_columns: frozenset[str] = frozenset()       # "Table.Column", lowercased
    sensitive_words: tuple[str, ...] = ()

    @classmethod
    def from_settings(cls, copy: dict) -> "CopyRules":
        return cls(tuple(copy.get("exclude_tables", [])),
                   frozenset(c.lower() for c in copy.get("exclude_columns", [])),
                   tuple(w.lower() for w in copy.get("sensitive_words", [])))

    def table_excluded(self, table: str) -> bool:
        return any(fnmatch.fnmatchcase(table, pattern) for pattern in self.exclude_tables)

    def column_skip_reason(self, table: str, column: SourceColumn) -> str | None:
        if f"{table}.{column.name}".lower() in self.exclude_columns:
            return "listed in exclude_columns"
        if column.type != "bit":
            for word in self.sensitive_words:
                if word in column.name.lower():
                    return f"name contains '{word}'"
        return None


@dataclass
class TablePlan:
    source_table: str
    table: str                                           # warehouse name, without the schema
    columns: list[dict] = field(default_factory=list)    # {"source", "name", "source_type", "type"}
    skipped: list[dict] = field(default_factory=list)    # {"source", "reason"}
    select_sql: str = ""


def plan_copy(source_tables: dict[str, list[SourceColumn]], rules: CopyRules,
              reserved: frozenset[str], only: Iterable[str] = ()) -> tuple[list[TablePlan], list[str]]:
    """Decide what is copied. Returns (plans in name order, excluded table names)."""
    wanted = {name.lower() for name in only}
    included = sorted(t for t in source_tables if not rules.table_excluded(t))
    excluded = sorted(t for t in source_tables if rules.table_excluded(t))
    table_names = warehouse_names(included, reserved)
    plans: list[TablePlan] = []
    for source_table in included:
        if wanted and source_table.lower() not in wanted:
            continue
        plan = TablePlan(source_table, table_names[source_table])
        kept = []
        for column in source_tables[source_table]:
            reason = rules.column_skip_reason(source_table, column)
            if reason:
                plan.skipped.append({"source": column.name, "reason": reason})
            else:
                kept.append(column)
        if not kept:
            plan.skipped.append({"source": "*", "reason": "no columns left to copy"})
        column_names = warehouse_names((c.name for c in kept), reserved)
        plan.columns = [{"source": c.name, "name": column_names[c.name], "source_type": c.type,
                         "type": warehouse_type(c)} for c in kept]
        if kept:
            plan.select_sql = ("SELECT " + ", ".join(select_expression(c) for c in kept)
                               + " FROM [dbo].[" + source_table.replace("]", "]]") + "]")
        plans.append(plan)
    return plans, excluded


# ── Total ETO (SQL Server), read-only ────────────────────────────────────────

class Source(Protocol):
    def tables(self) -> dict[str, list[SourceColumn]]: ...
    def rows(self, select_sql: str) -> Iterator[tuple]: ...


def source_password(username: str) -> str:
    if os.environ.get("TOTALETO_DB_PASSWORD"):
        return os.environ["TOTALETO_DB_PASSWORD"]
    import keyring
    password = keyring.get_password(SOURCE_KEYRING_SERVICE, username)
    if not password:
        raise RuntimeError(
            f"No Total ETO password stored for {username}. As the account that runs the job, run:\n"
            f"  python -m keyring set {SOURCE_KEYRING_SERVICE} {username}\n"
            f"or set TOTALETO_DB_PASSWORD for a one-off run.")
    return password


class TotalEto:
    """Total ETO's database. Opened read-only, and this class only ever runs SELECT."""

    def __init__(self, cfg: dict):
        import pyodbc
        parts = [f"DRIVER={{{cfg.get('driver', 'ODBC Driver 17 for SQL Server')}}}", f"SERVER={cfg['server']}",
                 f"DATABASE={cfg['database']}", "ApplicationIntent=ReadOnly", "Encrypt=no",
                 f"APP={JOB_NAME}"]
        if cfg.get("username"):
            parts += [f"UID={cfg['username']}", "PWD={" + source_password(cfg["username"]).replace("}", "}}") + "}"]
        else:
            parts.append("Trusted_Connection=yes")
        self.cn = pyodbc.connect(";".join(parts), timeout=30, readonly=True)

    def tables(self) -> dict[str, list[SourceColumn]]:
        rows = self.cn.execute(
            "SELECT t.name, c.name, ty.name, c.precision, c.scale "
            "FROM sys.tables AS t "
            "JOIN sys.schemas AS s ON s.schema_id = t.schema_id "
            "JOIN sys.columns AS c ON c.object_id = t.object_id "
            "JOIN sys.types AS ty ON ty.user_type_id = c.system_type_id AND ty.system_type_id = c.system_type_id "
            "WHERE s.name = 'dbo' AND t.is_ms_shipped = 0 "
            "ORDER BY t.name, c.column_id").fetchall()
        result: dict[str, list[SourceColumn]] = {}
        for table, column, type_name, precision, scale in rows:
            result.setdefault(table, []).append(SourceColumn(column, type_name, int(precision or 0), int(scale or 0)))
        return result

    def rows(self, select_sql: str) -> Iterator[tuple]:
        cursor = self.cn.cursor()
        cursor.execute(select_sql)
        while True:
            chunk = cursor.fetchmany(FETCH_ROWS)
            if not chunk:
                break
            yield from chunk
        cursor.close()


# ── The warehouse (PostgreSQL) ───────────────────────────────────────────────

def database_password(user: str) -> str:
    if os.environ.get("PGPASSWORD"):
        return os.environ["PGPASSWORD"]
    import keyring
    password = keyring.get_password(DATABASE_KEYRING_SERVICE, user)
    if not password:
        raise RuntimeError(
            f"No database password stored for {user}. As the account that runs the job, run:\n"
            f"  python -m keyring set {DATABASE_KEYRING_SERVICE} {user}\n"
            f"or set PGPASSWORD for a one-off run.")
    return password


class Warehouse:
    def __init__(self, cfg: dict, connection=None):
        import psycopg
        from psycopg import sql
        from psycopg.types.json import Jsonb
        self.sql, self.Jsonb = sql, Jsonb
        self.cn = connection or psycopg.connect(
            host=cfg.get("host", "localhost"), port=int(cfg.get("port", 5432)), dbname=cfg["dbname"],
            user=cfg["user"], password=database_password(cfg["user"]), autocommit=True)

    def reserved_words(self) -> frozenset[str]:
        rows = self.cn.execute("SELECT word FROM pg_get_keywords() WHERE catcode IN ('R', 'T')").fetchall()
        return frozenset(r[0] for r in rows)

    def try_lock(self) -> bool:
        """One run at a time, even when someone starts it by hand during the scheduled run."""
        return self.cn.execute("SELECT pg_try_advisory_lock(hashtext(%s))", (JOB_NAME,)).fetchone()[0]

    def start_batch(self) -> int:
        return self.cn.execute("INSERT INTO integration.batch (job_name) VALUES (%s) RETURNING batch_id",
                               (JOB_NAME,)).fetchone()[0]

    def finish_batch(self, batch_id: int, counts: dict, errors: list[str]) -> None:
        self.cn.execute("UPDATE integration.batch SET finished_at = now(), status = %s, counts = %s, "
                        "error_message = %s WHERE batch_id = %s",
                        ("failed" if errors else "succeeded", self.Jsonb(counts), "\n".join(errors) or None, batch_id))

    def known_tables(self) -> dict[str, tuple[str, list]]:
        """source_table -> (warehouse table name without schema, columns as last copied)."""
        rows = self.cn.execute("SELECT source_table, table_name, columns FROM integration.copied_table "
                               "WHERE source = %s", (SOURCE,)).fetchall()
        return {r[0]: (r[1].split(".", 1)[1], r[2]) for r in rows}

    def table_exists(self, table: str) -> bool:
        return self.cn.execute("SELECT to_regclass(%s) IS NOT NULL", (f"{SCHEMA}.{table}",)).fetchone()[0]

    def refill(self, plan: TablePlan, previous_columns: list | None, rows: Iterable[tuple], batch_id: int) -> int:
        """Replace one table's rows, building or rebuilding the table when its columns changed."""
        sql = self.sql
        target = sql.Identifier(SCHEMA, plan.table)
        same_shape = previous_columns is not None and [(c["name"], c["type"]) for c in previous_columns] == \
            [(c["name"], c["type"]) for c in plan.columns]
        if same_shape and self.table_exists(plan.table):
            self.cn.execute(sql.SQL("TRUNCATE {}").format(target))
        else:
            # No CASCADE on purpose: if a view was built on the old shape, the drop fails and
            # says which view, the table keeps its rows, and a person decides.
            self.cn.execute(sql.SQL("DROP TABLE IF EXISTS {}").format(target))
            definition = sql.SQL(", ").join(
                sql.SQL("{} {}").format(sql.Identifier(c["name"]), sql.SQL(c["type"])) for c in plan.columns)
            self.cn.execute(sql.SQL("CREATE TABLE {} ({})").format(target, definition))
            self.cn.execute(sql.SQL("COMMENT ON TABLE {} IS {}").format(
                target, sql.Literal(f"Copy of Total ETO's {plan.source_table}, refilled by {JOB_NAME}.")))
        copied = 0
        copy_sql = sql.SQL("COPY {} ({}) FROM STDIN").format(
            target, sql.SQL(", ").join(sql.Identifier(c["name"]) for c in plan.columns))
        with self.cn.cursor() as cursor, cursor.copy(copy_sql) as copy:
            for row in rows:
                copy.write_row([clean(v) for v in row])
                copied += 1
        self.cn.execute(
            "INSERT INTO integration.copied_table (source, source_table, table_name, columns, skipped_columns, "
            "row_count, batch_id, copied_at, error_message) VALUES (%s, %s, %s, %s, %s, %s, %s, now(), NULL) "
            "ON CONFLICT (source, source_table) DO UPDATE SET table_name = EXCLUDED.table_name, "
            "columns = EXCLUDED.columns, skipped_columns = EXCLUDED.skipped_columns, row_count = EXCLUDED.row_count, "
            "batch_id = EXCLUDED.batch_id, copied_at = EXCLUDED.copied_at, error_message = NULL",
            (SOURCE, plan.source_table, f"{SCHEMA}.{plan.table}", self.Jsonb(plan.columns),
             self.Jsonb(plan.skipped), copied, batch_id))
        return copied

    def record_failure(self, source_table: str, error: str) -> None:
        self.cn.execute("UPDATE integration.copied_table SET error_message = %s WHERE source = %s AND source_table = %s",
                        (error, SOURCE, source_table))

    def drop_copy(self, source_table: str, table: str) -> None:
        self.cn.execute(self.sql.SQL("DROP TABLE IF EXISTS {}").format(self.sql.Identifier(SCHEMA, table)))
        self.cn.execute("DELETE FROM integration.copied_table WHERE source = %s AND source_table = %s",
                        (SOURCE, source_table))


# ── The run ──────────────────────────────────────────────────────────────────

def run(source: Source, warehouse: Warehouse, rules: CopyRules, only: Iterable[str] = ()) -> tuple[dict, list[str]]:
    """Copy everything the rules allow. Returns (counts, errors)."""
    only = list(only)
    source_tables = source.tables()
    plans, excluded = plan_copy(source_tables, rules, warehouse.reserved_words(), only)
    known = warehouse.known_tables()
    batch_id = warehouse.start_batch()
    counts = {"tables_in_source": len(source_tables), "tables_excluded": len(excluded), "tables_copied": 0,
              "rows_copied": 0, "tables_failed": 0, "tables_dropped": 0,
              "columns_skipped": sum(len(p.skipped) for p in plans)}
    errors: list[str] = []
    try:
        with warehouse.cn.transaction():
            for plan in plans:
                if not plan.columns:
                    continue
                previous = known.get(plan.source_table)
                try:
                    with warehouse.cn.transaction():          # a savepoint: this table alone rolls back
                        if previous and previous[0] != plan.table:
                            warehouse.drop_copy(plan.source_table, previous[0])
                        copied = warehouse.refill(plan, previous[1] if previous else None,
                                                  source.rows(plan.select_sql), batch_id)
                    counts["tables_copied"] += 1
                    counts["rows_copied"] += copied
                except Exception as error:                    # noqa: BLE001 - one table must not stop the rest
                    message = f"{plan.source_table}: {str(error).strip().splitlines()[0]}"
                    log.error("%s", message)
                    errors.append(message)
                    counts["tables_failed"] += 1
                    warehouse.record_failure(plan.source_table, message)
            if not only:
                # Copies of tables that left Total ETO, or that the settings now exclude.
                planned = {p.source_table for p in plans if p.columns}
                for source_table, (table, _) in known.items():
                    if source_table in planned:
                        continue
                    try:
                        with warehouse.cn.transaction():
                            warehouse.drop_copy(source_table, table)
                        counts["tables_dropped"] += 1
                        log.info("dropped %s.%s: %s is no longer copied", SCHEMA, table, source_table)
                    except Exception as error:                # noqa: BLE001
                        message = f"{source_table}: could not drop its copy: {str(error).strip().splitlines()[0]}"
                        log.error("%s", message)
                        errors.append(message)
    except Exception as error:                                # noqa: BLE001 - the whole copy rolled back
        errors.append(f"copy rolled back: {str(error).strip().splitlines()[0]}")
        counts.update(tables_copied=0, rows_copied=0, tables_dropped=0)
    warehouse.finish_batch(batch_id, counts, errors)
    return counts, errors


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--settings", type=Path, default=Path(os.environ.get("DW_TOTAL_ETO_SETTINGS", DEFAULT_SETTINGS)))
    parser.add_argument("--dry-run", action="store_true", help="list what would be copied and skipped; change nothing")
    parser.add_argument("--only", action="append", default=[], metavar="TABLE",
                        help="copy just this Total ETO table (repeatable); nothing is dropped")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s", stream=sys.stdout)

    with open(args.settings, "rb") as f:
        settings = tomllib.load(f)
    rules = CopyRules.from_settings(settings.get("copy", {}))
    source = TotalEto(settings["source"])

    if args.dry_run:
        # No warehouse connection: reserved-word renames are not applied, so a name may
        # differ by a trailing underscore from what a real run uses.
        plans, excluded = plan_copy(source.tables(), rules, frozenset(), args.only)
        for plan in plans:
            log.info("%s -> %s.%s (%d columns)", plan.source_table, SCHEMA, plan.table, len(plan.columns))
            for skipped in plan.skipped:
                log.info("    leaves out %s: %s", skipped["source"], skipped["reason"])
        log.info("%d tables would be copied; %d excluded: %s", len(plans), len(excluded), ", ".join(excluded))
        return 0

    warehouse = Warehouse(settings["warehouse"])
    if not warehouse.try_lock():
        log.info("another run is in progress; nothing done")
        return 0
    counts, errors = run(source, warehouse, rules, args.only)
    log.info("done: %s", counts)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
