#!/usr/bin/env python3
"""PostgREST bridge parity and JWT tests (BORD-1108, ADR data section 7, P2). stdlib only.

LOCAL ONLY: every URL must point at 127.0.0.1 or localhost, and the only database it
touches is the T1 harness container (through `docker exec ... psql`). Started by
test/run.sh, which provides the environment below. Secrets are read from the environment
and never printed.

  BRIDGE_TEST_STOCK_URL     stock T1 PostgREST v14.4 (the Supabase reference; this client
                            strips /rest/v1 itself, as Supabase's gateway does)
  BRIDGE_TEST_BRIDGE_URL    the bridge proxy; requests go to <url>/rest/v1/...
  BRIDGE_TEST_RED_URL       plain prefix strip (RED control) in front of the same PostgREST
  PG_TEST_JWT_SECRET        harness JWT secret (stock PostgREST)
  BRIDGE_TEST_JWT_SECRET    bridge JWT secret (bridge PostgREST)
  BRIDGE_TEST_LOGIN_ROLE    the bridge's database login role (no safeupdate, as on Aurora)
  BRIDGE_TEST_DB_CONTAINER  harness database container (fixture resets)
  BRIDGE_TEST_PROXY_CONTAINER  bridge proxy container (access log, nginx -T, health check)
  BRIDGE_TEST_EVIDENCE      JSON evidence output path

Exit 0 only when: every parity case is identical (status, body, compared headers), the
safeupdate oracle shows no difference, every JWT negative gets 401 from the bridge (with
PostgREST's own body where PostgREST rejects too), the path rules hold, the access log has
no query string, and the RED control reproduces the defects the bridge rules prevent.
"""

from __future__ import annotations

import base64
import gzip
import hashlib
import hmac
import http.client as http_client
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field

HERE = os.path.dirname(os.path.abspath(__file__))
LOCAL_HOSTS = {"127.0.0.1", "localhost"}
USER_A = "00000000-0000-4000-8000-00000000000a"
USER_B = "00000000-0000-4000-8000-00000000000b"
# Filter value that must never reach the access log (fictional number pattern).
CANARY = "canary-15550100"
COMPARED_HEADERS = (
    "content-range",
    "preference-applied",
    "location",
    "content-type",
    "content-location",
    "proxy-status",
    "www-authenticate",
)


def env(name: str) -> str:
    value = os.environ.get(name, "")
    if not value:
        sys.exit(f"missing environment variable {name}")
    return value


def local_url(name: str) -> str:
    url = env(name).rstrip("/")
    host = urllib.parse.urlsplit(url).hostname
    if host not in LOCAL_HOSTS:
        sys.exit(f"refusing non-local URL in {name}")
    return url


STOCK = local_url("BRIDGE_TEST_STOCK_URL")
BRIDGE = local_url("BRIDGE_TEST_BRIDGE_URL")
RED = local_url("BRIDGE_TEST_RED_URL")
STOCK_SECRET = env("PG_TEST_JWT_SECRET")
BRIDGE_SECRET = env("BRIDGE_TEST_JWT_SECRET")
LOGIN_ROLE = env("BRIDGE_TEST_LOGIN_ROLE")
DB_CONTAINER = env("BRIDGE_TEST_DB_CONTAINER")
PROXY_CONTAINER = env("BRIDGE_TEST_PROXY_CONTAINER")
EVIDENCE = env("BRIDGE_TEST_EVIDENCE")


# ---------------------------------------------------------------- HTTP and tokens


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: D401 - urllib hook
        return None


OPENER = urllib.request.build_opener(NoRedirect)


@dataclass
class Resp:
    status: int
    headers: dict
    body: bytes

    def short(self) -> dict:
        text = self.body[:300].decode("utf-8", "replace")
        return {
            "status": self.status,
            "body": text,
            "headers": {k: v for k, v in self.headers.items() if k in COMPARED_HEADERS},
        }


def http(method: str, url: str, headers: dict | None = None, body: bytes | None = None) -> Resp:
    if urllib.parse.urlsplit(url).hostname not in LOCAL_HOSTS:
        raise SystemExit("refusing non-local URL")
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with OPENER.open(req, timeout=30) as r:
            return Resp(r.status, merge_headers(r.headers), r.read())
    except urllib.error.HTTPError as e:
        return Resp(e.code, merge_headers(e.headers), e.read())


def merge_headers(message) -> dict:
    out: dict = {}
    for key in message.keys():
        out[key.lower()] = ", ".join(message.get_all(key) or [])
    return out


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def jwt(claims: dict, secret: str, alg: str = "HS256", sign_with: str | None = None) -> str:
    header = {"alg": alg, "typ": "JWT"}
    signing_input = ".".join(
        b64url(json.dumps(part, separators=(",", ":")).encode()) for part in (header, claims)
    )
    if alg == "none":
        return signing_input + "."
    digest = {"HS256": hashlib.sha256, "HS384": hashlib.sha384, "HS512": hashlib.sha512}[sign_with or alg]
    signature = hmac.new(secret.encode(), signing_input.encode(), digest).digest()
    return signing_input + "." + b64url(signature)


def jwt_raw(header: str, payload: str, secret: str) -> str:
    """HS256 over header and payload JSON text as written, so a repeated member name survives."""
    signing_input = b64url(header.encode()) + "." + b64url(payload.encode())
    signature = hmac.new(secret.encode(), signing_input.encode(), hashlib.sha256).digest()
    return signing_input + "." + b64url(signature)


def stock_token(role: str, sub: str | None = None) -> str:
    now = int(time.time())
    claims = {"role": role, "iat": now, "exp": now + 300}
    if sub:
        claims["sub"] = sub
    return jwt(claims, STOCK_SECRET)


def bridge_claims(role: str = "service_role", sub: str | None = None) -> dict:
    now = int(time.time())
    claims = {"iss": "sb12-app", "aud": "sb12-bridge", "role": role, "iat": now, "exp": now + 300}
    if sub:
        claims["sub"] = sub
    return claims


def bridge_token(role: str = "service_role", sub: str | None = None) -> str:
    return jwt(bridge_claims(role, sub), BRIDGE_SECRET)


# ---------------------------------------------------------------- database helpers


def psql(sql: str) -> str:
    out = subprocess.run(
        ["docker", "exec", "-i", DB_CONTAINER, "psql", "-X", "-q", "-At", "-h", "127.0.0.1",
         "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
        input=sql, capture_output=True, text=True, check=False,
    )
    if out.returncode != 0:
        raise SystemExit(f"psql failed: {out.stderr.strip()[:400]}")
    return out.stdout.strip()


RESET_SQL = open(os.path.join(HERE, "reset.sql"), encoding="utf-8").read()


def reset() -> None:
    psql(RESET_SQL)


def state() -> str:
    return psql(
        "select (select count(*) || ':' || md5(coalesce(string_agg(row_to_json(t)::text, ',' order by id), ''))"
        " from public.bridge_parity_items t) || ' ' ||"
        " (select count(*) || ':' || md5(coalesce(string_agg(row_to_json(p)::text, ',' order by id), ''))"
        " from public.bridge_parity_people p);"
    )


# ---------------------------------------------------------------- targets


@dataclass
class Case:
    name: str
    method: str
    path: str  # PostgREST path, without /rest/v1
    headers: dict = field(default_factory=dict)
    body: object = None
    role: str = "service_role"
    sub: str | None = None
    write: bool = False


def send(target: str, case: Case) -> Resp:
    headers = dict(case.headers)
    data = None
    if case.body is not None:
        data = json.dumps(case.body, separators=(",", ":")).encode()
        headers.setdefault("Content-Type", "application/json")
    if target == "stock":
        headers["Authorization"] = "Bearer " + stock_token(case.role, case.sub)
        url = STOCK + case.path
    else:
        headers["Authorization"] = "Bearer " + bridge_token(case.role, case.sub)
        url = (BRIDGE if target == "bridge" else RED) + "/rest/v1" + case.path
    return http(case.method, url, headers, data)


def diff(a: Resp, b: Resp) -> list:
    out = []
    if a.status != b.status:
        out.append(f"status {a.status} != {b.status}")
    if a.body != b.body:
        out.append("body differs")
    for h in COMPARED_HEADERS:
        if a.headers.get(h) != b.headers.get(h):
            out.append(f"header {h}: {a.headers.get(h)!r} != {b.headers.get(h)!r}")
    return out


def run_pair(case: Case, other: str = "bridge") -> dict:
    if case.write:
        reset()
    ref = send("stock", case)
    ref_state = state() if case.write else ""
    if case.write:
        reset()
    got = send(other, case)
    got_state = state() if case.write else ""
    differences = diff(ref, got)
    if ref_state != got_state:
        differences.append(f"database state {ref_state} != {got_state}")
    out = {
        "case": case.name,
        "method": case.method,
        "path": case.path,
        "identical": not differences,
        "differences": differences,
        "stock": ref.short(),
        other: got.short(),
    }
    if case.write:
        out["state"] = {"stock": ref_state, other: got_state}
    return out


# ---------------------------------------------------------------- parity cases

PEOPLE_TEAM = "team:bridge_parity_teams!bridge_parity_people_team_id_fkey"
PARITY = [
    # embeds
    Case("embed_ambiguous_pgrst201", "GET", "/bridge_parity_people?select=id,bridge_parity_teams(name)"),
    Case("embed_hinted_fks", "GET",
         f"/bridge_parity_people?select=id,name,{PEOPLE_TEAM}(name),"
         "mentor:bridge_parity_teams!bridge_parity_people_mentor_team_id_fkey(name)&order=id"),
    Case("embed_one_to_many", "GET",
         "/bridge_parity_teams?select=id,name,members:bridge_parity_people!bridge_parity_people_team_id_fkey(id,name)"
         "&order=id&members.order=id"),
    Case("embed_inner_filter", "GET",
         f"/bridge_parity_people?select=id,{PEOPLE_TEAM}!inner(name)&team.name=eq.alpha&order=id"),
    # single() / maybeSingle()
    Case("single_zero_rows_pgrst116", "GET", "/bridge_parity_items?id=eq.999",
         {"Accept": "application/vnd.pgrst.object+json"}),
    Case("single_many_rows_pgrst116", "GET", "/bridge_parity_items?tag=eq.a",
         {"Accept": "application/vnd.pgrst.object+json"}),
    Case("single_one_row", "GET", "/bridge_parity_items?id=eq.1", {"Accept": "application/vnd.pgrst.object+json"}),
    # counts and ranges
    Case("count_exact_range", "GET", "/bridge_parity_bulk?select=id&order=id", {"Prefer": "count=exact", "Range": "0-9"}),
    Case("count_planned_range", "GET", "/bridge_parity_bulk?select=id&order=id",
         {"Prefer": "count=planned", "Range": "10-19"}),
    Case("count_estimated_range", "GET", "/bridge_parity_bulk?select=id&order=id",
         {"Prefer": "count=estimated", "Range": "0-4"}),
    Case("count_exact_limit_offset", "GET", "/bridge_parity_bulk?select=id&order=id&limit=5&offset=195",
         {"Prefer": "count=exact"}),
    Case("count_exact_head", "HEAD", "/bridge_parity_bulk?select=id", {"Prefer": "count=exact"}),
    Case("range_not_satisfiable", "GET", "/bridge_parity_bulk?select=id&order=id",
         {"Prefer": "count=exact", "Range": "500-510"}),
    Case("bulk_full", "GET", "/bridge_parity_bulk?select=*&order=id"),
    # upsert and insert
    Case("upsert_merge_duplicates", "POST", "/bridge_parity_items?on_conflict=sku",
         {"Prefer": "resolution=merge-duplicates,return=representation"},
         [{"id": 1, "sku": "sku-1", "qty": 11, "tag": "a"}, {"id": 9, "sku": "sku-9", "qty": 9, "tag": "c"}],
         write=True),
    Case("upsert_ignore_duplicates", "POST", "/bridge_parity_items?on_conflict=sku",
         {"Prefer": "resolution=ignore-duplicates,return=representation"},
         [{"id": 1, "sku": "sku-1", "qty": 99, "tag": "a"}, {"id": 10, "sku": "sku-10", "qty": 1, "tag": "c"}],
         write=True),
    Case("insert_headers_only_location", "POST", "/bridge_parity_items", {"Prefer": "return=headers-only"},
         {"id": 50, "sku": "sku-50", "qty": 5, "tag": "c"}, write=True),
    Case("insert_unique_violation_409", "POST", "/bridge_parity_items", {},
         {"id": 1, "sku": "sku-1", "qty": 1, "tag": "a"}, write=True),
    Case("insert_content_profile_public", "POST", "/bridge_parity_items",
         {"Content-Profile": "public", "Prefer": "return=representation"},
         {"id": 51, "sku": "sku-51", "qty": 1, "tag": "c"}, write=True),
    Case("select_accept_profile_public", "GET", "/bridge_parity_items?select=id&order=id", {"Accept-Profile": "public"}),
    # RPC
    Case("rpc_post_scalar", "POST", "/rpc/bridge_parity_sum", {}, {"a": 2, "b": 3}),
    Case("rpc_get_setof", "GET", "/rpc/bridge_parity_items_by_tag?p_tag=a&select=id,sku"),
    Case("rpc_get_count_range", "GET", "/rpc/bridge_parity_items_by_tag?p_tag=a",
         {"Prefer": "count=exact", "Range": "0-0"}),
    Case("rpc_delete_method", "DELETE", "/rpc/bridge_parity_sum"),
    Case("rpc_patch_method", "PATCH", "/rpc/bridge_parity_sum", {}, {"a": 1}),
    # filtered writes
    Case("patch_filtered_representation", "PATCH", "/bridge_parity_items?id=eq.2",
         {"Prefer": "return=representation"}, {"qty": 42}, write=True),
    Case("patch_filtered_or", "PATCH", "/bridge_parity_items?or=(id.eq.3,id.eq.4)&select=id,tag",
         {"Prefer": "return=representation"}, {"tag": "z"}, write=True),
    Case("patch_filtered_no_match", "PATCH", "/bridge_parity_items?id=eq.999", {}, {"qty": 1}, write=True),
    Case("delete_filtered_representation", "DELETE", "/bridge_parity_items?tag=eq.b&select=id",
         {"Prefer": "return=representation"}, write=True),
    Case("delete_filtered_minimal", "DELETE", "/bridge_parity_items?id=eq.6", write=True),
    Case("delete_filtered_in_empty", "DELETE", "/bridge_parity_items?id=in.()", write=True),
    # unfiltered writes: Supabase's safeupdate answer
    Case("delete_unfiltered_safeupdate", "DELETE", "/bridge_parity_items", write=True),
    Case("delete_unfiltered_representation", "DELETE", "/bridge_parity_items?select=id",
         {"Prefer": "return=representation"}, write=True),
    Case("patch_unfiltered_safeupdate", "PATCH", "/bridge_parity_items", {}, {"qty": 0}, write=True),
    # errors
    Case("filter_unknown_column", "GET", "/bridge_parity_items?nope=eq.1"),
    Case("filter_bad_operator_pgrst100", "GET", "/bridge_parity_items?id=zz.1"),
    Case("filter_canary_value", "GET", f"/bridge_parity_people?note=eq.{CANARY}&select=id"),
    # RLS through auth.uid() (request.jwt.claims)
    Case("rls_authenticated_select", "GET", "/bridge_parity_notes?select=id,body&order=id",
         role="authenticated", sub=USER_A),
    Case("rls_authenticated_insert_default_owner", "POST", "/bridge_parity_notes",
         {"Prefer": "return=representation"}, {"id": 10, "body": "note-a-3"}, role="authenticated", sub=USER_A,
         write=True),
    Case("rls_authenticated_insert_other_owner", "POST", "/bridge_parity_notes", {},
         {"id": 11, "owner": USER_B, "body": "note-x"}, role="authenticated", sub=USER_A, write=True),
    Case("rls_authenticated_update_other_owner", "PATCH", "/bridge_parity_notes?id=eq.2",
         {"Prefer": "return=representation"}, {"body": "changed"}, role="authenticated", sub=USER_A, write=True),
    Case("rls_service_role_bypass", "GET", "/bridge_parity_notes?select=id,owner&order=id"),
]


# Safeupdate oracle: the stock PostgREST connects as Supabase's authenticator, which preloads
# safeupdate, so its answer and the resulting rows are the Supabase reference for each query.
def oracle_cases() -> list:
    base = "/bridge_parity_items"
    out = []
    delete_queries = [
        "", "select=id", "order=id", "limit=1", "limit=1&order=id", "offset=1", "on_conflict=id",
        "columns=sku", "select=id&order=id&limit=2&offset=1", "id=eq.1", "id=in.()", "id=in.(1,2)",
        "or=(id.eq.1,id.eq.2)", "not.or=(id.eq.1,id.eq.2)", "and=(id.gte.5)", "not.and=(id.gte.2,id.lte.5)",
        "%69d=eq.3", "tag=is.null", "qty=gt.35&qty=lt.55", "id", "id=", "=eq.1", "&&", "Select=id",
        "tag=eq.a&select=id",
    ]
    for q in delete_queries:
        out.append(Case(f"delete?{q}", "DELETE", base + ("?" + q if q else ""), write=True))
    for q in ["", "select=id", "columns=tag", "order=id&limit=1", "id=eq.1", "or=(id.eq.1)", "%69d=eq.2", "id",
              "id="]:
        out.append(Case(f"patch?{q}", "PATCH", base + ("?" + q if q else ""), {}, {"tag": "z"}, write=True))
    people = "/bridge_parity_people"
    for q in [f"select=id,{PEOPLE_TEAM}(name)&team.name=eq.alpha",
              f"select=id,{PEOPLE_TEAM}!inner(name)&team.name=eq.alpha",
              "select=id,bridge_parity_teams!bridge_parity_people_team_id_fkey(name)"
              "&bridge_parity_teams.name=eq.alpha",
              f"select=id,{PEOPLE_TEAM}(name)&team.order=name",
              f"select=id,{PEOPLE_TEAM}(name)&team.or=(name.eq.alpha)",
              f"select=id,{PEOPLE_TEAM}(name)&team.not.or=(name.eq.alpha,name.eq.beta)",
              f"select=id,{PEOPLE_TEAM}(name)&team.and=(name.eq.alpha)",
              "team.or=(name.eq.alpha)",
              f"select=id,{PEOPLE_TEAM}(name)&team.or=(name.eq.nobody)&id=eq.1"]:
        out.append(Case(f"delete-people?{q}", "DELETE", people + "?" + q, write=True))
    out.append(Case("delete-people?id=eq.4", "DELETE", people + "?id=eq.4", write=True))
    out.append(Case("delete?prefer-representation", "DELETE", base, {"Prefer": "return=representation"}, write=True))
    # PostgREST separates parameters on ";" as well as "&" (http-types parseQuery): "a;select=id"
    # has no filter (Supabase refuses it), "select=id;id=eq.1" has one (Supabase runs it).
    for q in ["a;select=id", "select=id;id=eq.1", "x;y=eq.1"]:
        out.append(Case(f"delete?{q}", "DELETE", base + "?" + q, write=True))
    for q in ["a;select=id", "select=id;id=eq.1"]:
        out.append(Case(f"patch?{q}", "PATCH", base + "?" + q, {}, {"tag": "z"}, write=True))
    # Raw paths nginx normalizes before the filter and the proxy; PostgREST given them answers
    # 404 PGRST125 without running SQL.
    for raw in ["/" + base, "/." + base, "/rpc/.." + base, "/rpc/x/../.." + base]:
        out.append(Case(f"delete-path:{raw}", "DELETE", raw, write=True))
        out.append(Case(f"patch-path:{raw}", "PATCH", raw, {}, {"tag": "z"}, write=True))
    return out


# ---------------------------------------------------------------- JWT negatives

# Token problems PostgREST detects itself: the bridge must give PostgREST's exact answer.
# Not mirrored: claims PostgREST accepts (missing aud/exp, the login role), database-level role
# errors, and stock_secret_token, whose aud is checked before its (wrong) signature.
MIRRORED = {
    "alg_none", "alg_rs256_header_hmac_signature", "alg_hs512_signed_with_bridge_secret",
    "alg_hs384_signed_with_bridge_secret", "wrong_secret", "wrong_aud", "aud_array_without_bridge", "expired",
    "no_token", "empty_bearer", "not_a_jwt", "four_parts", "basic_scheme", "missing_role", "garbage_segments",
    "unsigned_hs256",
}
ESCALATION_ROLES = ["postgres", "rds_superuser", "authenticator", "pg_read_all_data", "supabase_admin", ""]


def negatives() -> list:
    now = int(time.time())
    ok = bridge_claims()
    no_aud = {k: v for k, v in ok.items() if k != "aud"}
    no_exp = {k: v for k, v in ok.items() if k != "exp"}
    no_role = {k: v for k, v in ok.items() if k != "role"}
    cases = [
        ("alg_none", "Bearer " + jwt(ok, "", alg="none")),
        ("alg_rs256_header_hmac_signature", "Bearer " + jwt(ok, BRIDGE_SECRET, alg="RS256", sign_with="HS256")),
        ("alg_hs512_signed_with_bridge_secret", "Bearer " + jwt(ok, BRIDGE_SECRET, alg="HS512")),
        ("alg_hs384_signed_with_bridge_secret", "Bearer " + jwt(ok, BRIDGE_SECRET, alg="HS384")),
        ("wrong_secret", "Bearer " + jwt(ok, "w" * 64)),
        ("stock_secret_token", "Bearer " + stock_token("service_role")),
        ("wrong_aud", "Bearer " + jwt({**ok, "aud": "authenticated"}, BRIDGE_SECRET)),
        ("aud_array_without_bridge", "Bearer " + jwt({**ok, "aud": ["authenticated", "sb12"]}, BRIDGE_SECRET)),
        ("missing_aud", "Bearer " + jwt(no_aud, BRIDGE_SECRET)),
        ("null_aud", "Bearer " + jwt({**ok, "aud": None}, BRIDGE_SECRET)),
        ("expired", "Bearer " + jwt({**ok, "iat": now - 600, "exp": now - 120}, BRIDGE_SECRET)),
        ("missing_exp", "Bearer " + jwt(no_exp, BRIDGE_SECRET)),
        ("no_token", None),
        ("empty_bearer", "Bearer "),
        ("not_a_jwt", "Bearer abc.def"),
        ("four_parts", "Bearer a.b.c.d"),
        ("garbage_segments", "Bearer a.b.c"),
        ("unsigned_hs256", "Bearer " + jwt(ok, BRIDGE_SECRET).rsplit(".", 1)[0] + "."),
        ("basic_scheme", "Basic dXNlcjpwYXNz"),
        ("missing_role", "Bearer " + jwt(no_role, BRIDGE_SECRET)),
    ]
    for role in ESCALATION_ROLES:
        cases.append((f"role_{role or 'empty'}", "Bearer " + jwt({**ok, "role": role}, BRIDGE_SECRET)))
    cases.append(("role_login_role_itself", "Bearer " + jwt({**ok, "role": LOGIN_ROLE}, BRIDGE_SECRET)))
    # Repeated member names: PostgREST keeps the first value, JSON.parse the last, so the
    # filter would check one claim and PostgREST run with the other. Any repeat is refused.
    head = '{"alg":"HS256","typ":"JWT"}'
    iat_exp = f'"iat":{now},"exp":{now + 300}'
    base = f'"iss":"sb12-app","aud":"sb12-bridge",{iat_exp}'
    duplicates = [
        ("dup_role_authenticated_then_service_role", head, f'{{{base},"role":"authenticated","role":"service_role"}}'),
        ("dup_role_service_role_then_authenticated", head, f'{{{base},"role":"service_role","role":"authenticated"}}'),
        ("dup_role_login_role_then_service_role", head, f'{{{base},"role":"{LOGIN_ROLE}","role":"service_role"}}'),
        ("dup_role_escaped_name", head, f'{{{base},"role":"authenticated","r\\u006fle":"service_role"}}'),
        ("dup_aud_null_then_bridge", head,
         f'{{"iss":"sb12-app","aud":null,"aud":"sb12-bridge",{iat_exp},"role":"service_role"}}'),
        ("dup_aud_bridge_then_other", head,
         f'{{"iss":"sb12-app","aud":"sb12-bridge","aud":"other",{iat_exp},"role":"service_role"}}'),
        ("dup_exp_null_then_valid", head,
         f'{{"iss":"sb12-app","aud":"sb12-bridge","iat":{now},"exp":null,"exp":{now + 300},"role":"service_role"}}'),
        ("dup_exp_valid_then_expired", head,
         f'{{"iss":"sb12-app","aud":"sb12-bridge","iat":{now},"exp":{now + 300},"exp":{now - 120},'
         '"role":"service_role"}'),
        ("dup_header_alg", '{"alg":"HS256","alg":"HS256","typ":"JWT"}', f'{{{base},"role":"service_role"}}'),
        ("dup_nested_member", head, f'{{{base},"role":"service_role","app_metadata":{{"role":"a","role":"b"}}}}'),
    ]
    for name, header, payload in duplicates:
        cases.append((name, "Bearer " + jwt_raw(header, payload, BRIDGE_SECRET)))
    return cases


def negative_request(base: str, auth: str | None) -> Resp:
    headers = {"Content-Type": "application/json"}
    if auth is not None:
        headers["Authorization"] = auth
    return http("POST", base + "/rest/v1/rpc/bridge_parity_sum", headers, b'{"a":1,"b":1}')


# ---------------------------------------------------------------- checks


def docker_out(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["docker", *args], capture_output=True, text=True, check=False)


def raw_status(method: str, target: str, body: bytes | None = None) -> int:
    """Bridge request with the target sent verbatim: urllib drops everything after a raw "#"."""
    parts = urllib.parse.urlsplit(BRIDGE)
    conn = http_client.HTTPConnection(parts.hostname, parts.port, timeout=30)
    try:
        conn.putrequest(method, target, skip_accept_encoding=True)
        conn.putheader("Authorization", "Bearer " + bridge_token())
        if body is not None:
            conn.putheader("Content-Type", "application/json")
            conn.putheader("Content-Length", str(len(body)))
        conn.endheaders(body)
        return conn.getresponse().status
    finally:
        conn.close()


def main() -> int:
    failures: list = []
    evidence: dict = {"started": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}

    reset()
    # Row state every write case starts from (rows must stay so when Supabase refuses).
    baseline = state()
    # 1. Parity: stock (Supabase reference) vs bridge.
    parity = [run_pair(c) for c in PARITY]
    evidence["parity"] = parity
    bad = [p for p in parity if not p["identical"]]
    for p in bad:
        failures.append(f"parity {p['case']}: {p['differences']}")

    # 2. Safeupdate oracle: GREEN (bridge) must match stock everywhere; RED (plain prefix
    #    strip) must show the data loss the emulation prevents.
    green = [run_pair(c, "bridge") for c in oracle_cases()]
    red = [run_pair(c, "red") for c in oracle_cases()]
    evidence["safeupdate_oracle_bridge"] = green
    evidence["safeupdate_oracle_red"] = red
    for p in green:
        if not p["identical"]:
            failures.append(f"safeupdate oracle {p['case']}: {p['differences']}")
        if p["stock"]["status"] >= 400 and p["state"]["bridge"] != baseline:
            failures.append(f"safeupdate oracle {p['case']}: rows changed although Supabase refused")
    # A raw "#" ends nginx's $args (what follows is never forwarded) while PostgREST reads it as
    # data, so "?tag=eq.a#&id=eq.1" would run as "?tag=eq.a": the bridge must refuse it.
    raw_hash = []
    for target in ("?id=eq.1#", "?tag=eq.a#&id=eq.1", "?#id=eq.1"):
        for method, body in (("DELETE", None), ("PATCH", b'{"tag":"z"}')):
            reset()
            status = raw_status(method, "/rest/v1/bridge_parity_items" + target, body)
            unchanged = state() == baseline
            raw_hash.append({"request": f"{method} {target}", "bridge_status": status, "rows_unchanged": unchanged})
            if not 400 <= status < 500 or not unchanged:
                failures.append(f"raw '#' {method} {target}: bridge {status}, rows changed or not refused")
    evidence["raw_hash_requests"] = raw_hash
    reset()
    red_loss = [p["case"] for p in red if any(d.startswith("database state") for d in p["differences"])]
    evidence["red_data_loss_cases"] = red_loss
    if "delete?" not in red_loss or "patch?" not in red_loss:
        failures.append(f"RED control did not reproduce the unfiltered DELETE/PATCH data loss: {red_loss}")

    # 3. JWT negatives.
    reset()
    neg_results = []
    for name, auth in negatives():
        b = negative_request(BRIDGE, auth)
        r = negative_request(RED, auth)
        entry = {"case": name, "bridge": b.short(), "postgrest_alone": r.short(), "mirrored": name in MIRRORED}
        if b.status != 401:
            failures.append(f"negative {name}: bridge answered {b.status}")
        elif name in MIRRORED and diff(r, b):
            failures.append(f"negative {name}: bridge differs from PostgREST's own answer: {diff(r, b)}")
        neg_results.append(entry)
    evidence["jwt_negatives"] = neg_results
    red_accepts = [n["case"] for n in neg_results if n["postgrest_alone"]["status"] == 200]
    evidence["red_jwt_accepted_by_postgrest_alone"] = red_accepts
    for must in ("missing_aud", "role_login_role_itself", "dup_role_login_role_then_service_role"):
        if must not in red_accepts:
            failures.append(f"RED control: PostgREST alone did not accept {must}; the test cannot see the rule")
    controls = {
        "service_role": negative_request(BRIDGE, "Bearer " + bridge_token("service_role")).short(),
        "authenticated": negative_request(BRIDGE, "Bearer " + bridge_token("authenticated", USER_A)).short(),
        "aud_array_with_bridge": negative_request(
            BRIDGE, "Bearer " + jwt({**bridge_claims(), "aud": ["x", "sb12-bridge"]}, BRIDGE_SECRET)).short(),
        "lowercase_bearer": negative_request(BRIDGE, "bearer " + bridge_token()).short(),
        # The duplicate-member rule is per object: equal names in different objects, and JSON
        # punctuation inside strings, are not repeats.
        "same_names_in_distinct_objects": negative_request(BRIDGE, "Bearer " + jwt(
            {**bridge_claims(), "app_metadata": {"role": "x", "list": [{"role": 1}, {"role": 2}]},
             "user_metadata": {"role": "y", "aud": "z"}}, BRIDGE_SECRET)).short(),
        "json_punctuation_in_strings": negative_request(BRIDGE, "Bearer " + jwt(
            {**bridge_claims(), "note": '{"role":1,"role":2},["aud"]\\"}'}, BRIDGE_SECRET)).short(),
    }
    evidence["jwt_positive_controls"] = controls
    for name, c in controls.items():
        if c["status"] != 200 or c["body"] != "2":
            failures.append(f"positive control {name}: {c['status']} {c['body']}")

    # 4. Paths: only /rest/v1/<postgrest path>; the OpenAPI root and the rest answer 404.
    good = {"Authorization": "Bearer " + bridge_token()}
    paths = {}
    for method, path, want in [
        ("GET", "/rest/v1/", 404), ("HEAD", "/rest/v1/", 404), ("POST", "/rest/v1/", 404),
        ("GET", "/rest/v1", 404), ("GET", "/", 404), ("GET", "/auth/v1/settings", 404),
        ("GET", "/storage/v1/object/list", 404), ("GET", "/ready", 404), ("GET", "/live", 404),
        ("GET", "/rest/v1/../ready", 404), ("GET", "/rest/v2/bridge_parity_items", 404),
        ("GET", "/healthz", 200),
    ]:
        resp = http(method, BRIDGE + path, good)
        paths[f"{method} {path}"] = resp.short()
        if resp.status != want:
            failures.append(f"path {method} {path}: {resp.status}, want {want}")
    paths["postgrest_alone GET /"] = http("GET", RED + "/rest/v1/", good).short()
    evidence["paths"] = paths

    # 5. gzip: >= 1 KB JSON is compressed and decodes to the reference bytes.
    ref = send("stock", PARITY[[c.name for c in PARITY].index("bulk_full")])
    zipped = http("GET", BRIDGE + "/rest/v1/bridge_parity_bulk?select=*&order=id",
                  {**good, "Accept-Encoding": "gzip"})
    small = http("GET", BRIDGE + "/rest/v1/bridge_parity_items?id=eq.1", {**good, "Accept-Encoding": "gzip"})
    gz = {
        "large_content_encoding": zipped.headers.get("content-encoding"),
        "large_bytes_on_wire": len(zipped.body),
        "large_bytes_decoded": len(ref.body),
        "small_content_encoding": small.headers.get("content-encoding"),
    }
    if gz["large_content_encoding"] != "gzip" or gzip.decompress(zipped.body) != ref.body:
        failures.append(f"gzip: {gz}")
    if gz["small_content_encoding"] is not None:
        failures.append(f"gzip applied below 1 KB: {gz}")
    evidence["gzip"] = gz

    # 6. Body limit (API Gateway's 10 MB): 10.5 MiB is refused before PostgREST.
    big = b'{"id":1,"sku":"' + b"x" * (10 * 1024 * 1024 + 512 * 1024) + b'"}'
    try:
        too_big = http("POST", BRIDGE + "/rest/v1/bridge_parity_items",
                       {**good, "Content-Type": "application/json"}, big).status
    except (ConnectionError, urllib.error.URLError) as exc:  # nginx may close while we still send
        too_big = f"connection closed: {type(exc).__name__}"
    evidence["body_over_10m"] = too_big
    if too_big != 413:
        failures.append(f"10.5 MiB body: {too_big}, want 413")

    # 7. Rendered config and the ECS container health check command.
    rendered = docker_out("exec", PROXY_CONTAINER, "nginx", "-T").stdout
    for directive in ["client_max_body_size 10m;", "proxy_read_timeout 65s;", "keepalive 16;",
                      "server 127.0.0.1:3000;", "listen 8080 default_server;", "gzip_min_length 1024;",
                      "proxy_redirect off;", "error_log stderr crit;"]:
        if directive not in rendered:
            failures.append(f"rendered nginx config lacks {directive!r}")
    health = docker_out("exec", PROXY_CONTAINER, "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:3001/ready")
    evidence["ecs_health_check_exit"] = health.returncode
    if health.returncode != 0:
        failures.append("ECS health check command failed")

    # 8. Access log: one JSON line per request, path without query string, no token.
    time.sleep(1)
    logs = docker_out("logs", PROXY_CONTAINER)
    lines = [ln for ln in logs.stdout.splitlines() if ln.startswith("{")]
    parsed = []
    for ln in lines:
        try:
            parsed.append(json.loads(ln))
        except json.JSONDecodeError:
            failures.append("access log line is not JSON")
    leaks = [ln for ln in lines if "?" in ln or CANARY in ln or "eyJ" in ln or "Bearer" in ln or "eq." in ln]
    stderr_leaks = [ln for ln in logs.stderr.splitlines() if CANARY in ln or "eyJ" in ln or "?" in ln]
    evidence["access_log"] = {
        "lines": len(parsed),
        "keys": sorted(parsed[0].keys()) if parsed else [],
        "sample": parsed[-3:],
        "lines_with_query_or_token": len(leaks),
        "stderr_lines": len(logs.stderr.splitlines()),
        "stderr_leaks": len(stderr_leaks),
        "rejects": sorted({p.get("reject", "") for p in parsed}),
    }
    if not parsed or leaks or stderr_leaks:
        failures.append(f"access log: {len(parsed)} lines, {len(leaks)} leaking, {len(stderr_leaks)} stderr leaks")

    # 9. Version deltas (informational): PostgREST 14.6 (#4675) narrowed the fuzzy "Perhaps you
    #    meant" hints on unknown tables/functions; the bridge runs 14.18, Supabase 14.4.
    deltas = []
    for case in [Case("unknown_table_hint", "GET", "/bridge_parity_itemz"),
                 Case("unknown_function_hint", "POST", "/rpc/bridge_parity_summ", {}, {"a": 1, "b": 2})]:
        pair = run_pair(case)
        deltas.append({"case": case.name, "identical": pair["identical"], "differences": pair["differences"],
                       "stock": pair["stock"]["body"], "bridge": pair["bridge"]["body"]})
    evidence["version_deltas"] = deltas

    evidence["summary"] = {
        "parity_cases": len(parity),
        "parity_differences": len(bad),
        "safeupdate_oracle_cases": len(green),
        "safeupdate_oracle_differences": sum(1 for p in green if not p["identical"]),
        "red_safeupdate_differences": sum(1 for p in red if not p["identical"]),
        "red_data_loss_cases": len(red_loss),
        "raw_hash_requests": len(raw_hash),
        "raw_hash_refused_rows_unchanged": sum(
            1 for h in raw_hash if 400 <= h["bridge_status"] < 500 and h["rows_unchanged"]),
        "jwt_negatives": len(neg_results),
        "jwt_negatives_rejected_401": sum(1 for n in neg_results if n["bridge"]["status"] == 401),
        "red_jwt_accepted_by_postgrest_alone": red_accepts,
        "version_deltas_differing": [d["case"] for d in deltas if not d["identical"]],
        "failures": failures,
    }
    with open(EVIDENCE, "w", encoding="utf-8") as fh:
        json.dump(evidence, fh, indent=2, sort_keys=True)
    print(json.dumps(evidence["summary"], indent=2))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
