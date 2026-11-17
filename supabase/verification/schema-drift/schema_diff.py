#!/usr/bin/env python3
"""BORD-1086 (S4): normalised diff of two `pg_dump --schema-only` plain-SQL files.

    python3 supabase/verification/schema-drift/schema_diff.py PROD.sql REPLAY.sql \
        --json drift.json --markdown drift.md

Each pg_dump TOC entry ("-- Name: X; Type: Y; Schema: Z; Owner: W") becomes one object keyed by
(type, schema, name). Bodies are normalised before comparison so the diff ignores:
  - ordering: entry order, column order inside CREATE TABLE, statement order inside ACL entries;
  - comments (`--` lines) and pg_dump's `\\restrict` / `\\unrestrict` session lines;
  - owner noise: `Owner:` in headers and `ALTER ... OWNER TO ...;` statements;
  - whitespace.
Every remaining difference is reported as only-in-A, only-in-B or differs, with a severity.
Stdlib only; reads files, writes reports, never connects to a database.
"""

from __future__ import annotations

import argparse
import difflib
import json
import re
import sys
from collections import Counter, defaultdict

HEADER = re.compile(
    r"^-- Name: (?P<name>.*?); Type: (?P<type>[A-Z][A-Z ]*?); Schema: (?P<schema>[^;]+); Owner: (?P<owner>.*)$"
)
OWNER_STMT = re.compile(r"^ALTER [A-Z ]+ .* OWNER TO [^;]+;$")
# Supabase-managed schemas: differences there come from platform versions, not from migrations.
PLATFORM_SCHEMAS = {
    "auth",
    "storage",
    "realtime",
    "vault",
    "extensions",
    "graphql",
    "graphql_public",
    "pgbouncer",
    "supabase_functions",
    "net",
    "cron",
    "pgsodium",
}
# Realtime creates one partition per day; their names are timestamps, not drift.
DAILY_PARTITION = re.compile(r"messages_\d{4}_\d{2}_\d{2}")
# Cluster-level objects owned by the platform (image defaults, Realtime, PostgREST, supautils).
PLATFORM_EXTENSIONS = {"pg_graphql", "pg_stat_statements", "pgsodium", "supabase_vault", "pg_net", "pg_cron"}
PLATFORM_PUBLICATIONS = {"supabase_realtime_messages_publication"}
PLATFORM_EVENT_TRIGGERS = {
    "issue_graphql_placeholder",
    "issue_pg_cron_access",
    "issue_pg_graphql_access",
    "issue_pg_net_access",
    "pgrst_ddl_watch",
    "pgrst_drop_watch",
}
# Grants to an application role are drift even inside a platform schema (e.g. vault).
APP_ROLE = re.compile(r"\bswitchbord_\w+")


def parse_dump(path: str) -> dict[tuple[str, str, str], list[str]]:
    entries: dict[tuple[str, str, str], list[str]] = defaultdict(list)
    key: tuple[str, str, str] | None = None
    with open(path, encoding="utf-8") as handle:
        for raw in handle:
            line = raw.rstrip("\n")
            match = HEADER.match(line)
            if match:
                key = (match["type"].strip(), match["schema"].strip(), match["name"].strip())
                entries[key].append("")  # separator between repeated keys
                continue
            if key is None:
                continue
            entries[key][-1] += line + "\n"
    return entries


def normalise(kind: str, body: str) -> str:
    statements: list[str] = []
    current: list[str] = []
    for raw in body.splitlines():
        line = raw.rstrip()
        stripped = line.strip()
        if not stripped or stripped.startswith("--"):
            continue
        if stripped.startswith("\\restrict") or stripped.startswith("\\unrestrict"):
            continue
        if stripped.startswith("SET default_tablespace") or stripped.startswith(
            "SET default_table_access_method"
        ):
            continue
        current.append(line)
        # A statement ends at a top-level ';' line end (function bodies end with "$$;").
        if stripped.endswith(";") and not _inside_dollar_quote("\n".join(current)):
            statements.append("\n".join(current))
            current = []
    if current:
        statements.append("\n".join(current))
    statements = [s for s in statements if not OWNER_STMT.match(" ".join(s.split()))]
    if kind == "TABLE":
        statements = [_sort_table_columns(s) for s in statements]
    if kind in {"ACL", "DEFAULT ACL", "PUBLICATION TABLE"}:
        statements = sorted(" ".join(s.split()) for s in statements)
    return "\n".join(" ".join(s.split()) if kind != "FUNCTION" else _trim(s) for s in statements)


def _trim(statement: str) -> str:
    return "\n".join(line.rstrip() for line in statement.splitlines()).strip()


def _inside_dollar_quote(text: str) -> bool:
    tags = re.findall(r"\$[A-Za-z_]*\$", text)
    return len(tags) % 2 == 1


def _sort_table_columns(statement: str) -> str:
    lines = statement.splitlines()
    if not lines or not lines[0].lstrip().startswith("CREATE") or "(" not in lines[0]:
        return statement
    try:
        close = max(i for i, line in enumerate(lines) if line.startswith(")"))
    except ValueError:
        return statement
    columns = sorted(line.strip().rstrip(",") for line in lines[1:close])
    return "\n".join([lines[0], *columns, *lines[close:]])


def table_columns(body: str) -> set[str]:
    cols: set[str] = set()
    for line in body.splitlines()[1:]:
        if line.startswith(")"):
            break
        token = line.strip().split(" ")[0]
        if token and token.upper() != "CONSTRAINT":
            cols.add(token)
    return cols


def severity(kind: str, schema: str, name: str, side: str, a_body: str, b_body: str) -> tuple[str, str]:
    """Returns (severity, reason). side: 'a' (only in A), 'b' (only in B) or 'diff'."""
    app_role = bool(APP_ROLE.search(a_body) or APP_ROLE.search(b_body))
    if schema in PLATFORM_SCHEMAS and not (schema == "realtime" and kind == "POLICY") and not app_role:
        return "info", "Supabase platform-managed schema (version noise, not migrations)"
    if schema == "supabase_migrations":
        return "info", "Supabase CLI ledger shape (CLI version, not migrations)"
    if schema == "-" and not app_role:
        target = name.split(" ")[-1]
        if (
            target in PLATFORM_SCHEMAS
            or target in PLATFORM_EXTENSIONS
            or name in PLATFORM_PUBLICATIONS
            or name in PLATFORM_EVENT_TRIGGERS
        ):
            return "info", "platform-managed cluster object (image / Realtime / PostgREST)"
    if app_role and kind in {"ACL", "DEFAULT ACL"}:
        return "P1", "grant to an application role that no migration creates"
    text = a_body or b_body
    if kind in {"ROW SECURITY", "POLICY", "ACL", "DEFAULT ACL", "EVENT TRIGGER"}:
        return "P1", "security: RLS / policy / grant"
    if kind == "FUNCTION":
        if "SECURITY DEFINER" in a_body or "SECURITY DEFINER" in b_body:
            return "P1", "SECURITY DEFINER function"
        return "P2", "function definition"
    if kind == "TRIGGER":
        return "P1", "trigger changes write behaviour"
    if kind == "TYPE":
        return "P1", "type / enum values"
    if kind == "INDEX":
        if "CREATE UNIQUE INDEX" in text:
            return "P1", "unique index (constraint / ON CONFLICT target)"
        return "P2", "non-unique index (performance)"
    if kind == "CONSTRAINT":
        return "P1", "constraint (integrity)"
    if kind == "FK CONSTRAINT":
        return "P2", "foreign key"
    if kind == "TABLE":
        if side != "diff":
            return "P1", "table exists on one side only"
        missing = table_columns(a_body) ^ table_columns(b_body)
        if missing:
            return "P1", "columns differ: " + ", ".join(sorted(missing))
        return "P2", "column type / default / nullability differs"
    if kind in {"PUBLICATION", "PUBLICATION TABLE"}:
        return "P2", "realtime publication membership"
    if kind in {"SCHEMA", "EXTENSION", "VIEW", "MATERIALIZED VIEW", "SEQUENCE"}:
        return "P2", kind.lower()
    if kind == "COMMENT":
        return "P3", "comment text"
    return "P3", kind.lower()


def compare(a_path: str, b_path: str, a_label: str, b_label: str) -> dict:
    a = parse_dump(a_path)
    b = parse_dump(b_path)
    items = []
    for key in sorted(set(a) | set(b)):
        kind, schema, name = key
        if schema == "realtime" and DAILY_PARTITION.search(name):
            continue
        a_body = normalise(kind, "".join(a.get(key, [])))
        b_body = normalise(kind, "".join(b.get(key, [])))
        if key in a and key in b:
            if a_body == b_body:
                continue
            side = "diff"
        else:
            side = "a" if key in a else "b"
        sev, reason = severity(kind, schema, name, side, a_body, b_body)
        item: dict[str, object] = {
            "kind": kind,
            "schema": schema,
            "name": name,
            "where": {"a": f"only in {a_label}", "b": f"only in {b_label}", "diff": "differs"}[side],
            "severity": sev,
            "reason": reason,
        }
        if side == "diff":
            delta = list(
                difflib.unified_diff(
                    b_body.splitlines(), a_body.splitlines(), b_label, a_label, n=0, lineterm=""
                )
            )
            item["diff"] = [line[:240] for line in delta[2:42]]
        items.append(item)
    counts = Counter((i["severity"], i["where"]) for i in items)
    return {
        "a": a_label,
        "b": b_label,
        "objects": {a_label: len(a), b_label: len(b)},
        "differences": len(items),
        "counts": {f"{s} | {w}": n for (s, w), n in sorted(counts.items())},
        "items": items,
    }


def to_markdown(report: dict) -> str:
    out = [
        f"Objects: {report['a']} {report['objects'][report['a']]}, {report['b']} {report['objects'][report['b']]}; "
        f"differences: {report['differences']}.",
        "",
        "| Severity | Where | Count |",
        "| --- | --- | --- |",
    ]
    for key, count in report["counts"].items():
        sev, where = key.split(" | ")
        out.append(f"| {sev} | {where} | {count} |")
    out += ["", "| Sev | Where | Type | Schema | Name | Why |", "| --- | --- | --- | --- | --- | --- |"]
    order = {"P1": 0, "P2": 1, "P3": 2, "info": 3}
    for item in sorted(report["items"], key=lambda i: (order[i["severity"]], i["schema"], i["kind"], i["name"])):
        if item["severity"] == "info":
            continue
        name = item["name"].replace("|", "\\|")
        out.append(
            f"| {item['severity']} | {item['where']} | {item['kind']} | {item['schema']} | `{name}` | {item['reason']} |"
        )
    info = [i for i in report["items"] if i["severity"] == "info"]
    out += ["", f"Platform-managed differences (info, not listed): {len(info)}."]
    return "\n".join(out) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("a", help="first dump (e.g. production)")
    parser.add_argument("b", help="second dump (e.g. migration replay)")
    parser.add_argument("--a-label", default="prod")
    parser.add_argument("--b-label", default="migrations")
    parser.add_argument("--json")
    parser.add_argument("--markdown")
    parser.add_argument("--fail-on-diff", action="store_true", help="exit 1 when non-info differences remain")
    args = parser.parse_args()
    report = compare(args.a, args.b, args.a_label, args.b_label)
    if args.json:
        with open(args.json, "w", encoding="utf-8") as handle:
            json.dump(report, handle, indent=2)
    if args.markdown:
        with open(args.markdown, "w", encoding="utf-8") as handle:
            handle.write(to_markdown(report))
    print(json.dumps({k: report[k] for k in ("objects", "differences", "counts")}, indent=2))
    blocking = [i for i in report["items"] if i["severity"] != "info"]
    return 1 if args.fail_on_diff and blocking else 0


if __name__ == "__main__":
    sys.exit(main())
