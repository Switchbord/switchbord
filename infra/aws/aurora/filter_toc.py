#!/usr/bin/env python3
"""Filter a `pg_restore -l` TOC for a Supabase dump restored into Aurora PostgreSQL (BORD-1107, A2).

usage:
  filter_toc.py TOC_IN TOC_OUT [--excluded TSV] [--available-extensions FILE]
                [--keep-reason REASON ...] [--summary-json FILE]

Every excluded entry is commented out (a leading ';', which `pg_restore -L` skips) and listed in the
--excluded TSV with a reason code. Everything else is restored. Python 3 stdlib only.

Reason codes (see README.md):
  extension_not_available_on_aurora   EXTENSION / COMMENT - EXTENSION for an extension that Aurora does not
                                      offer (supabase_vault, pg_graphql, ...).
  auth_function_owned_by_shim         FUNCTION auth.uid/role/jwt/email (+ their ACL and COMMENT):
                                      01-auth-shim.sql creates them before the restore.
  auth_schema_precreated_by_shim      SCHEMA - auth: 01-auth-shim.sql already created it (its ACL and
                                      COMMENT entries are kept and restored).
  platform_event_trigger              Supabase platform event triggers (pg_graphql/pg_cron/pg_net grant hooks,
                                      PostgREST DDL watch). 02-post-restore.sql re-creates the DDL watch.
  vault_secrets_data                  TABLE DATA vault.secrets (needs supabase_vault and its Supabase-managed key).
  default_acl_of_platform_role        DEFAULT ACL for objects a Supabase platform role (supabase_admin,
                                      supabase_auth_admin, ...) creates. That role never creates objects on
                                      Aurora, and the master may not change its defaults.
  vault_object_acl                    ACL on vault.* tables/functions, which only exist with supabase_vault.
  pg_catalog_acl                      ACL on a pg_catalog object (GRANT ... ON FUNCTION pg_reload_conf()):
                                      only a superuser may grant those, and Aurora has no superuser.

--keep-reason REASON keeps (does not exclude) the entries of that reason. It exists for the RED
rehearsal (reproducing the 2026-11-16 restore failures); a real restore uses the defaults.
"""
import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_AVAILABLE = os.path.join(HERE, "aurora-17.11-available-extensions.txt")

REASONS = (
    "extension_not_available_on_aurora",
    "auth_function_owned_by_shim",
    "auth_schema_precreated_by_shim",
    "platform_event_trigger",
    "vault_secrets_data",
    "default_acl_of_platform_role",
    "vault_object_acl",
    "pg_catalog_acl",
)
SHIM_AUTH_FUNCTIONS = {"uid()", "role()", "jwt()", "email()"}
PLATFORM_EVENT_TRIGGERS = {
    "issue_graphql_placeholder",
    "issue_pg_cron_access",
    "issue_pg_graphql_access",
    "issue_pg_net_access",
    "pgrst_ddl_watch",
    "pgrst_drop_watch",
    "graphql_watch_ddl",
    "graphql_watch_drop",
}
# Supabase platform roles: NOLOGIN stubs on Aurora (00-roles.sql), never object creators.
PLATFORM_ROLES = {
    "supabase_admin",
    "supabase_auth_admin",
    "supabase_storage_admin",
    "supabase_realtime_admin",
    "supabase_replication_admin",
    "supabase_read_only_user",
    "supabase_etl_admin",
    "supabase_functions_admin",
    "supabase_privileged_role",
    "dashboard_user",
    "pgbouncer",
}

# "<dumpId>; <tableoid> <oid> <desc...>"
ENTRY = re.compile(r"^\s*(\d+); (\d+) (\d+) (.*)$")


def unquote(name):
    return name.strip().strip('"')


def load_available(path):
    names = set()
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line and not line.startswith("#"):
                names.add(line)
    if not names:
        raise SystemExit(f"filter_toc: no extension names in {path}")
    return names


def classify(body, available):
    """Return the reason code for one TOC entry description, or None to keep it."""
    m = re.match(r"^(?:COMMENT - )?EXTENSION (?:- )?(\S+)", body)
    if m and unquote(m.group(1)) not in available:
        return "extension_not_available_on_aurora"
    m = re.match(r"^(?:FUNCTION auth|ACL auth FUNCTION|COMMENT auth FUNCTION) (\S+)", body)
    if m and m.group(1) in SHIM_AUTH_FUNCTIONS:
        return "auth_function_owned_by_shim"
    if re.match(r"^SCHEMA - auth(\s|$)", body):
        return "auth_schema_precreated_by_shim"
    m = re.match(r"^(?:COMMENT - )?EVENT TRIGGER (?:- )?(\S+)", body)
    if m and unquote(m.group(1)) in PLATFORM_EVENT_TRIGGERS:
        return "platform_event_trigger"
    if re.match(r"^TABLE DATA vault secrets ", body):
        return "vault_secrets_data"
    if body.startswith("DEFAULT ACL "):
        owner = body.split()[-1]
        if unquote(owner) in PLATFORM_ROLES:
            return "default_acl_of_platform_role"
    if re.match(r"^ACL vault (TABLE|FUNCTION|SEQUENCE|VIEW) ", body):
        return "vault_object_acl"
    if re.match(r"^ACL pg_catalog ", body):
        return "pg_catalog_acl"
    return None


def main(argv):
    ap = argparse.ArgumentParser(description="Filter a pg_restore -l TOC for an Aurora restore (BORD-1107).")
    ap.add_argument("toc_in")
    ap.add_argument("toc_out")
    ap.add_argument("--excluded", help="TSV of excluded entries (toc_id, reason, entry)")
    ap.add_argument("--available-extensions", default=DEFAULT_AVAILABLE)
    ap.add_argument("--keep-reason", action="append", default=[], choices=REASONS)
    ap.add_argument("--summary-json", help="write {reason: count} plus totals as JSON")
    args = ap.parse_args(argv)

    available = load_available(args.available_extensions)
    keep = set(args.keep_reason)
    out_lines, excluded, kept_by_request = [], [], {}
    total = 0
    with open(args.toc_in, encoding="utf-8") as fh:
        for raw in fh:
            line = raw.rstrip("\n")
            m = ENTRY.match(line)
            if not m:
                out_lines.append(line)
                continue
            total += 1
            reason = classify(m.group(4), available)
            if reason and reason in keep:
                kept_by_request[reason] = kept_by_request.get(reason, 0) + 1
                reason = None
            if reason:
                excluded.append((m.group(1), reason, m.group(4)))
                out_lines.append(";" + line)
            else:
                out_lines.append(line)
    if total == 0:
        raise SystemExit(f"filter_toc: {args.toc_in} has no TOC entries (not a pg_restore -l listing?)")

    with open(args.toc_out, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out_lines) + "\n")
    if args.excluded:
        with open(args.excluded, "w", encoding="utf-8") as fh:
            fh.write("toc_id\treason\tentry\n")
            for row in excluded:
                fh.write("\t".join(row) + "\n")
    counts = {}
    for _, reason, _ in excluded:
        counts[reason] = counts.get(reason, 0) + 1
    summary = {"toc_entries": total, "excluded": len(excluded), "by_reason": counts,
               "kept_on_request": kept_by_request}
    if args.summary_json:
        with open(args.summary_json, "w", encoding="utf-8") as fh:
            json.dump(summary, fh, indent=2, sort_keys=True)
    print(f"filter_toc: {total} TOC entries, {len(excluded)} excluded: "
          + ", ".join(f"{k}={counts[k]}" for k in sorted(counts))
          + (f"; kept on request: {kept_by_request}" if kept_by_request else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
