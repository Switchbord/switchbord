#!/usr/bin/env python3
"""BORD-1107 (A2): PostgREST parity between the T1 Supabase replay and the Aurora simulator. LOCAL ONLY.

Called by test/run.sh after both PostgRESTs are up. Python 3 stdlib only. Checks:
  1. request matrix (service_role reads/writes, authenticated member vs non-member through auth.uid(),
     RPCs that use auth.uid(), JWT and role-escalation negatives): status, body and Content-Range must be
     identical on both sides, except the listed, justified platform-only differences;
  2. grant matrix of anon/authenticated/service_role and authenticator (tables, sequences, functions, schemas,
     RLS flags, policies, default ACLs of postgres): 0 unexplained differences;
  3. per-role timeouts through PostgREST (anon 3 s and authenticated 8 s -> SQLSTATE 57014; service_role
     60 s checked by value);
  4. PostgREST DDL watch on the simulator (RED: triggers disabled -> new table invisible; GREEN: visible
     without a restart; drop -> gone);
  5. 03-service-role-policies.sql fallback (RED: service_role NOBYPASSRLS differs; GREEN: with 03 the
     service_role matrix is identical; verify.sql passes in both modes).
"""
import argparse
import base64
import concurrent.futures
import hashlib
import hmac
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

WS_A = "0b5e1107-0000-4000-8000-00000000000a"
WS_B = "0b5e1107-0000-4000-8000-00000000000b"
MEMBER = "0b5e1107-0000-4000-8000-0000000000a1"
OUTSIDER = "0b5e1107-0000-4000-8000-0000000000b1"
C5 = "0b5e1107-0000-4000-8000-0000000000c5"
C6 = "0b5e1107-0000-4000-8000-0000000000c6"
C7 = "0b5e1107-0000-4000-8000-0000000000c7"
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
# Extensions the restore leaves out on purpose (not available on Aurora): their member objects exist only on T1.
EXCLUDED_EXTENSIONS = {"pg_graphql", "supabase_vault"}
EXTENSION_SCHEMAS = {"graphql", "vault"}  # created by those extensions; empty on Aurora
# The roles of grant_matrix.sql (test_offline.py checks the SQL's list against this one).
GRANT_MATRIX_ROLES = ("anon", "authenticated", "service_role", "authenticator")

RESULTS = {"cases": [], "justified": [], "unexplained": [], "failed_assertions": [], "grant_diff": {}, "sections": {}}


def classify_grant_diff(t1, sim):
    """Diff two grant matrices ({(kind, schema, name, role): row} from grant_matrix.sql). Pure, so test_offline.py
    unit-tests it. Returns {"only_t1", "only_sim", "changed"}: lists of differences, each with a "justified" reason
    or None (unexplained)."""
    diff = {"only_t1": [], "only_sim": [], "changed": []}
    for key in sorted(set(t1) | set(sim)):
        a, b = t1.get(key), sim.get(key)
        if a and b and (a["privs"] or []) == (b["privs"] or []) and (a.get("column_privs") or []) == (b.get("column_privs") or []):
            continue
        kind, schema, name, role = key
        if a and not b:
            if a.get("ext") in EXCLUDED_EXTENSIONS:
                why = f"member of extension {a['ext']} (not available on Aurora)"
            elif schema in EXTENSION_SCHEMAS:
                why = f"object in schema {schema} of an extension Aurora lacks"
            elif kind in ("table", "function", "sequence", "rls", "policy") and name.startswith("sb12_test_"):
                why = "test-only object"
            else:
                why = None
            diff["only_t1"].append({"key": key, "justified": why})
        elif b and not a:
            diff["only_sim"].append({"key": key, "justified": None})
        else:
            assert a and b
            why = None
            # A schema of an extension Aurora lacks may only lose privileges (pg_dump writes no ACL that equals
            # pg_init_privs); any privilege the simulator has and T1 has not is unexplained.
            if (kind == "schema" and name in EXTENSION_SCHEMAS and set(b["privs"] or []) <= set(a["privs"] or [])
                    and (b.get("column_privs") or []) == (a.get("column_privs") or [])):
                why = f"schema {name} of an extension Aurora lacks is empty there; no grants needed"
            diff["changed"].append({"key": key, "t1": a["privs"], "sim": b["privs"], "justified": why})
    return diff


def die(msg):
    print(f"FAIL {msg}")
    sys.exit(1)


def require_local(url):
    host = urllib.parse.urlparse(url).hostname
    if host not in LOCAL_HOSTS:
        die(f"refusing non-local URL {url}")
    return url.rstrip("/")


def b64url(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


class Tokens:
    def __init__(self, secret):
        self.secret = secret.encode("utf-8")
        self.now = int(time.time())

    def sign(self, claims, secret=None):
        header = b64url(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
        payload = b64url(json.dumps(claims, separators=(",", ":"), sort_keys=True).encode())
        sig = hmac.new(secret or self.secret, f"{header}.{payload}".encode(), hashlib.sha256).digest()
        return f"{header}.{payload}.{b64url(sig)}"

    def claims(self, role, sub=None, email=None, aud="sb12-bridge", ttl=300):
        c = {"iss": "sb12-app", "aud": aud, "iat": self.now, "exp": self.now + ttl}
        if role is not None:
            c["role"] = role
        if sub:
            c["sub"] = sub
        if email:
            c["email"] = email
        return c

    def token(self, role, **kw):
        return self.sign(self.claims(role, **kw))


def call(base, method, path, token=None, body=None, headers=None, timeout=40):
    h = {"Accept": "application/json"}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    if token:
        h["Authorization"] = f"Bearer {token}"
    h.update(headers or {})
    req = urllib.request.Request(base + path, data=data, method=method, headers=h)
    t0 = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status, hdrs, raw = resp.status, resp.headers, resp.read()
    except urllib.error.HTTPError as err:
        status, hdrs, raw = err.code, err.headers, err.read()
    elapsed = round(time.monotonic() - t0, 2)
    try:
        parsed = json.loads(raw) if raw else None
    except ValueError:
        parsed = raw.decode("utf-8", "replace")
    return {"status": status, "content_range": hdrs.get("Content-Range"), "body": parsed, "elapsed": elapsed}


def psql(container, user, db, sql, extra=()):
    cmd = ["docker", "exec", "-i", container, "psql", "-X", "-q", "-At", "-h", "127.0.0.1", "-U", user, "-d", db,
           "-v", "ON_ERROR_STOP=1", *extra, "-f", "-"]
    return subprocess.run(cmd, input=sql, capture_output=True, text=True, check=False)


def psql_ok(container, user, db, sql, extra=()):
    res = psql(container, user, db, sql, extra)
    if res.returncode != 0:
        die(f"psql on {container} as {user} failed: {res.stderr.strip()[:500]}")
    return res.stdout


def sqlstate(result):
    body = result["body"]
    return body.get("code") if isinstance(body, dict) else None


class Harness:
    def __init__(self, args):
        self.t1 = require_local(args.t1_url)
        self.sim = require_local(args.sim_url)
        with open(args.jwt_secret_file, encoding="utf-8") as fh:
            self.tok = Tokens(fh.read().strip())
        self.t1c, self.simc = args.t1_container, args.sim_container
        self.aurora = args.aurora_dir
        self.expected_policies = args.expected_policies
        self.pool = concurrent.futures.ThreadPoolExecutor(max_workers=2)

    def both(self, method, path, token=None, body=None, headers=None):
        f1 = self.pool.submit(call, self.t1, method, path, token, body, headers)
        f2 = self.pool.submit(call, self.sim, method, path, token, body, headers)
        return f1.result(), f2.result()

    def case(self, section, name, method, path, token=None, body=None, headers=None, expect=None, justify=None):
        name = f"{section}:{name}"
        a, b = self.both(method, path, token, body, headers)
        same = (a["status"], a["content_range"], a["body"]) == (b["status"], b["content_range"], b["body"])
        row = {"section": section, "name": name, "method": method, "path": path, "same": same,
               "t1": a, "sim": b}
        RESULTS["cases"].append(row)
        if not same:
            reason = justify(a, b) if justify else None
            if reason:
                RESULTS["justified"].append({"name": name, "reason": reason, "t1": a["status"], "sim": b["status"]})
            else:
                RESULTS["unexplained"].append({"name": name, "t1": a, "sim": b})
        if expect:
            problem = expect(b)
            if problem:
                RESULTS["failed_assertions"].append({"name": name, "problem": problem, "sim": b})
        return a, b

    # ------------------------------------------------------------------------------------- 1. matrix
    def wait_ready(self):
        token = self.tok.token("service_role")
        deadline = time.monotonic() + 60
        while True:
            try:
                a, b = self.both("GET", "/workspaces?select=id&limit=1", token)
                if a["status"] == 200 and b["status"] == 200:
                    return
            except (urllib.error.URLError, ConnectionError, TimeoutError):
                pass
            if time.monotonic() > deadline:
                die("PostgREST did not become ready on both sides within 60 s")
            time.sleep(1)

    def service_role_cases(self, section):
        t = self.tok.token("service_role")
        contacts_a = f"/contacts?workspace_id=eq.{WS_A}&select=id,phone_e164,name&order=phone_e164"
        self.case(section, "sr_read_workspaces", "GET", f"/workspaces?id=in.({WS_A},{WS_B})&select=id,slug,name&order=slug", t,
                  expect=lambda r: None if r["status"] == 200 and len(r["body"]) == 2 else "service_role must see both workspaces")
        self.case(section, "sr_read_contacts_count_range", "GET", contacts_a, t, headers={"Prefer": "count=exact", "Range": "0-1"},
                  expect=lambda r: None if r["content_range"] == "0-1/3" else "expected Content-Range 0-1/3")
        self.case(section, "sr_head_count", "HEAD", f"/contacts?workspace_id=eq.{WS_A}", t, headers={"Prefer": "count=exact"})
        self.case(section, "sr_read_other_workspace", "GET", f"/contacts?workspace_id=eq.{WS_B}&select=id,phone_e164", t,
                  expect=lambda r: None if r["status"] == 200 and len(r["body"]) == 1 else "service_role must see workspace B")
        self.case(section, "sr_insert", "POST", "/contacts?select=id,phone_e164,name", t,
                  body={"id": C5, "workspace_id": WS_A, "phone_e164": "+15550104", "name": "Fixture Five"},
                  headers={"Prefer": "return=representation"},
                  expect=lambda r: None if r["status"] == 201 else "insert must return 201")
        self.case(section, "sr_update", "PATCH", f"/contacts?id=eq.{C5}&select=id,name", t, body={"name": "Fixture Five B"},
                  headers={"Prefer": "return=representation"})
        self.case(section, "sr_upsert", "POST", "/contacts?on_conflict=id&select=id,name", t,
                  body=[{"id": C5, "workspace_id": WS_A, "phone_e164": "+15550104", "name": "Fixture Five C"}],
                  headers={"Prefer": "resolution=merge-duplicates,return=representation"})
        self.case(section, "sr_delete", "DELETE", f"/contacts?id=eq.{C5}&select=id", t, headers={"Prefer": "return=representation"},
                  expect=lambda r: None if r["status"] == 200 and r["body"] == [{"id": C5}] else "delete must return the row")
        self.case(section, "sr_single_object", "GET", f"/workspaces?id=eq.{WS_A}&select=id,slug", t,
                  headers={"Accept": "application/vnd.pgrst.object+json"})
        self.case(section, "sr_single_object_406", "GET", f"/workspaces?id=in.({WS_A},{WS_B})&select=id", t,
                  headers={"Accept": "application/vnd.pgrst.object+json"},
                  expect=lambda r: None if r["status"] == 406 else "expected 406 PGRST116")
        self.case(section, "sr_unknown_table", "GET", "/sb12_no_such_table", t,
                  expect=lambda r: None if r["status"] == 404 else "expected 404")
        self.case(section, "sr_bad_filter", "GET", "/contacts?workspace_id=eq.not-a-uuid", t,
                  expect=lambda r: None if r["status"] == 400 else "expected 400")
        self.case(section, "sr_embed", "GET", f"/workspace_members?workspace_id=eq.{WS_A}&select=user_id,role,workspaces(slug)", t)
        self.case(section, "sr_rpc_whoami", "POST", "/rpc/sb12_test_whoami", t, body={},
                  expect=lambda r: None if r["status"] == 200 and r["body"]["role"] == "service_role" and r["body"]["uid"] is None
                  else "whoami as service_role")

    def matrix(self):
        tk = self.tok
        member = tk.token("authenticated", sub=MEMBER, email="member@example.invalid")
        outsider = tk.token("authenticated", sub=OUTSIDER, email="outsider@example.invalid")
        nosub = tk.token("authenticated")
        anon = tk.token("anon")
        self.service_role_cases("service_role")
        s = "authenticated"
        self.case(s, "member_workspaces", "GET", "/workspaces?select=id,slug&order=slug", member,
                  expect=lambda r: None if r["body"] == [{"id": WS_A, "slug": "sb12-parity-a"}] else "member must see exactly workspace A")
        self.case(s, "member_contacts", "GET", "/contacts?select=id,phone_e164&order=phone_e164", member,
                  headers={"Prefer": "count=exact"},
                  expect=lambda r: None if r["content_range"] == "0-2/3" else "member must see the 3 contacts of A")
        self.case(s, "member_contacts_other_ws", "GET", f"/contacts?workspace_id=eq.{WS_B}&select=id", member,
                  expect=lambda r: None if r["body"] == [] else "member must not see workspace B")
        self.case(s, "member_insert_own_ws", "POST", "/contacts?select=id,phone_e164", member,
                  body={"id": C6, "workspace_id": WS_A, "phone_e164": "+15550105", "name": "Fixture Six"},
                  headers={"Prefer": "return=representation"})
        self.case(s, "member_insert_other_ws", "POST", "/contacts?select=id", member,
                  body={"id": C7, "workspace_id": WS_B, "phone_e164": "+15550106", "name": "Fixture Seven"},
                  headers={"Prefer": "return=representation"},
                  expect=lambda r: None if r["status"] in (401, 403) else "insert into a foreign workspace must be denied")
        self.case(s, "member_rpc_whoami", "POST", "/rpc/sb12_test_whoami", member, body={},
                  expect=lambda r: None if r["body"].get("uid") == MEMBER and r["body"].get("role") == "authenticated"
                  and r["body"].get("email") == "member@example.invalid" else "auth.uid()/role()/email() through PostgREST")
        self.case(s, "member_rpc_has_access_a", "POST", "/rpc/sb12_test_has_access", member, body={"ws": WS_A},
                  expect=lambda r: None if r["body"] is True else "member has access to A")
        self.case(s, "member_rpc_has_access_b", "POST", "/rpc/sb12_test_has_access", member, body={"ws": WS_B},
                  expect=lambda r: None if r["body"] is False else "member has no access to B")
        self.case(s, "outsider_workspaces", "GET", "/workspaces?select=id", outsider,
                  expect=lambda r: None if r["body"] == [] else "non-member sees no workspace")
        self.case(s, "outsider_contacts", "GET", "/contacts?select=id", outsider,
                  expect=lambda r: None if r["body"] == [] else "non-member sees no contact")
        self.case(s, "outsider_rpc_has_access_a", "POST", "/rpc/sb12_test_has_access", outsider, body={"ws": WS_A},
                  expect=lambda r: None if r["body"] is False else "non-member has no access")
        self.case(s, "outsider_rpc_whoami", "POST", "/rpc/sb12_test_whoami", outsider, body={},
                  expect=lambda r: None if r["body"].get("uid") == OUTSIDER else "uid of the non-member")
        self.case(s, "nosub_contacts", "GET", "/contacts?select=id", nosub,
                  expect=lambda r: None if r["body"] == [] else "no sub -> auth.uid() null -> no rows")
        self.case("anon", "anon_contacts", "GET", "/contacts?select=id", anon)
        self.case("anon", "anon_rpc_whoami", "POST", "/rpc/sb12_test_whoami", anon, body={})
        # cleanup of the member insert (service_role), compared as well
        self.case(s, "cleanup_member_insert", "DELETE", f"/contacts?id=in.({C6},{C7})", tk.token("service_role"))

        s = "escalation"
        for role in ("postgres", "rds_superuser", "authenticator", "pg_read_all_data", "supabase_admin", ""):
            def justify(a, b, role=role):
                if role == "rds_superuser" and a["status"] >= 400 and b["status"] >= 400:
                    return "rds_superuser exists only on Aurora: T1 says the role does not exist, Aurora denies SET ROLE; both reject"
                return None
            self.case(s, f"role_{role or 'empty'}_table", "GET", "/workspaces?select=id", tk.token(role), justify=justify,
                      expect=lambda r: None if r["status"] >= 400 else "escalation role must be rejected")
        # SET ROLE to the session user itself always succeeds in Postgres, as on Supabase: authenticator then has
        # no table grants of its own (NOINHERIT), only PUBLIC function EXECUTE.
        self.case(s, "role_authenticator_rpc", "POST", "/rpc/sb12_test_whoami", tk.token("authenticator"), body={})
        self.case(s, "no_token", "GET", "/workspaces?select=id", None,
                  expect=lambda r: None if r["status"] == 401 else "anonymous access must be disabled")
        self.case(s, "no_role_claim", "GET", "/workspaces?select=id", tk.token(None, sub=MEMBER),
                  expect=lambda r: None if r["status"] == 401 else "a token without role must be rejected")
        self.case(s, "wrong_audience", "GET", "/workspaces?select=id", tk.token("service_role", aud="someone-else"),
                  expect=lambda r: None if r["status"] == 401 else "wrong aud must be rejected")
        self.case(s, "wrong_secret", "GET", "/workspaces?select=id", tk.sign(tk.claims("service_role"), secret=os.urandom(32)),
                  expect=lambda r: None if r["status"] == 401 else "wrong signature must be rejected")
        self.case(s, "expired", "GET", "/workspaces?select=id", tk.sign(dict(tk.claims("service_role"), exp=tk.now - 3600)),
                  expect=lambda r: None if r["status"] == 401 else "expired token must be rejected")

        s = "platform"

        def safeupdate(a, b):
            if a["status"] == 400 and sqlstate(a) == "21000" and b["status"] in (200, 204):
                return "safeupdate is not available on Aurora: the bridge proxy rejects unfiltered DELETE/PATCH (BORD-1108)"
            return None
        self.case(s, "unfiltered_delete_safeupdate", "DELETE", "/sb12_test_safeupdate", tk.token("service_role"), justify=safeupdate)
        psql_ok(self.simc, "postgres", "switchbord", "insert into public.sb12_test_safeupdate values (1, 'one'), (2, 'two') on conflict do nothing;")

    # ------------------------------------------------------------------------------------ 2. grants
    def grant_matrix(self):
        sql = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "grant_matrix.sql"), encoding="utf-8").read()

        def load(container, db):
            out = psql_ok(container, "postgres", db, sql)
            rows = {}
            for line in out.splitlines():
                if line.startswith("{"):
                    d = json.loads(line)
                    rows[(d["kind"], d["schema"], d["name"], d["role"])] = d
            return rows
        t1, sim = load(self.t1c, "postgres"), load(self.simc, "switchbord")
        # Every role of the matrix must have rows on both sides (authenticator included: a role=authenticator token
        # gets its direct grants, so a grant_matrix.sql without it would hide them).
        for side, rows in (("t1", t1), ("simulator", sim)):
            missing = sorted(set(GRANT_MATRIX_ROLES) - {k[3] for k in rows})
            if missing:
                RESULTS["failed_assertions"].append({"name": f"grant_matrix_roles_{side}", "problem": f"no rows for {missing}"})
        diff = classify_grant_diff(t1, sim)
        unexplained = [d for part in diff.values() for d in part if not d["justified"]]
        justified = [d for part in diff.values() for d in part if d["justified"]]
        RESULTS["grant_diff"] = {"t1_rows": len(t1), "sim_rows": len(sim), "only_t1": len(diff["only_t1"]),
                                 "only_sim": len(diff["only_sim"]), "changed": len(diff["changed"]),
                                 "justified": justified, "unexplained": unexplained}
        reasons = {}
        for d in justified:
            reasons[d["justified"]] = reasons.get(d["justified"], 0) + 1
        print(f"SUMMARY grant matrix: T1 {len(t1)} rows, simulator {len(sim)} rows; differences: "
              f"{len(justified)} justified ({reasons}), {len(unexplained)} unexplained")
        for d in unexplained[:40]:
            print(f"  UNEXPLAINED grant diff {d}")

    # ---------------------------------------------------------------------------------- 3. timeouts
    def timeouts(self):
        tk = self.tok
        s = "timeouts"
        anon, authd = tk.token("anon"), tk.token("authenticated", sub=MEMBER)
        sr = tk.token("service_role")
        a, b = self.case(s, "anon_sleep_1s_ok", "POST", "/rpc/sb12_test_sleep", anon, body={"seconds": 1},
                         expect=lambda r: None if r["status"] in (200, 204) else "1 s sleep within anon's 3 s")
        a, b = self.case(s, "anon_sleep_4s_57014", "POST", "/rpc/sb12_test_sleep", anon, body={"seconds": 4},
                         expect=lambda r: None if sqlstate(r) == "57014" and 2.5 <= r["elapsed"] <= 3.9
                         else f"anon must hit statement_timeout 3s (57014), got {sqlstate(r)} after {r['elapsed']} s")
        anon_elapsed = (a["elapsed"], b["elapsed"])
        a, b = self.case(s, "authenticated_sleep_9s_57014", "POST", "/rpc/sb12_test_sleep", authd, body={"seconds": 9},
                         expect=lambda r: None if sqlstate(r) == "57014" and 7.5 <= r["elapsed"] <= 8.9
                         else f"authenticated must hit statement_timeout 8s (57014), got {sqlstate(r)} after {r['elapsed']} s")
        auth_elapsed = (a["elapsed"], b["elapsed"])
        want = {
            "anon": {"statement_timeout": "3s", "idle_in_transaction_session_timeout": "8s"},
            "authenticated": {"statement_timeout": "8s", "idle_in_transaction_session_timeout": "15s"},
            "service_role": {"statement_timeout": "1min", "idle_in_transaction_session_timeout": "30s", "lock_timeout": "15s"},
        }
        for role, token in (("anon", anon), ("authenticated", authd), ("service_role", sr)):
            exp = want[role]
            self.case(s, f"{role}_settings_by_value", "POST", "/rpc/sb12_test_whoami", token, body={},
                      expect=lambda r, exp=exp: None if all(r["body"].get(k) == v for k, v in exp.items())
                      else f"role settings {exp} not applied: {r['body']}")
        RESULTS["sections"]["timeouts"] = {"anon_4s_elapsed_t1_sim": anon_elapsed, "authenticated_9s_elapsed_t1_sim": auth_elapsed}
        print(f"SUMMARY timeouts: anon 4 s sleep -> 57014 after {anon_elapsed[1]} s (T1 {anon_elapsed[0]} s); "
              f"authenticated 9 s sleep -> 57014 after {auth_elapsed[1]} s (T1 {auth_elapsed[0]} s); "
              f"service_role statement_timeout=1min idle=30s lock=15s by value")

    # --------------------------------------------------------------------------------- 4. DDL watch
    def ddl_watch(self):
        t = self.tok.token("service_role")

        def status(path):
            return call(self.sim, "GET", path, t)["status"]

        def wait_for(path, want, seconds):
            t0 = time.monotonic()
            while time.monotonic() - t0 < seconds:
                if status(path) == want:
                    return round(time.monotonic() - t0, 2)
                time.sleep(0.25)
            return None
        res = {}
        psql_ok(self.simc, "rdsadmin", "switchbord", "alter event trigger pgrst_ddl_watch disable;")
        psql_ok(self.simc, "postgres", "switchbord", "create table public.sb12_test_ddl_watch_off (id int primary key);")
        time.sleep(4)
        res["red_trigger_disabled_status_after_4s"] = status("/sb12_test_ddl_watch_off?select=id")
        psql_ok(self.simc, "rdsadmin", "switchbord", "alter event trigger pgrst_ddl_watch enable;")
        psql_ok(self.simc, "postgres", "switchbord", "create table public.sb12_test_ddl_watch_on (id int primary key, note text);")
        res["green_visible_after_s"] = wait_for("/sb12_test_ddl_watch_on?select=id", 200, 15)
        psql_ok(self.simc, "postgres", "switchbord", "drop table public.sb12_test_ddl_watch_on, public.sb12_test_ddl_watch_off;")
        res["drop_gone_after_s"] = wait_for("/sb12_test_ddl_watch_on?select=id", 404, 15)
        RESULTS["sections"]["ddl_watch"] = res
        ok = res["red_trigger_disabled_status_after_4s"] == 404 and res["green_visible_after_s"] is not None \
            and res["drop_gone_after_s"] is not None
        if not ok:
            RESULTS["failed_assertions"].append({"name": "ddl_watch", "problem": res})
        print(f"SUMMARY ddl watch: RED (trigger disabled) new table -> HTTP {res['red_trigger_disabled_status_after_4s']} after 4 s; "
              f"GREEN visible after {res['green_visible_after_s']} s without restart (default privileges gave service_role access); "
              f"dropped table gone after {res['drop_gone_after_s']} s")

    # ---------------------------------------------------------------------------------- 5. fallback
    def verify(self, extra=()):
        sql = open(os.path.join(self.aurora, "verify.sql"), encoding="utf-8").read()
        res = psql(self.simc, "postgres", "switchbord", sql, ("-v", f"expected_public_policies={self.expected_policies}", *extra))
        summary = [ln for ln in res.stdout.splitlines() if ln.startswith("verify.sql summary")]
        return res.returncode, (summary[0] if summary else res.stderr.strip()[:300])

    def fallback(self):
        res = {}
        psql_ok(self.simc, "rdsadmin", "postgres", "alter role service_role nobypassrls;")
        before = len(RESULTS["unexplained"])
        n_cases = len(RESULTS["cases"])
        self.service_role_cases("fallback_red_nobypassrls")
        red = RESULTS["unexplained"][before:]
        res["red_diffs_without_bypassrls"] = len(red)
        del RESULTS["unexplained"][before:]  # expected differences: they prove the fallback is needed
        RESULTS["failed_assertions"] = [f for f in RESULTS["failed_assertions"] if not any(
            f["name"] == c["name"] for c in RESULTS["cases"][n_cases:])]
        # restore the fixture rows the RED pass could not delete (service_role saw nothing on the simulator)
        psql_ok(self.simc, "postgres", "switchbord", f"delete from public.contacts where id = '{C5}';")
        out = psql(self.simc, "postgres", "switchbord", open(os.path.join(self.aurora, "03-service-role-policies.sql")).read())
        if out.returncode != 0:
            die(f"03-service-role-policies.sql failed: {out.stderr[:300]}")
        res["fallback_notice"] = [ln for ln in out.stderr.splitlines() if "fallback policies" in ln]
        before = len(RESULTS["unexplained"])
        self.service_role_cases("fallback_green_policies")
        res["green_diffs_with_03"] = len(RESULTS["unexplained"]) - before
        res["verify_policies_mode"] = self.verify(("-v", "service_role_rls=policies"))
        res["verify_bypassrls_mode_while_fallback"] = self.verify()
        psql_ok(self.simc, "postgres", "switchbord", open(os.path.join(self.aurora, "03-service-role-policies-revert.sql")).read())
        psql_ok(self.simc, "rdsadmin", "postgres", "alter role service_role bypassrls;")
        res["verify_after_revert"] = self.verify()
        RESULTS["sections"]["fallback"] = res
        ok = (res["red_diffs_without_bypassrls"] > 0 and res["green_diffs_with_03"] == 0
              and res["verify_policies_mode"][0] == 0 and res["verify_bypassrls_mode_while_fallback"][0] != 0
              and res["verify_after_revert"][0] == 0)
        if not ok:
            RESULTS["failed_assertions"].append({"name": "fallback", "problem": res})
        print(f"SUMMARY fallback 03: RED service_role NOBYPASSRLS -> {res['red_diffs_without_bypassrls']} differing service_role cases; "
              f"GREEN with 03 -> {res['green_diffs_with_03']} differences; verify(policies) rc={res['verify_policies_mode'][0]} "
              f"({res['verify_policies_mode'][1]}); verify(bypassrls) while in fallback rc={res['verify_bypassrls_mode_while_fallback'][0]}; "
              f"after revert rc={res['verify_after_revert'][0]} ({res['verify_after_revert'][1]})")


def main():
    ap = argparse.ArgumentParser(description="BORD-1107 PostgREST parity (local only)")
    ap.add_argument("--t1-url", required=True)
    ap.add_argument("--sim-url", required=True)
    ap.add_argument("--jwt-secret-file", required=True)
    ap.add_argument("--t1-container", required=True)
    ap.add_argument("--sim-container", required=True)
    ap.add_argument("--aurora-dir", required=True)
    ap.add_argument("--expected-policies", required=True, type=int)
    ap.add_argument("--report", required=True)
    args = ap.parse_args()
    h = Harness(args)
    h.wait_ready()
    h.matrix()
    h.timeouts()
    h.grant_matrix()
    h.ddl_watch()
    h.fallback()
    cases = [c for c in RESULTS["cases"] if not c["section"].startswith("fallback_red")]
    red_cases = len(RESULTS["cases"]) - len(cases)
    same = sum(1 for c in cases if c["same"])
    whoami = next(c for c in RESULTS["cases"] if c["name"] == "authenticated:member_rpc_whoami")
    print("SUMMARY claims inside a request (member, simulator): uid=%s role=%s; legacy request.jwt.claim.sub=%s "
          "(PostgREST v14 sets only request.jwt.claims; T1 identical: %s)" % (
              whoami["sim"]["body"].get("uid"), whoami["sim"]["body"].get("role"),
              whoami["sim"]["body"].get("legacy_claim_sub"), whoami["same"]))
    with open(args.report, "w", encoding="utf-8") as fh:
        json.dump(RESULTS, fh, indent=2, default=str)
    print(f"SUMMARY request matrix: {len(cases)} requests per side, {same} identical, "
          f"{len(RESULTS['justified'])} justified differences, {len(RESULTS['unexplained'])} unexplained "
          f"(plus {red_cases} fallback RED requests, expected to differ)")
    for j in RESULTS["justified"]:
        print(f"  JUSTIFIED {j['name']}: T1 {j['t1']} vs simulator {j['sim']}: {j['reason']}")
    for u in RESULTS["unexplained"]:
        print(f"  UNEXPLAINED {u['name']}: T1 {json.dumps(u['t1'])[:300]} | simulator {json.dumps(u['sim'])[:300]}")
    for f in RESULTS["failed_assertions"]:
        print(f"  ASSERTION {f['name']}: {json.dumps(f['problem'], default=str)[:400]}")
    bad = len(RESULTS["unexplained"]) + len(RESULTS["failed_assertions"]) + len(RESULTS["grant_diff"].get("unexplained", []))
    print("RESULT parity: " + ("PASS" if bad == 0 else f"FAIL ({bad} problems)"))
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
