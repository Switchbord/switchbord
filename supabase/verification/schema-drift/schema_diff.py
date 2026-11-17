#!/usr/bin/env python3
"""BORD-1086 (S4): normalised diff of two `pg_dump --schema-only` plain-SQL files.

    python3 supabase/verification/schema-drift/schema_diff.py PROD.sql REPLAY.sql \\
        --json drift.json --markdown drift.md

Each pg_dump TOC entry ("-- Name: X; Type: Y; Schema: Z; Owner: W") becomes one object keyed by
(type, schema, name). Bodies are normalised before comparison so the diff ignores:
  - ordering: entry order, column order inside CREATE TABLE, statement order inside ACL entries;
  - comments (`--` lines) and pg_dump's `\\restrict` / `\\unrestrict` session lines;
  - owner noise: `Owner:` in headers and `ALTER ... OWNER TO <platform role>;` statements, EXCEPT
    where the owner decides privileges (SECURITY DEFINER functions, views, materialized views,
    event triggers, schemas): there any owner change is a difference. An owner outside the
    platform allow-list (anon, authenticated, an app role) is kept for every kind, because an
    owner bypasses RLS unless FORCE and holds every privilege on the object;
  - whitespace.
Every remaining difference is reported as only-in-A, only-in-B or differs, with a severity.
Security comes first, in every schema (vault, auth and storage included): a grant or policy
difference that reaches anon, authenticated or PUBLIC, a grant to a role outside the platform
allow-list, and an owner change of a definer function or view are P1 before the
platform-schema rule can call anything "info". Info items of a security kind are listed in the
markdown, not only counted.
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
OWNER_OF = re.compile(r"^ALTER [A-Z ]+ .* OWNER TO (?P<owner>[^;]+);$", re.MULTILINE)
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
# The anon key, signed-in browser JWTs, and PUBLIC (every role, both of those included).
CLIENT_ROLES = {"anon", "authenticated", "public"}
# Roles the platform itself creates and grants to (image, GoTrue, storage-api, Realtime,
# PostgREST, Supavisor, pgsodium). A differing grant to any other role is P1 in every schema.
PLATFORM_ROLES = {
    "postgres",
    "supabase_admin",
    "supabase_auth_admin",
    "supabase_storage_admin",
    "supabase_realtime_admin",
    "supabase_replication_admin",
    "supabase_read_only_user",
    "supabase_functions_admin",
    "supabase_etl_admin",
    "supabase_privileged_role",
    "authenticator",
    "dashboard_user",
    "pgbouncer",
    "service_role",
    "pgsodium_keyholder",
    "pgsodium_keyiduser",
    "pgsodium_keymaker",
    "pg_database_owner",
    "pg_read_all_data",
    "pg_write_all_data",
}
ACL_KINDS = {"ACL", "DEFAULT ACL"}
# Kinds whose owner decides privileges: a SECURITY DEFINER function runs with its owner's rights,
# a view (unless security_invoker) reads its tables as its owner, an event trigger function runs
# for every DDL, and a schema owner can create, drop and grant in it.
OWNER_KINDS = {"FUNCTION", "PROCEDURE", "VIEW", "MATERIALIZED VIEW", "EVENT TRIGGER", "SCHEMA"}
# Kinds listed one by one in the markdown even when they are info.
SECURITY_KINDS = ACL_KINDS | {"POLICY", "ROW SECURITY"}
_PARENS = re.compile(r"\([^()]*\)")
_GRANTEES = re.compile(
    r"\b(?:TO|FROM)\s+(?P<roles>[^;]+?)(?:\s+WITH GRANT OPTION)?(?:\s+GRANTED BY\s+[^;]+?)?"
    r"(?:\s+CASCADE|\s+RESTRICT)?\s*;?\s*$"
)
_POLICY_ROLES = re.compile(r"\sTO\s+(?P<roles>.+?)(?:\s+USING\s*\(|\s+WITH CHECK\s*\(|\s*;\s*$)")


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
    if not _owner_matters(kind, statements):
        # Owners from the platform allow-list are noise here. Any other owner (anon, authenticated, an
        # app role) is kept: an owner bypasses RLS unless FORCE and holds every privilege on the object.
        statements = [s for s in statements if not _platform_owner_statement(s)]
    if kind == "TABLE":
        statements = [_sort_table_columns(s) for s in statements]
    if kind in {"ACL", "DEFAULT ACL", "PUBLICATION TABLE"}:
        statements = sorted(" ".join(s.split()) for s in statements)
    if kind == "TABLE":  # one column per line, so table_columns() can compare column names
        return "\n".join("\n".join(" ".join(line.split()) for line in s.splitlines()) for s in statements)
    return "\n".join(" ".join(s.split()) if kind != "FUNCTION" else _trim(s) for s in statements)


def _owner_matters(kind: str, statements: list[str]) -> bool:
    if kind in {"FUNCTION", "PROCEDURE"}:
        return any("SECURITY DEFINER" in s for s in statements)
    return kind in OWNER_KINDS


def _platform_owner_statement(statement: str) -> bool:
    text = " ".join(statement.split())
    if not OWNER_STMT.match(text):
        return False
    match = OWNER_OF.match(text)
    return bool(match) and _role(match["owner"]) in PLATFORM_ROLES


def foreign_owner_change(a_body: str, b_body: str) -> bool:
    """The owner differs, and one side's owner is outside the platform allow-list."""
    a_owners, b_owners = owners(a_body), owners(b_body)
    return a_owners != b_owners and bool((a_owners | b_owners) - PLATFORM_ROLES)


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


def _role(token: str) -> str:
    role = token.strip().strip('"')
    return "public" if role.upper() == "PUBLIC" else role


def grantees(statement: str) -> set[str]:
    """Roles a GRANT / REVOKE / ALTER DEFAULT PRIVILEGES statement grants to or revokes from."""
    text = " ".join(statement.split())
    if not re.match(r"^(GRANT|REVOKE|ALTER DEFAULT PRIVILEGES)\b", text):
        return set()
    previous = None
    while previous != text:  # drop signatures and column lists, so TO/FROM inside them never match
        previous, text = text, _PARENS.sub("", text)
    match = _GRANTEES.search(text)
    return {_role(r) for r in match["roles"].split(",")} if match else set()


def policy_roles(statement: str) -> set[str]:
    """Roles a CREATE POLICY applies to; pg_dump omits `TO` for PUBLIC."""
    text = " ".join(statement.split())
    if not text.startswith("CREATE POLICY"):
        return set()
    head = text.split(" USING (")[0].split(" WITH CHECK (")[0]
    match = _POLICY_ROLES.search(head + ";")
    return {_role(r) for r in match["roles"].split(",")} if match else {"public"}


def owners(body: str) -> set[str]:
    return {_role(m["owner"]) for m in OWNER_OF.finditer(body)}


def changed_statements(a_body: str, b_body: str) -> tuple[list[str], list[str]]:
    """(statements only in A, statements only in B), compared as sets of normalised lines."""
    a_lines = set(a_body.splitlines())
    b_lines = set(b_body.splitlines())
    return sorted(a_lines - b_lines), sorted(b_lines - a_lines)


def _platform_object(kind: str, schema: str, name: str) -> bool:
    if schema in PLATFORM_SCHEMAS:
        return True
    if schema != "-":
        return False
    return (
        name.split(" ")[-1] in PLATFORM_SCHEMAS
        or name.split(" ")[-1] in PLATFORM_EXTENSIONS
        or name in PLATFORM_PUBLICATIONS
        or name in PLATFORM_EVENT_TRIGGERS
    )


def severity(kind: str, schema: str, name: str, side: str, a_body: str, b_body: str) -> tuple[str, str]:
    """Returns (severity, reason). side: 'a' (only in A), 'b' (only in B) or 'diff'."""
    a_only, b_only = changed_statements(a_body, b_body)
    changed = a_only + b_only
    # 1. Security, in every schema: before any platform rule can turn it into info.
    if kind in ACL_KINDS or kind == "POLICY":
        roles: set[str] = set()
        for statement in changed:
            roles |= grantees(statement) if kind in ACL_KINDS else policy_roles(statement)
        client = sorted(roles & CLIENT_ROLES)
        if client:
            what = "grant" if kind in ACL_KINDS else "policy"
            return "P1", f"{what} difference reaching client role(s) {', '.join(client)}"
        foreign = sorted(roles - CLIENT_ROLES - PLATFORM_ROLES)
        if foreign:
            return "P1", f"grant/policy for role(s) outside the platform allow-list: {', '.join(foreign)}"
    if foreign_owner_change(a_body, b_body):
        foreign_owners = sorted((owners(a_body) | owners(b_body)) - PLATFORM_ROLES)
        return "P1", (
            f"owned by a client or non-platform role: {', '.join(foreign_owners)} "
            "(an owner bypasses RLS unless FORCE and holds every privilege)"
        )
    if side == "diff" and kind in OWNER_KINDS and owners(a_body) != owners(b_body):
        a_owner = ", ".join(sorted(owners(a_body))) or "?"
        b_owner = ", ".join(sorted(owners(b_body))) or "?"
        both = owners(a_body) | owners(b_body)
        if not _platform_object(kind, schema, name) or not both <= PLATFORM_ROLES:
            return "P1", f"owner differs ({b_owner} → {a_owner}): it runs with its owner's rights"
    # 2. Platform-managed objects: version noise unless an application role is involved.
    app_role = bool(APP_ROLE.search(a_body) or APP_ROLE.search(b_body))
    if schema in PLATFORM_SCHEMAS and not (schema == "realtime" and kind == "POLICY") and not app_role:
        return "info", "Supabase platform-managed schema (version noise, not migrations)"
    if schema == "supabase_migrations":
        return "info", "Supabase CLI ledger shape (CLI version, not migrations)"
    if schema == "-" and not app_role and _platform_object(kind, schema, name):
        return "info", "platform-managed cluster object (image / Realtime / PostgREST)"
    if app_role and kind in ACL_KINDS:
        return "P1", "grant to an application role that no migration creates"
    text = a_body or b_body
    if kind in {"ROW SECURITY", "POLICY", "ACL", "DEFAULT ACL", "EVENT TRIGGER"}:
        return "P1", "security: RLS / policy / grant"
    if kind in {"FUNCTION", "PROCEDURE"}:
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
        owner_lines_only = kind in OWNER_KINDS or (
            kind not in SECURITY_KINDS and foreign_owner_change(a_body, b_body)
        )
        if (
            kind in SECURITY_KINDS
            or (kind in OWNER_KINDS and owners(a_body) != owners(b_body))
            or foreign_owner_change(a_body, b_body)
        ):
            a_only, b_only = changed_statements(a_body, b_body)
            if owner_lines_only:  # only the owner lines; the body diff is below
                a_only = [s for s in a_only if OWNER_OF.match(s)]
                b_only = [s for s in b_only if OWNER_OF.match(s)]
            item["changed"] = {a_label: a_only, b_label: b_only}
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


def _brief(statement: str) -> str:
    """A changed statement without its object name: `GRANT SELECT TO anon`, `OWNER TO postgres`."""
    text = " ".join(statement.split()).rstrip(";")
    owner = re.match(r"^ALTER [A-Z ]+? .* (OWNER TO .+)$", text)
    if owner:
        return owner[1]
    grant = re.match(r"^(GRANT|REVOKE) (.+?) ON .+ (TO|FROM) ([^()]+)$", text)
    if grant:
        return f"{grant[1]} {grant[2]} {grant[3]} {grant[4]}"
    return text.replace("ALTER DEFAULT PRIVILEGES ", "")


def to_markdown(report: dict) -> str:
    a_label, b_label = report["a"], report["b"]
    out = [
        f"Objects: {a_label} {report['objects'][a_label]}, {b_label} {report['objects'][b_label]}; "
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
    by_group = Counter((i["schema"], i["kind"], i["where"]) for i in info)
    out += [
        "",
        f"Platform-managed differences (info): {len(info)}, by schema and type:",
        "",
        "| Schema | Type | Where | Count |",
        "| --- | --- | --- | --- |",
    ]
    out += [f"| {s} | {k} | {w} | {n} |" for (s, k, w), n in sorted(by_group.items())]
    listed = [i for i in info if "changed" in i]
    out += [
        "",
        f"Info differences of a security kind (grants, default privileges, policies, RLS flags, owners), "
        f"all {len(listed)} listed. None reaches anon, authenticated or PUBLIC or a non-platform role "
        "(those are P1 above):",
        "",
        f"| Where | Type | Schema | Name | Changed in {a_label} | Changed in {b_label} |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for item in sorted(listed, key=lambda i: (i["schema"], i["kind"], i["name"])):
        name = item["name"].replace("|", "\\|")
        cells = [
            "; ".join(dict.fromkeys(_brief(s) for s in item["changed"][label]))[:300].replace("|", "\\|") or "-"
            for label in (a_label, b_label)
        ]
        out.append(f"| {item['where']} | {item['kind']} | {item['schema']} | `{name}` | {cells[0]} | {cells[1]} |")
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
