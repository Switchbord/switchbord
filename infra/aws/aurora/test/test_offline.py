#!/usr/bin/env python3
"""BORD-1107: offline unit tests for filter_toc.py and scram_verifier.py (no database, stdlib only).

  python3 -B -m unittest discover -s infra/aws/aurora/test -p 'test_offline.py' -v
"""
import base64
import hashlib
import hmac
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
AURORA = os.path.dirname(HERE)
sys.path.insert(0, AURORA)

import filter_toc  # noqa: E402
import scram_verifier  # noqa: E402

sys.path.insert(0, HERE)
import test_parity  # noqa: E402  (stdlib only; main() runs only as a script)

REPO = os.path.dirname(os.path.dirname(os.path.dirname(AURORA)))
WORKFLOW = os.path.join(REPO, ".github", "workflows", "aurora-compat.yml")

TOC = """;
; Archive created at 2026-11-18 00:00:00 UTC
;
21; 2615 16457 SCHEMA - auth supabase_admin
5983; 0 0 ACL - SCHEMA auth supabase_admin
17; 2615 16394 SCHEMA - extensions postgres
2; 3079 16395 EXTENSION - uuid-ossp 
5995; 0 0 COMMENT - EXTENSION "uuid-ossp" 
5; 3079 16604 EXTENSION - supabase_vault 
5994; 0 0 COMMENT - EXTENSION supabase_vault 
440; 1255 16501 FUNCTION auth uid() supabase_auth_admin
6013; 0 0 ACL auth FUNCTION uid() supabase_auth_admin
7140; 0 0 COMMENT auth FUNCTION uid() supabase_auth_admin
760; 1255 16511 FUNCTION auth jwt() supabase_auth_admin
761; 1255 16512 FUNCTION auth some_other_function() supabase_auth_admin
6201; 0 0 COMMENT auth TABLE audit_log_entries supabase_auth_admin
3974; 3466 16572 EVENT TRIGGER - pgrst_ddl_watch supabase_admin
4579; 3466 17161 EVENT TRIGGER - ensure_rls postgres
4580; 0 16610 TABLE DATA vault secrets supabase_admin
2776; 826 16453 DEFAULT ACL public DEFAULT PRIVILEGES FOR SEQUENCES postgres
2777; 826 16454 DEFAULT ACL public DEFAULT PRIVILEGES FOR SEQUENCES supabase_admin
2784; 826 16553 DEFAULT ACL auth DEFAULT PRIVILEGES FOR SEQUENCES supabase_auth_admin
6468; 0 0 ACL vault TABLE secrets supabase_admin
6194; 0 0 ACL vault FUNCTION create_secret(new_secret text, new_name text, new_description text, new_key_id uuid) supabase_admin
5988; 0 0 ACL - SCHEMA vault supabase_admin
6074; 0 0 ACL pg_catalog FUNCTION pg_reload_conf() supabase_admin
6043; 0 0 ACL extensions FUNCTION pg_stat_statements_reset(userid oid, dbid oid, queryid bigint, minmax_only boolean) supabase_admin
6871; 3256 35837 POLICY conversation_notes Note authors can update their own notes postgres
"""
EXPECTED = {
    "21": "auth_schema_precreated_by_shim",
    "5": "extension_not_available_on_aurora",
    "5994": "extension_not_available_on_aurora",
    "440": "auth_function_owned_by_shim",
    "6013": "auth_function_owned_by_shim",
    "7140": "auth_function_owned_by_shim",
    "760": "auth_function_owned_by_shim",
    "3974": "platform_event_trigger",
    "4580": "vault_secrets_data",
    "2777": "default_acl_of_platform_role",
    "2784": "default_acl_of_platform_role",
    "6468": "vault_object_acl",
    "6194": "vault_object_acl",
    "6074": "pg_catalog_acl",
}


class FilterTocTest(unittest.TestCase):
    def run_filter(self, *extra):
        with tempfile.TemporaryDirectory() as d:
            toc_in, toc_out, excl, avail = (os.path.join(d, n) for n in ("in", "out", "excl.tsv", "avail"))
            with open(toc_in, "w") as fh:
                fh.write(TOC)
            with open(avail, "w") as fh:
                fh.write("# test list\nuuid-ossp\npgcrypto\n")
            old = sys.stdout
            sys.stdout = io.StringIO()
            try:
                rc = filter_toc.main([toc_in, toc_out, "--excluded", excl, "--available-extensions", avail, *extra])
            finally:
                sys.stdout = old
            self.assertEqual(rc, 0)
            with open(toc_out) as fh:
                out = fh.read().splitlines()
            with open(excl) as fh:
                rows = [ln.split("\t") for ln in fh.read().splitlines()[1:]]
            return out, {r[0]: r[1] for r in rows}

    def test_reason_codes(self):
        out, excluded = self.run_filter()
        self.assertEqual(excluded, EXPECTED)
        for line in out:
            m = re.match(r"^(;?)\s*(\d+);", line)
            if m:
                self.assertEqual(bool(m.group(1)), m.group(2) in EXPECTED, line)

    def test_kept_entries(self):
        out, excluded = self.run_filter()
        for toc_id in ("5983", "17", "2", "5995", "761", "6201", "4579", "2776", "5988", "6043", "6871"):
            self.assertNotIn(toc_id, excluded)
            self.assertTrue(any(ln.startswith(f"{toc_id};") for ln in out), toc_id)

    def test_keep_reason_reproduces_custody_filter(self):
        _, excluded = self.run_filter("--keep-reason", "auth_schema_precreated_by_shim", "--keep-reason",
                                      "default_acl_of_platform_role", "--keep-reason", "vault_object_acl",
                                      "--keep-reason", "pg_catalog_acl")
        self.assertEqual(set(excluded.values()), {"extension_not_available_on_aurora", "auth_function_owned_by_shim",
                                                  "platform_event_trigger", "vault_secrets_data"})

    def test_shipped_extension_list(self):
        names = filter_toc.load_available(filter_toc.DEFAULT_AVAILABLE)
        self.assertEqual(len(names), 101)
        self.assertTrue({"citext", "pg_stat_statements", "pg_trgm", "pgcrypto", "plpgsql", "uuid-ossp"} <= names)
        self.assertFalse({"supabase_vault", "pg_graphql", "pgsodium", "pg_net", "safeupdate"} & names)


class ScramTest(unittest.TestCase):
    def test_rfc7677_vector(self):
        # RFC 7677 section 3: user "user", password "pencil"; the server signature must match.
        salt = base64.b64decode("W22ZaJ0SNY7soEsUEjb6gQ==")
        _, stored_key, server_key = scram_verifier.scram_keys(b"pencil", salt, 4096)
        nonce = "rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0"
        auth_message = (f"n=user,r=rOprNGfwEbeRWgbNEkqO,r={nonce},s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096,"
                        f"c=biws,r={nonce}").encode()
        server_signature = hmac.new(server_key, auth_message, hashlib.sha256).digest()
        self.assertEqual(base64.b64encode(server_signature).decode(), "6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=")
        self.assertEqual(len(stored_key), 32)

    def test_verifier_format(self):
        v = scram_verifier.verifier(b"correct horse battery staple")
        self.assertRegex(v, r"^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$")
        self.assertNotEqual(v, scram_verifier.verifier(b"correct horse battery staple"))  # random salt

    def test_saslprep_normalisation(self):
        self.assertEqual(scram_verifier.normalise(b"plain ascii\x07"), b"plain ascii\x07")  # ASCII: as is
        self.assertEqual(scram_verifier.normalise("a\u00a0b\u00adc".encode()), b"a bc")  # C.1.2 -> space, B.1 removed
        self.assertEqual(scram_verifier.normalise("\u2168".encode()), b"IX")  # NFKC
        raw = "x\u0080y".encode()
        self.assertEqual(scram_verifier.normalise(raw), raw)  # prohibited -> raw bytes, as PostgreSQL
        self.assertEqual(scram_verifier.normalise(b"\xff\xfe-not-utf8"), b"\xff\xfe-not-utf8")

    def run_cli(self, args, stdin):
        return subprocess.run([sys.executable, os.path.join(AURORA, "scram_verifier.py"), *args], input=stdin,
                              capture_output=True, check=False)

    def test_cli_never_prints_the_secret(self):
        secret = b"sb12-test-secret-" + os.urandom(8).hex().encode()
        for stdin in (secret + b"\n", b'{"password": "' + secret + b'"}'):
            check = self.run_cli(["--check"], stdin)
            self.assertEqual((check.returncode, check.stdout), (0, b"secret: ok\n"))
            sql = self.run_cli(["--emit-sql", "authenticator"], stdin)
            self.assertEqual(sql.returncode, 0)
            self.assertNotIn(secret, sql.stdout + sql.stderr)
            self.assertRegex(sql.stdout.decode(), r"\nALTER ROLE authenticator PASSWORD 'SCRAM-SHA-256\$4096:[^']+';\n$")

    def test_cli_rejects_bad_input(self):
        self.assertNotEqual(self.run_cli(["--check"], b"").returncode, 0)
        self.assertNotEqual(self.run_cli(["--check"], b"short\n").returncode, 0)
        self.assertNotEqual(self.run_cli(["--check"], b'{"user": "x"}').returncode, 0)
        self.assertNotEqual(self.run_cli(["--emit-sql", "Bad;Role"], b"0123456789abcdef0123").returncode, 0)


class RestoreLogTest(unittest.TestCase):
    """restore_log.py fails closed: the R1 runbook expects 0 failed TOC entries (README step 4)."""

    LOG_FAILED = ("pg_restore: creating POLICY \"public.t p\"\n"
                  "pg_restore: from TOC entry 6871; 3256 35837 POLICY public t p postgres\n"
                  "pg_restore: error: could not execute query: ERROR:  function auth.uid() does not exist\n"
                  "pg_restore: warning: errors ignored on restore: 1\n")
    LOG_CLEAN = "pg_restore: creating POLICY \"public.t p\"\n"

    def run_log(self, text):
        with tempfile.TemporaryDirectory() as d:
            log, toc, out = (os.path.join(d, n) for n in ("restore.log", "toc.list", "summary.json"))
            with open(log, "w", encoding="utf-8") as fh:
                fh.write(text)
            with open(toc, "w", encoding="utf-8") as fh:
                fh.write("6871; 3256 35837 POLICY public t p postgres\n")
            res = subprocess.run([sys.executable, "-B", os.path.join(HERE, "restore_log.py"), log, toc, "--json", out],
                                 capture_output=True, text=True, check=False)
            with open(out, encoding="utf-8") as fh:
                return res, json.load(fh)

    def test_exit_1_on_failed_entries(self):
        res, summary = self.run_log(self.LOG_FAILED)
        self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
        self.assertEqual(summary["failed_toc_entries"], 1)
        self.assertEqual(summary["by_class"], {"auth_function_missing": 1})

    def test_exit_0_without_failures(self):
        res, summary = self.run_log(self.LOG_CLEAN)
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
        self.assertEqual(summary["failed_toc_entries"], 0)


def gm_row(kind, schema, name, role, privs, ext=None, column_privs=None):
    return (kind, schema, name, role), {"kind": kind, "schema": schema, "name": name, "role": role, "ext": ext,
                                        "privs": privs, "column_privs": column_privs}


def gm(*rows):
    return dict(rows)


class GrantDiffTest(unittest.TestCase):
    """test_parity.classify_grant_diff: a difference is justified only for the listed platform-only reasons, and a
    schema of an extension Aurora lacks may only LOSE privileges (re-review N4)."""

    def classify(self, t1, sim):
        diff = test_parity.classify_grant_diff(t1, sim)
        return ([d for part in diff.values() for d in part if d["justified"]],
                [d for part in diff.values() for d in part if not d["justified"]])

    def test_identical_matrices_have_no_differences(self):
        rows = gm(gm_row("schema", "graphql", "graphql", "anon", ["USAGE"]),
                  gm_row("table", "public", "workspaces", "authenticated", ["SELECT"]))
        self.assertEqual(self.classify(rows, dict(rows)), ([], []))

    def test_extension_schema_losing_privileges_is_justified(self):
        justified, unexplained = self.classify(gm(gm_row("schema", "graphql", "graphql", "anon", ["CREATE", "USAGE"])),
                                               gm(gm_row("schema", "graphql", "graphql", "anon", None)))
        self.assertEqual((len(justified), unexplained), (1, []))

    def test_extension_schema_gaining_a_privilege_is_unexplained(self):
        for sim_privs in (["CREATE", "USAGE"], ["CREATE"]):
            justified, unexplained = self.classify(gm(gm_row("schema", "graphql", "graphql", "anon", ["USAGE"])),
                                                   gm(gm_row("schema", "graphql", "graphql", "anon", sim_privs)))
            self.assertEqual((justified, len(unexplained)), ([], 1), sim_privs)
        justified, unexplained = self.classify(gm(gm_row("schema", "vault", "vault", "authenticated", None)),
                                               gm(gm_row("schema", "vault", "vault", "authenticated", ["USAGE"])))
        self.assertEqual((justified, len(unexplained)), ([], 1))

    def test_other_schemas_may_not_shrink_either(self):
        justified, unexplained = self.classify(gm(gm_row("schema", "storage", "storage", "anon", ["USAGE"])),
                                               gm(gm_row("schema", "storage", "storage", "anon", None)))
        self.assertEqual((justified, len(unexplained)), ([], 1))

    def test_simulator_only_rows_are_unexplained(self):
        for row in (gm_row("table", "public", "sb12_test_x", "anon", ["SELECT"]),
                    gm_row("schema", "graphql", "graphql", "authenticator", ["USAGE"]),
                    gm_row("function", "vault", "vault.f()", "anon", ["EXECUTE"], ext="supabase_vault")):
            self.assertEqual(self.classify({}, gm(row))[0], [], row[0])
            self.assertEqual(len(self.classify({}, gm(row))[1]), 1, row[0])

    def test_t1_only_rows_justified_only_for_platform_reasons(self):
        for row, ok in ((gm_row("function", "extensions", "extensions.f()", "anon", ["EXECUTE"], ext="pg_graphql"), True),
                        (gm_row("table", "vault", "secrets", "service_role", ["SELECT"]), True),
                        (gm_row("function", "public", "sb12_test_whoami()", "anon", ["EXECUTE"]), True),
                        (gm_row("table", "public", "workspaces", "anon", []), False),
                        (gm_row("function", "public", "f()", "authenticator", ["EXECUTE"], ext="pgcrypto"), False)):
            justified, unexplained = self.classify(gm(row), {})
            self.assertEqual((len(justified), len(unexplained)), (1, 0) if ok else (0, 1), row[0])

    def test_changed_grants_outside_extension_schemas_are_unexplained(self):
        for t1_row, sim_row in (
                (gm_row("table", "public", "workspaces", "authenticator", []),
                 gm_row("table", "public", "workspaces", "authenticator", ["SELECT"])),
                (gm_row("table", "public", "outbox_jobs", "anon", []), gm_row("table", "public", "outbox_jobs", "anon", ["SELECT"])),
                (gm_row("table", "public", "contacts", "anon", [], column_privs=[]),
                 gm_row("table", "public", "contacts", "anon", [], column_privs=["SELECT(name)"])),
                (gm_row("default_acl", "public", "r", "anon", ["SELECT"]), gm_row("default_acl", "public", "r", "anon", None))):
            justified, unexplained = self.classify(gm(t1_row), gm(sim_row))
            self.assertEqual((justified, len(unexplained)), ([], 1), t1_row[0])


class GrantMatrixRolesTest(unittest.TestCase):
    """grant_matrix.sql covers authenticator (re-review N5): its direct grants reach a role=authenticator token."""

    def test_sql_roles_match_the_harness(self):
        with open(os.path.join(HERE, "grant_matrix.sql"), encoding="utf-8") as fh:
            sql = fh.read()
        m = re.search(r"^roles\(r\) AS \(VALUES (.*)\),$", sql, re.M)
        if m is None:
            self.fail("roles(r) AS (VALUES ...) not found in grant_matrix.sql")
        roles = re.findall(r"\('([a-z_]+)'\)", m.group(1))
        self.assertIn("authenticator", roles)
        self.assertEqual(sorted(roles), sorted(test_parity.GRANT_MATRIX_ROLES))


class WorkflowPinTest(unittest.TestCase):
    """aurora-compat.yml pins postgres:17 by digest and keys the image cache on it (re-review N12)."""

    def test_postgres_image_pinned_by_digest_and_in_both_cache_keys(self):
        with open(WORKFLOW, encoding="utf-8") as fh:
            text = fh.read()
        pins = re.findall(r"^\s+AURORA_COMPAT_PG_IMAGE:\s*(\S+)\s*$", text, re.M)
        self.assertEqual(len(pins), 1, pins)
        self.assertRegex(pins[0], r"^postgres:17@sha256:[0-9a-f]{64}$")
        keys = re.findall(r"^\s+key:\s*(.+?)\s*$", text, re.M)
        self.assertEqual(len(keys), 2, keys)
        for key in keys:
            self.assertIn("${{ env.AURORA_COMPAT_PG_IMAGE }}", key)
        self.assertEqual(keys[0], keys[1])
        # A digest reference is not a tag: the cache saves the image by ID, and the load step re-pulls by digest.
        self.assertIn("docker image inspect -f '{{.Id}}' \"$AURORA_COMPAT_PG_IMAGE\"", text)
        self.assertIn('docker image inspect "$image" >/dev/null 2>&1 || docker pull -q "$image"', text)


class PasswordScriptTest(unittest.TestCase):
    def test_refuses_non_local_without_tls_and_stdin_secret_remotely(self):
        script = os.path.join(AURORA, "set-authenticator-password.sh")
        env = dict(os.environ, PGHOST="db.example.invalid", PGSSLMODE="require")
        env.pop("PGPASSWORD", None)
        r = subprocess.run(["bash", script], env=env, capture_output=True, text=True, input="", check=False)
        self.assertEqual(r.returncode, 2)
        self.assertIn("verify-full", r.stderr)
        env["PGSSLMODE"] = "verify-full"
        r = subprocess.run(["bash", script, "--secret-stdin"], env=env, capture_output=True, text=True, input="x" * 20, check=False)
        self.assertEqual(r.returncode, 2)
        self.assertIn("only allowed against a local host", r.stderr)
        env.update(PGHOST="127.0.0.1", PGPASSWORD="x")
        r = subprocess.run(["bash", script, "--secret-stdin"], env=env, capture_output=True, text=True, input="x" * 20, check=False)
        self.assertEqual(r.returncode, 2)
        self.assertIn("PGPASSFILE", r.stderr)


if __name__ == "__main__":
    unittest.main()
