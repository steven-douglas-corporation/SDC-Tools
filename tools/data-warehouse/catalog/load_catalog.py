"""Load the model design (catalog/model.toml) into the warehouse's catalog tables.

The design file is the authority. This replaces catalog.model_table and
catalog.fact_dimension with what the file says, in one transaction, so the
tables always hold exactly one version of the design. Create the tables first
with sql/08_catalog.sql.

    python catalog/load_catalog.py            load into the warehouse
    python catalog/load_catalog.py --check    only check the file; no database

Sign-in: you, with your Windows account (the same as psql or DBeaver), and the
script switches to the owner with SET ROLE dw_loader. Pass --user and set
PGPASSWORD to sign in another way. Host, port and database come from
ingest/settings.toml unless given.
"""
from __future__ import annotations

import argparse
import sys
import tomllib
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_MODEL = HERE / "model.toml"
DEFAULT_SETTINGS = HERE.parent / "ingest" / "settings.toml"

DESIGN_STATUSES = ("roadmap", "proposed")
SUBJECT_AREAS = ("cost_and_revenue", "labor_and_schedule")


class ModelError(ValueError):
    """The design file is wrong. The message lists every problem found."""


def _is_snake(name: object) -> bool:
    return (isinstance(name, str) and name != "" and name == name.lower()
            and name[0].isalpha() and all(c.isalnum() or c == "_" for c in name))


def build_rows(model: dict) -> tuple[list[tuple], list[tuple]]:
    """Turn the parsed design into rows for the two tables, or raise ModelError.

    Returns (model_table rows, fact_dimension rows). model_table rows are
    (table_name, kind, subject_area, design_status, grain, description, source, sort_order);
    fact_dimension rows are (fact_name, dimension_name, link).
    """
    problems: list[str] = []
    tables: list[tuple] = []
    links: list[tuple] = []
    dimensions: set[str] = set()
    seen: set[str] = set()

    def common(entry: dict, kind: str, position: int) -> str | None:
        name = entry.get("name")
        label = f"{kind} #{position} ({name!r})"
        if not _is_snake(name):
            problems.append(f"{label}: name must be lowercase with underscores")
            return None
        if f"{kind}.{name}" in seen:
            problems.append(f"{label}: listed twice")
            return None
        seen.add(f"{kind}.{name}")
        if entry.get("design_status") not in DESIGN_STATUSES:
            problems.append(f"{label}: design_status must be one of {', '.join(DESIGN_STATUSES)}")
        if not entry.get("source"):
            problems.append(f"{label}: source is missing")
        return name

    for position, entry in enumerate(model.get("dimension", []), start=1):
        name = common(entry, "dimension", position)
        if name is None:
            continue
        if not entry.get("description"):
            problems.append(f"dimension {name}: description is missing")
        dimensions.add(name)
        tables.append((f"dimension.{name}", "dimension", None, entry.get("design_status"),
                       None, entry.get("description"), entry.get("source"), len(tables) + 1))

    for position, entry in enumerate(model.get("fact", []), start=1):
        name = common(entry, "fact", position)
        if name is None:
            continue
        if entry.get("subject_area") not in SUBJECT_AREAS:
            problems.append(f"fact {name}: subject_area must be one of {', '.join(SUBJECT_AREAS)}")
        if not entry.get("grain"):
            problems.append(f"fact {name}: grain is missing")
        keys, codes = entry.get("keys", []), entry.get("codes", [])
        if not keys and not codes:
            problems.append(f"fact {name}: uses no dimensions")
        for dimension in sorted(set(keys) & set(codes)):
            problems.append(f"fact {name}: {dimension} is in both keys and codes")
        for link, used in (("key", keys), ("code", codes)):
            for dimension in used:
                if dimension not in dimensions:
                    problems.append(f"fact {name}: {dimension} is not a dimension in this file")
                else:
                    links.append((f"fact.{name}", f"dimension.{dimension}", link))
        tables.append((f"fact.{name}", "fact", entry.get("subject_area"), entry.get("design_status"),
                       entry.get("grain"), entry.get("description"), entry.get("source"), len(tables) + 1))

    for key in model:
        if key not in ("dimension", "fact"):
            problems.append(f"unknown section [{key}]")
    if not tables:
        problems.append("the file lists no dimensions or facts")
    if problems:
        raise ModelError("\n".join(problems))
    return tables, sorted(set(links))


def load(connection, tables: list[tuple], links: list[tuple]) -> None:
    """Replace both tables with these rows. One transaction: all of it or none."""
    with connection.transaction():
        connection.execute("SET LOCAL ROLE dw_loader")
        connection.execute("DELETE FROM catalog.fact_dimension")
        connection.execute("DELETE FROM catalog.model_table")
        with connection.cursor() as cursor:
            cursor.executemany(
                "INSERT INTO catalog.model_table (table_name, kind, subject_area, design_status, grain, "
                "description, source, sort_order) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)", tables)
            cursor.executemany(
                "INSERT INTO catalog.fact_dimension (fact_name, dimension_name, link) VALUES (%s, %s, %s)", links)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--model", type=Path, default=DEFAULT_MODEL)
    parser.add_argument("--settings", type=Path, default=DEFAULT_SETTINGS)
    parser.add_argument("--check", action="store_true", help="check the file only; do not touch the database")
    parser.add_argument("--host")
    parser.add_argument("--port", type=int)
    parser.add_argument("--dbname")
    parser.add_argument("--user", help="default: your own sign-in")
    args = parser.parse_args()

    with open(args.model, "rb") as f:
        model = tomllib.load(f)
    try:
        tables, links = build_rows(model)
    except ModelError as error:
        print(f"{args.model} has problems:\n{error}", file=sys.stderr)
        return 1
    print(f"{args.model.name}: {len(tables)} tables, {len(links)} fact-to-dimension links")
    if args.check:
        return 0

    with open(args.settings, "rb") as f:
        warehouse = tomllib.load(f).get("warehouse", {})
    import psycopg
    connect = {"host": args.host or warehouse.get("host", "localhost"),
               "port": args.port or int(warehouse.get("port", 5432)),
               "dbname": args.dbname or warehouse["dbname"]}
    if args.user:
        connect["user"] = args.user
    with psycopg.connect(**connect) as connection:
        load(connection, tables, links)
        drift = connection.execute(
            "SELECT status, count(*) FROM catalog.model_status GROUP BY status ORDER BY status").fetchall()
    print("Loaded. In the database now: " + ", ".join(f"{count} {status}" for status, count in drift))
    return 0


if __name__ == "__main__":
    sys.exit(main())
