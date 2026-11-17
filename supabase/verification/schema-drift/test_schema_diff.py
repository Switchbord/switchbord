#!/usr/bin/env python3
"""BORD-1086 (S4): fixture tests for schema_diff.py (stdlib unittest, no database).

    python3 -m unittest discover -s supabase/verification/schema-drift -p 'test_*.py' -v

The fixtures are small hand-written pg_dump --schema-only excerpts in pg_dump 17's format. The
tampering cases are the ones the PR #1615 review used to show that security drift in platform
schemas and owner changes were hidden.
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import schema_diff  # noqa: E402

VAULT_FN = "create_secret(new_secret text, new_name text, new_description text, new_key_id uuid)"
DEFINER_FN = "claim_next_outbox_job_leased(p_workspace_id uuid)"

# (name, type, schema, owner, body): one pg_dump TOC entry each.
BASE = [
    ("SCHEMA vault", "ACL", "-", "supabase_admin",
     "GRANT USAGE ON SCHEMA vault TO postgres WITH GRANT OPTION;\nGRANT USAGE ON SCHEMA vault TO service_role;"),
    ("outbox_jobs", "TABLE", "public", "postgres",
     "CREATE TABLE public.outbox_jobs (\n    id uuid NOT NULL,\n    workspace_id uuid NOT NULL,\n"
     "    status text NOT NULL\n);\n\n\nALTER TABLE public.outbox_jobs OWNER TO postgres;"),
    ("TABLE outbox_jobs", "ACL", "public", "postgres",
     "GRANT ALL ON TABLE public.outbox_jobs TO service_role;\nGRANT ALL ON TABLE public.outbox_jobs TO postgres;"),
    ("TABLE decrypted_secrets", "ACL", "vault", "supabase_admin",
     "GRANT SELECT,REFERENCES,DELETE,TRUNCATE ON TABLE vault.decrypted_secrets TO postgres WITH GRANT OPTION;\n"
     "GRANT SELECT,DELETE ON TABLE vault.decrypted_secrets TO service_role;"),
    ("TABLE users", "ACL", "auth", "supabase_auth_admin",
     "GRANT ALL ON TABLE auth.users TO dashboard_user;\nGRANT ALL ON TABLE auth.users TO postgres;"),
    (f"FUNCTION {VAULT_FN}", "ACL", "vault", "supabase_admin",
     f"GRANT ALL ON FUNCTION vault.{VAULT_FN} TO postgres WITH GRANT OPTION;\n"
     f"GRANT ALL ON FUNCTION vault.{VAULT_FN} TO service_role;"),
    ("FUNCTION read_workspace_secret(p_workspace_id uuid, p_secret_kind text)", "ACL", "app_private", "postgres",
     "REVOKE ALL ON FUNCTION app_private.read_workspace_secret(p_workspace_id uuid, p_secret_kind text) FROM PUBLIC;\n"
     "GRANT ALL ON FUNCTION app_private.read_workspace_secret(p_workspace_id uuid, p_secret_kind text) TO service_role;"),
    (DEFINER_FN, "FUNCTION", "public", "postgres",
     f"CREATE FUNCTION public.{DEFINER_FN} RETURNS uuid\n    LANGUAGE sql SECURITY DEFINER\n"
     "    SET search_path TO 'public', 'pg_temp'\n    AS $$ select p_workspace_id $$;\n\n\n"
     f"ALTER FUNCTION public.{DEFINER_FN} OWNER TO postgres;"),
    ("set_updated_at()", "FUNCTION", "app", "postgres",
     "CREATE FUNCTION app.set_updated_at() RETURNS trigger\n    LANGUAGE plpgsql\n"
     "    AS $$ begin new.updated_at = now(); return new; end $$;\n\n\n"
     "ALTER FUNCTION app.set_updated_at() OWNER TO postgres;"),
    ("touch_row()", "FUNCTION", "public", "postgres",
     "CREATE FUNCTION public.touch_row() RETURNS void\n    LANGUAGE sql\n    AS $$ select 1 $$;\n\n\n"
     "ALTER FUNCTION public.touch_row() OWNER TO postgres;"),
    ("metrics_daily", "VIEW", "public", "postgres",
     "CREATE VIEW public.metrics_daily AS\n SELECT outbox_jobs.workspace_id\n   FROM public.outbox_jobs;\n\n\n"
     "ALTER VIEW public.metrics_daily OWNER TO postgres;"),
    ("idx_outbox_jobs_status", "INDEX", "public", "postgres",
     "CREATE INDEX idx_outbox_jobs_status ON public.outbox_jobs USING btree (status);"),
    ("outbox_jobs_dedupe_key", "INDEX", "public", "postgres",
     "CREATE UNIQUE INDEX outbox_jobs_dedupe_key ON public.outbox_jobs USING btree (workspace_id, id);"),
    ("outbox_jobs members", "POLICY", "public", "postgres",
     "CREATE POLICY \"outbox_jobs members\" ON public.outbox_jobs FOR SELECT TO authenticated "
     "USING ((workspace_id IS NOT NULL));"),
    ("uid()", "FUNCTION", "auth", "supabase_auth_admin",
     "CREATE FUNCTION auth.uid() RETURNS uuid\n    LANGUAGE sql STABLE\n    AS $$ select null::uuid $$;\n\n\n"
     "ALTER FUNCTION auth.uid() OWNER TO supabase_auth_admin;"),
    ("FUNCTION armor(bytea)", "ACL", "extensions", "supabase_admin",
     "GRANT ALL ON FUNCTION extensions.armor(bytea) TO postgres WITH GRANT OPTION;\n"
     "GRANT ALL ON FUNCTION extensions.armor(bytea) TO dashboard_user;"),
    ("schema_migrations", "TABLE", "supabase_migrations", "postgres",
     "CREATE TABLE supabase_migrations.schema_migrations (\n    version text NOT NULL\n);"),
    ("objects", "TABLE", "storage", "supabase_storage_admin",
     "CREATE TABLE storage.objects (\n    id uuid NOT NULL\n);\n\n\nALTER TABLE storage.objects OWNER TO supabase_storage_admin;"),
    ("jobs_seq", "SEQUENCE", "public", "postgres",
     "CREATE SEQUENCE public.jobs_seq\n    START WITH 1\n    INCREMENT BY 1;\n\n\nALTER SEQUENCE public.jobs_seq OWNER TO postgres;"),
    ("messages_2026_11_17", "TABLE", "realtime", "supabase_realtime_admin",
     "CREATE TABLE realtime.messages_2026_11_17 (\n    id bigint NOT NULL\n);"),
]


def render(entries) -> str:
    parts = ["--\n-- PostgreSQL database dump\n--\n\n\\restrict abc\n\nSET statement_timeout = 0;\n"]
    for name, kind, schema, owner, body in entries:
        parts.append(f"\n--\n-- Name: {name}; Type: {kind}; Schema: {schema}; Owner: {owner}\n--\n\n{body}\n\n")
    parts.append("\\unrestrict abc\n")
    return "".join(parts)


def tamper(entries, name, kind, schema, *, body=None, append=None, replace=None, owner=None):
    """Copy of `entries` with one entry's body replaced / appended to / edited (old, new)."""
    out = []
    for entry in entries:
        e_name, e_kind, e_schema, e_owner, e_body = entry
        if (e_name, e_kind, e_schema) == (name, kind, schema):
            if body is not None:
                e_body = body
            if append is not None:
                e_body = f"{e_body}\n{append}"
            if replace is not None:
                assert replace[0] in e_body, replace
                e_body = e_body.replace(*replace)
            e_owner = owner or e_owner
        out.append((e_name, e_kind, e_schema, e_owner, e_body))
    return out


class SchemaDiffFixtures(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def write(self, label: str, entries) -> str:
        path = os.path.join(self.tmp.name, f"{label}.sql")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(render(entries))
        return path

    def diff(self, prod_entries, replay_entries=BASE) -> dict:
        return schema_diff.compare(self.write("prod", prod_entries), self.write("replay", replay_entries),
                                   "prod", "migrations")

    def only(self, report: dict) -> dict:
        self.assertEqual(report["differences"], 1, [(i["kind"], i["name"]) for i in report["items"]])
        return report["items"][0]

    # --- the baseline -------------------------------------------------------------------------

    def test_identical_dumps_have_no_differences(self) -> None:
        self.assertEqual(self.diff(BASE)["differences"], 0)

    def test_order_comments_and_owner_noise_are_ignored(self) -> None:
        reordered = list(reversed(BASE))
        reordered = tamper(reordered, "outbox_jobs", "TABLE", "public", replace=(
            "    id uuid NOT NULL,\n    workspace_id uuid NOT NULL,\n",
            "    workspace_id uuid NOT NULL,\n    id uuid NOT NULL,\n"))
        reordered = tamper(reordered, "TABLE outbox_jobs", "ACL", "public", body=(
            "GRANT ALL ON TABLE public.outbox_jobs TO postgres;\nGRANT ALL ON TABLE public.outbox_jobs TO service_role;"))
        # Owner of a SECURITY INVOKER function / a table: not privilege-relevant, still ignored.
        reordered = tamper(reordered, "set_updated_at()", "FUNCTION", "app", owner="supabase_admin", replace=(
            "OWNER TO postgres;", "OWNER TO supabase_admin;"))
        reordered = tamper(reordered, "outbox_jobs", "TABLE", "public", owner="supabase_admin", replace=(
            "OWNER TO postgres;", "OWNER TO supabase_admin;"))
        reordered = tamper(reordered, "idx_outbox_jobs_status", "INDEX", "public", append="-- a comment")
        reordered = tamper(reordered, "messages_2026_11_17", "TABLE", "realtime", body="CREATE TABLE x ();")
        self.assertEqual(self.diff(reordered)["differences"], 0)

    # --- B1: the review's tampering, now P1 in every schema -----------------------------------

    def test_anon_select_on_vault_decrypted_secrets_is_p1(self) -> None:
        item = self.only(self.diff(tamper(BASE, "TABLE decrypted_secrets", "ACL", "vault",
                                          append="GRANT SELECT ON TABLE vault.decrypted_secrets TO anon;")))
        self.assertEqual((item["severity"], item["schema"]), ("P1", "vault"))
        self.assertIn("anon", item["reason"])
        self.assertEqual(item["changed"]["prod"], ["GRANT SELECT ON TABLE vault.decrypted_secrets TO anon;"])

    def test_grant_all_on_auth_users_to_anon_is_p1(self) -> None:
        item = self.only(self.diff(tamper(BASE, "TABLE users", "ACL", "auth",
                                          append="GRANT ALL ON TABLE auth.users TO anon;")))
        self.assertEqual((item["severity"], item["schema"]), ("P1", "auth"))

    def test_execute_on_vault_create_secret_for_authenticated_is_p1(self) -> None:
        item = self.only(self.diff(tamper(BASE, f"FUNCTION {VAULT_FN}", "ACL", "vault",
                                          append=f"GRANT ALL ON FUNCTION vault.{VAULT_FN} TO authenticated;")))
        self.assertEqual(item["severity"], "P1")
        self.assertIn("authenticated", item["reason"])

    def test_control_grant_on_public_table_to_anon_is_p1(self) -> None:
        item = self.only(self.diff(tamper(BASE, "TABLE outbox_jobs", "ACL", "public",
                                          append="GRANT ALL ON TABLE public.outbox_jobs TO anon;")))
        self.assertEqual(item["severity"], "P1")

    def test_schema_level_usage_on_vault_for_anon_is_p1(self) -> None:
        item = self.only(self.diff(tamper(BASE, "SCHEMA vault", "ACL", "-",
                                          append="GRANT USAGE ON SCHEMA vault TO anon;")))
        self.assertEqual((item["severity"], item["schema"], item["name"]), ("P1", "-", "SCHEMA vault"))

    def test_missing_revoke_from_public_on_a_secret_function_is_p1(self) -> None:
        item = self.only(self.diff(tamper(BASE, "FUNCTION read_workspace_secret(p_workspace_id uuid, p_secret_kind text)",
                                          "ACL", "app_private", replace=("REVOKE ALL ON FUNCTION", "-- revoked"))))
        self.assertEqual(item["severity"], "P1")
        self.assertIn("public", item["reason"])

    def test_default_privileges_for_anon_in_storage_are_p1(self) -> None:
        extra = ("DEFAULT PRIVILEGES FOR TABLES", "DEFAULT ACL", "storage", "supabase_storage_admin",
                 "ALTER DEFAULT PRIVILEGES FOR ROLE supabase_storage_admin IN SCHEMA storage GRANT ALL ON TABLES TO anon;")
        item = self.only(self.diff([*BASE, extra]))
        self.assertEqual((item["severity"], item["where"]), ("P1", "only in prod"))

    def test_app_role_grant_inside_vault_stays_p1(self) -> None:
        item = self.only(self.diff(tamper(BASE, "TABLE decrypted_secrets", "ACL", "vault", append=(
            "SET SESSION AUTHORIZATION postgres;\n"
            "GRANT SELECT ON TABLE vault.decrypted_secrets TO switchbord_vault_reader;\n"
            "RESET SESSION AUTHORIZATION;"))))
        self.assertEqual(item["severity"], "P1")
        self.assertIn("switchbord_vault_reader", item["reason"])

    def test_definer_function_owner_change_is_reported_p1(self) -> None:
        item = self.only(self.diff(tamper(BASE, DEFINER_FN, "FUNCTION", "public", owner="supabase_admin",
                                          replace=("OWNER TO postgres;", "OWNER TO supabase_admin;"))))
        self.assertEqual((item["severity"], item["kind"]), ("P1", "FUNCTION"))
        self.assertIn("owner differs (postgres → supabase_admin)", item["reason"])
        self.assertEqual(item["changed"]["prod"], [f"ALTER FUNCTION public.{DEFINER_FN} OWNER TO supabase_admin;"])

    def test_view_owner_change_is_reported_p1(self) -> None:
        item = self.only(self.diff(tamper(BASE, "metrics_daily", "VIEW", "public",
                                          replace=("OWNER TO postgres;", "OWNER TO supabase_admin;"))))
        self.assertEqual((item["severity"], item["kind"]), ("P1", "VIEW"))
        self.assertIn("owner differs", item["reason"])

    # --- B3 (re-review): ownership by a client or non-platform role, any kind, any schema ------

    def test_table_owner_moved_to_anon_is_p1(self) -> None:
        # The owner bypasses RLS (not FORCE), so the anon key could read and write every row.
        item = self.only(self.diff(tamper(BASE, "outbox_jobs", "TABLE", "public", owner="anon",
                                          replace=("OWNER TO postgres;", "OWNER TO anon;"))))
        self.assertEqual((item["severity"], item["kind"]), ("P1", "TABLE"))
        self.assertIn("owned by a client or non-platform role: anon", item["reason"])
        self.assertEqual(item["changed"]["prod"], ["ALTER TABLE public.outbox_jobs OWNER TO anon;"])

    def test_platform_schema_table_owner_moved_to_authenticated_is_p1(self) -> None:
        item = self.only(self.diff(tamper(BASE, "objects", "TABLE", "storage", owner="authenticated", replace=(
            "OWNER TO supabase_storage_admin;", "OWNER TO authenticated;"))))
        self.assertEqual((item["severity"], item["schema"]), ("P1", "storage"))
        self.assertIn("authenticated", item["reason"])

    def test_invoker_function_and_sequence_owned_by_custom_role_are_p1(self) -> None:
        report = self.diff(tamper(tamper(BASE, "set_updated_at()", "FUNCTION", "app", replace=(
            "OWNER TO postgres;", "OWNER TO switchbord_vault_reader;")),
            "jobs_seq", "SEQUENCE", "public", replace=("OWNER TO postgres;", 'OWNER TO "Anon";')))
        got = {(i["kind"], i["severity"]) for i in report["items"]}
        self.assertEqual(got, {("FUNCTION", "P1"), ("SEQUENCE", "P1")}, report["items"])

    def test_object_only_in_prod_owned_by_anon_is_p1_even_in_a_platform_schema(self) -> None:
        extra = ("objects_shadow", "TABLE", "storage", "anon",
                 "CREATE TABLE storage.objects_shadow (\n    id uuid NOT NULL\n);\n\n\n"
                 "ALTER TABLE storage.objects_shadow OWNER TO anon;")
        item = self.only(self.diff([*BASE, extra]))
        self.assertEqual((item["severity"], item["where"]), ("P1", "only in prod"))
        self.assertIn("anon", item["reason"])

    def test_platform_to_platform_table_owner_change_stays_noise(self) -> None:
        self.assertEqual(self.diff(tamper(BASE, "objects", "TABLE", "storage", owner="supabase_admin", replace=(
            "OWNER TO supabase_storage_admin;", "OWNER TO supabase_admin;")))["differences"], 0)

    # --- existing classifications, unchanged ------------------------------------------------

    def test_platform_only_grant_noise_stays_info_and_is_listed(self) -> None:
        report = self.diff(tamper(BASE, "FUNCTION armor(bytea)", "ACL", "extensions",
                                  append="REVOKE ALL ON FUNCTION extensions.armor(bytea) FROM postgres;"))
        item = self.only(report)
        self.assertEqual(item["severity"], "info")
        markdown = schema_diff.to_markdown(report)
        self.assertIn("`FUNCTION armor(bytea)`", markdown)
        self.assertIn("REVOKE ALL FROM postgres", markdown)
        self.assertIn("| extensions | ACL | differs | 1 |", markdown)

    def test_platform_function_body_stays_info(self) -> None:
        item = self.only(self.diff(tamper(BASE, "uid()", "FUNCTION", "auth",
                                          replace=("select null::uuid", "select auth.jwt_sub()"))))
        self.assertEqual(item["severity"], "info")

    def test_cli_ledger_shape_stays_info(self) -> None:
        item = self.only(self.diff(tamper(BASE, "schema_migrations", "TABLE", "supabase_migrations",
                                          replace=("version text NOT NULL", "version text NOT NULL,\n    name text"))))
        self.assertEqual(item["severity"], "info")

    def test_public_classifications(self) -> None:
        cases = [
            (tamper(BASE, "touch_row()", "FUNCTION", "public", replace=("select 1", "select 2")), "P2"),
            (tamper(BASE, DEFINER_FN, "FUNCTION", "public", replace=("select p_workspace_id", "select null")), "P1"),
            (tamper(BASE, "outbox_jobs", "TABLE", "public", replace=("status text NOT NULL", "status text")), "P2"),
            (tamper(BASE, "outbox_jobs", "TABLE", "public", replace=("    status text NOT NULL\n", "")), "P1"),
            (tamper(BASE, "outbox_jobs_dedupe_key", "INDEX", "public", replace=("workspace_id, id", "id")), "P1"),
            (tamper(BASE, "outbox_jobs members", "POLICY", "public", replace=("IS NOT NULL", "IS NULL")), "P1"),
            (tamper(BASE, "metrics_daily", "VIEW", "public", replace=("outbox_jobs.workspace_id", "1 AS one")), "P2"),
        ]
        for prod, expected in cases:
            with self.subTest(expected=expected):
                self.assertEqual(self.only(self.diff(prod))["severity"], expected)

    def test_index_only_in_migrations_is_p2_and_its_comment_p3(self) -> None:
        replay = [*BASE, ("idx_messages_updated", "INDEX", "public", "postgres",
                          "CREATE INDEX idx_messages_updated ON public.outbox_jobs USING btree (id);"),
                  ("INDEX idx_messages_updated", "COMMENT", "public", "postgres",
                   "COMMENT ON INDEX public.idx_messages_updated IS 'keyset';")]
        report = self.diff(BASE, replay)
        self.assertEqual(report["counts"], {"P2 | only in migrations": 1, "P3 | only in migrations": 1})

    # --- helpers and CLI ----------------------------------------------------------------------

    def test_grantees(self) -> None:
        g = schema_diff.grantees
        self.assertEqual(g("GRANT ALL ON FUNCTION f(a integer, to_date text) TO anon, authenticated;"),
                         {"anon", "authenticated"})
        self.assertEqual(g("REVOKE ALL ON FUNCTION f(from_x integer) FROM PUBLIC;"), {"public"})
        self.assertEqual(g("GRANT SELECT ON TABLE t TO postgres WITH GRANT OPTION;"), {"postgres"})
        self.assertEqual(g("ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon;"),
                         {"anon"})
        self.assertEqual(g("SET SESSION AUTHORIZATION postgres;"), set())

    def test_policy_roles(self) -> None:
        r = schema_diff.policy_roles
        self.assertEqual(r('CREATE POLICY "p" ON storage.objects FOR SELECT TO anon, authenticated USING (true);'),
                         {"anon", "authenticated"})
        self.assertEqual(r('CREATE POLICY "p" ON storage.objects FOR SELECT USING (true);'), {"public"})

    def test_cli_fail_on_diff(self) -> None:
        script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "schema_diff.py")
        replay = self.write("replay", BASE)
        info_only = self.write("info", tamper(BASE, "uid()", "FUNCTION", "auth", replace=("null::uuid", "null")))
        p1 = self.write("p1", tamper(BASE, "TABLE users", "ACL", "auth", append="GRANT ALL ON TABLE auth.users TO anon;"))
        run = [sys.executable, script, "--fail-on-diff"]
        self.assertEqual(subprocess.run([*run, info_only, replay], capture_output=True).returncode, 0)
        self.assertEqual(subprocess.run([*run, p1, replay], capture_output=True).returncode, 1)


if __name__ == "__main__":
    unittest.main()
