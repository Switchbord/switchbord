#!/usr/bin/env python3
"""R1 smoke test of a deployed PostgREST bridge (BORD-1108). stdlib + the AWS CLI.

  AWS_PROFILE=switchbord-lab python3 infra/aws/postgrest/smoke.py \
      https://<api-id>.execute-api.eu-south-1.amazonaws.com/sb12 [--table workspaces]

Reads sb12/postgrest/jwt-secret (eu-south-1) into memory with `aws secretsmanager
get-secret-value`, mints 60-second HS256 bridge tokens and prints statuses and error codes only:
never a token, the secret or row data. Read-only: the one DELETE targets a table that does not
exist and has no filter, so the proxy answers it (safeupdate emulation) before PostgREST.

Checks (exit 1 if any fails):
  1. GET  /rest/v1/<table>?select=id&limit=1 as service_role -> 200, Server-Timing present
  2. the same without a token                                   -> 401 PGRST302
  3. a token without aud                                        -> 401 PGRST303
  4. DELETE /rest/v1/sb12_smoke_no_such_table (no filter)        -> 400 21000
  5. GET  /rest/v1/ (OpenAPI root)                              -> 404
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

REGION = "eu-south-1"
SECRET_ID = "sb12/postgrest/jwt-secret"


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def mint(secret: str, claims: dict) -> str:
    head = b64url(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    body = b64url(json.dumps(claims, separators=(",", ":")).encode())
    sig = hmac.new(secret.encode(), f"{head}.{body}".encode(), hashlib.sha256).digest()
    return f"{head}.{body}.{b64url(sig)}"


def call(method: str, url: str, token: str | None) -> tuple[int, str, dict]:
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    req = urllib.request.Request(url, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            return r.status, "", dict(r.headers)
    except urllib.error.HTTPError as e:
        try:
            code = json.loads(e.read() or b"{}").get("code", "")
        except json.JSONDecodeError:
            code = "non-json"
        return e.code, code, dict(e.headers)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("base_url", help="bridge URL up to the stage, e.g. https://<id>.execute-api.eu-south-1.amazonaws.com/sb12")
    ap.add_argument("--table", default="workspaces")
    args = ap.parse_args()
    parts = urllib.parse.urlsplit(args.base_url.rstrip("/"))
    if not (parts.scheme == "https" and (parts.hostname or "").endswith(f".execute-api.{REGION}.amazonaws.com")) and not (
        parts.scheme == "http" and (parts.hostname or "").endswith(".internal")
    ):
        sys.exit("base_url must be the API Gateway URL (https, eu-south-1) or http://<name>.internal:8080")
    base = args.base_url.rstrip("/") + "/rest/v1"

    secret = subprocess.run(
        ["aws", "--region", REGION, "secretsmanager", "get-secret-value", "--secret-id", SECRET_ID,
         "--query", "SecretString", "--output", "text"],
        capture_output=True, text=True, check=True,
    ).stdout.strip()
    if len(secret) < 64:
        sys.exit(f"{SECRET_ID} is shorter than 64 characters")
    now = int(time.time())
    claims = {"iss": "sb12-app", "aud": "sb12-bridge", "role": "service_role", "iat": now, "exp": now + 60}
    good = mint(secret, claims)
    no_aud = mint(secret, {k: v for k, v in claims.items() if k != "aud"})
    del secret

    checks = [
        ("service_role read", "GET", f"{base}/{args.table}?select=id&limit=1", good, 200, ""),
        ("no token", "GET", f"{base}/{args.table}?select=id&limit=1", None, 401, "PGRST302"),
        ("token without aud", "GET", f"{base}/{args.table}?select=id&limit=1", no_aud, 401, "PGRST303"),
        ("unfiltered delete", "DELETE", f"{base}/sb12_smoke_no_such_table", good, 400, "21000"),
        ("OpenAPI root", "GET", f"{base}/", good, 404, ""),
    ]
    failed = 0
    for name, method, url, token, want_status, want_code in checks:
        status, code, headers = call(method, url, token)
        ok = status == want_status and (not want_code or code == want_code)
        if name == "service_role read" and ok and not any(k.lower() == "server-timing" for k in headers):
            ok = False
            code = "no Server-Timing header"
        failed += 0 if ok else 1
        print(f"{'PASS' if ok else 'FAIL'} {name}: {status} {code}".rstrip())
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
