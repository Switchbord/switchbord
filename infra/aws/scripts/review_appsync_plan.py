#!/usr/bin/env python3
"""Fail-closed review of a saved foundation plan with the AppSync Events slice (BORD-1111, PR RT-5b).

Reads `terraform show -json PLAN` and exits 1 unless:
  * the base gate (review_plan.py --allow-noop) ran cleanly and reports nothing beyond two
    findings, dropped by exact string if present and never required: the authorizer permission
    without a name or tags and, once applied, the function's `role` = the sb12-realtime-authorizer
    role ARN. Main's base gate reports them; BORD-1110's (#1630) reports neither, so both merge
    orders pass, and this gate checks both values itself. The namespace name "ws" is accepted by
    the base gate (CONTRACT_NAMES: only with an "sb12-" Name tag) and is no longer dropped here:
    that finding means the namespace lost its sb12 Name tag and fails, as does any other finding.
    A crashed or unrecognised base run fails;
  * the plan is complete, made with Terraform 1.11.4 against 311011099108 / eu-south-1, and drifts
    only in the benign refresh mirrors of unchanged resources (review_worker_plan.py's table);
  * --mode off (a routine plan with the committed default realtime_appsync_enabled = false):
    nothing changes at all, no AppSync/realtime address is planned and the realtime outputs stay null;
    --mode create (the apply): exactly the ten realtime addresses are created, the publish policy
    document is the only deferred read, the five realtime outputs are added, all else is a no-op;
    --mode noop (any later plan): everything is a no-op and every value below is checked by value;
    --mode remove (rollback PR: the committed default back to false): exactly the ten realtime
    addresses are deleted and the five outputs removed, all else is a no-op. The base gate's
    "action ['delete'] is not allowed" findings are dropped for exactly those ten addresses;
  * ADR impl/adr/rt.md 4.5 holds: the API has exactly the AWS_IAM and AWS_LAMBDA providers (no API
    key, Cognito or OIDC), the Lambda authorizer is sb12-realtime-authorizer with a 300 s cache and
    the compact-JWS identity expression, connect = AWS_LAMBDA, default publish = AWS_IAM, default
    subscribe = AWS_LAMBDA, logging off; namespace ws publishes with AWS_IAM only and subscribes with
    AWS_LAMBDA only, runs no data-source handler, and its code exports onSubscribe calling
    util.unauthorized() on handlerContext (and no onPublish);
  * the function is nodejs22.x / arm64 / index.handler / 128 MB / 3 s, unreserved, logs as Text to
    /sb12/realtime-authorizer (14 days), and its only env is TICKET_PUBLIC_KEYS: at most 10 SPKI PEM
    public keys under valid kids, never private key material;
  * AppSync may invoke it only from this account and from the sb12-events API ARN (source_arn
    known after apply: in create mode it must be the API's api_arn reference, never missing);
  * the authorizer role trusts lambda.amazonaws.com for this account and may only write its logs;
    sb12-vercel-realtime trusts exactly the two Production subjects (StringEquals aud + sub) of the
    allowlisted Vercel issuer; it and the worker task role may only appsync:EventPublish on
    apis/<id>/channelNamespace/ws. The namespace ARN holds the AWS-assigned API id, so in create mode
    both policies are checked through the deferred policy document (one Allow statement,
    EventPublish, one resource = the namespace's channel_namespace_arn) and by value in noop mode;
  * no other AppSync resource, Lambda permission, function URL, managed-policy attachment or inline
    policy touches the slice.
Every ARN, host and region is checked against eu-south-1. Prints no key material.

Usage: python3 review_appsync_plan.py PLAN.json --mode off|create|noop|remove
           [--expect-zip-sha256-base64 B64] [--expect-handlers-sha256 HEX] [--summary-out FILE]
Tests: python3 infra/aws/scripts/test_review_appsync_plan.py
"""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys

ACCOUNT = "311011099108"
REGION = "eu-south-1"
TERRAFORM_VERSION = "1.11.4"

API = "aws_appsync_api.events[0]"
NAMESPACE = "aws_appsync_channel_namespace.ws[0]"
FUNCTION = "aws_lambda_function.realtime_authorizer[0]"
LOG_GROUP = "aws_cloudwatch_log_group.realtime_authorizer[0]"
AUTHORIZER_ROLE = "aws_iam_role.realtime_authorizer[0]"
AUTHORIZER_POLICY = "aws_iam_role_policy.realtime_authorizer[0]"
PERMISSION = "aws_lambda_permission.realtime_authorizer_appsync[0]"
VERCEL_ROLE = "aws_iam_role.vercel_realtime[0]"
VERCEL_POLICY = "aws_iam_role_policy.vercel_realtime[0]"
WORKER_POLICY = "aws_iam_role_policy.worker_task_realtime[0]"
PUBLISH_DOC = "data.aws_iam_policy_document.realtime_publish[0]"
REALTIME_ADDRESSES = {API, NAMESPACE, FUNCTION, LOG_GROUP, AUTHORIZER_ROLE, AUTHORIZER_POLICY, PERMISSION,
                      VERCEL_ROLE, VERCEL_POLICY, WORKER_POLICY}
REALTIME_OUTPUTS = {"realtime_appsync_api_id", "realtime_appsync_api_arn", "realtime_appsync_http_domain",
                    "realtime_appsync_realtime_domain", "vercel_realtime_role_arn"}

FUNCTION_NAME = "sb12-realtime-authorizer"
FUNCTION_ARN = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION_NAME}"
AUTHORIZER_ROLE_ARN = f"arn:aws:iam::{ACCOUNT}:role/{FUNCTION_NAME}"
VERCEL_ROLE_NAME = "sb12-vercel-realtime"
WORKER_ROLE_NAME = "sb12-worker-task"
SLICE_ROLES = {FUNCTION_NAME, VERCEL_ROLE_NAME}
LOG_GROUP_NAME = "/sb12/realtime-authorizer"
LOG_STREAMS_ARN = f"arn:aws:logs:{REGION}:{ACCOUNT}:log-group:{LOG_GROUP_NAME}:log-stream:*"
API_ARN_RE = re.compile(rf"^arn:aws:appsync:{REGION}:{ACCOUNT}:apis/([A-Za-z0-9]{{1,64}})$")
HOST_RE = {"http": re.compile(rf"^[a-z0-9]+\.appsync-api\.{REGION}\.amazonaws\.com$"),
           "realtime": re.compile(rf"^[a-z0-9]+\.appsync-realtime-api\.{REGION}\.amazonaws\.com$")}
TICKET_PATTERN = r"^(Bearer )?[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$"
AUTHORIZER_TTL = 300
KID_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
PEM_RE = re.compile(r"^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----\n?$")
B64_SHA256_RE = re.compile(r"^[A-Za-z0-9+/]{43}=$")
OIDC_HOST = "oidc.vercel.com/switchbord"
VERCEL_SUBJECTS = ["owner:switchbord:project:switchbord-api:environment:production",
                   "owner:switchbord:project:switchbord-app:environment:production"]
LAMBDA_TRUST = {"Effect": "Allow", "Action": "sts:AssumeRole", "Principal": {"Service": "lambda.amazonaws.com"},
                "Condition": {"StringEquals": {"aws:SourceAccount": ACCOUNT}}}
VERCEL_TRUST = {"Effect": "Allow", "Action": "sts:AssumeRoleWithWebIdentity",
                "Principal": {"Federated": f"arn:aws:iam::{ACCOUNT}:oidc-provider/{OIDC_HOST}"},
                "Condition": {"StringEquals": {f"{OIDC_HOST}:aud": "https://vercel.com/switchbord",
                                               f"{OIDC_HOST}:sub": VERCEL_SUBJECTS}}}
AUTHORIZER_LOGS = {"Effect": "Allow", "Action": ["logs:CreateLogStream", "logs:PutLogEvents"], "Resource": LOG_STREAMS_ARN}
# Reported by main's review_plan.py for this slice. Dropped only if present, never required: the
# BORD-1110 base gate (#1630) reads the role name inside the ARN and treats aws_lambda_permission
# as an unnamed child, so it reports neither, and both resources are checked by value below.
# Not listed: "name 'ws' lacks the sb12 prefix". The base gate accepts the contract name "ws" on
# this namespace only with an sb12- Name tag (review_plan.py CONTRACT_NAMES), so the finding now
# means a lost tag and must fail rather than be dropped (review pr-1651 B1).
EXPECTED_BASE_FINDINGS = {
    f"{PERMISSION}: no sb12 name, bucket, identifier or Name tag known at plan time",
    f"{FUNCTION}: name '{AUTHORIZER_ROLE_ARN}' lacks the sb12 prefix",
}
NAMESPACE_TAG_NAME = "sb12-events-ws"
# Computed mirrors that a refresh fills on unchanged resources (review_worker_plan.py's table).
BENIGN_DRIFT = {
    "aws_iam_role": {"inline_policy", "managed_policy_arns"},
    "aws_rds_cluster": {"cluster_members", "enabled_cloudwatch_logs_exports"},
    "aws_route_table": {"route"},
    "aws_s3_bucket": {"cors_rule", "lifecycle_rule", "policy", "server_side_encryption_configuration", "versioning"},
    "aws_s3_bucket_server_side_encryption_configuration": {"rule"},
    "aws_security_group": {"egress", "ingress"},
}


def as_list(value):
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def first(value):
    return value[0] if isinstance(value, list) and len(value) == 1 and isinstance(value[0], dict) else None


def same_modulo_empty(left, right) -> bool:
    empty = (None, [], {}, "")
    if left in empty and right in empty:
        return True
    if isinstance(left, dict) and isinstance(right, dict):
        return all(same_modulo_empty(left.get(k), right.get(k)) for k in set(left) | set(right))
    if isinstance(left, list) and isinstance(right, list) and len(left) == len(right):
        return all(same_modulo_empty(a, b) for a, b in zip(left, right))
    return left == right


def canonical(value):
    """Order-free form of a policy fragment: lists sorted, one-element lists as their element."""
    if isinstance(value, dict):
        return {k: canonical(v) for k, v in value.items()}
    if isinstance(value, list):
        items = sorted((canonical(v) for v in value), key=lambda v: json.dumps(v, sort_keys=True))
        return items[0] if len(items) == 1 else items
    return value


def one_statement(document):
    """The only statement of a policy JSON (Version 2012-10-17), without its Sid, or None."""
    try:
        policy = json.loads(document)
        statements = as_list(policy.get("Statement"))
    except (TypeError, ValueError, AttributeError):
        return None
    if policy.get("Version") != "2012-10-17" or len(statements) != 1 or not isinstance(statements[0], dict):
        return None
    return canonical({k: v for k, v in statements[0].items() if k != "Sid"})


def auth_types(blocks):
    return [str(b.get("auth_type")) for b in as_list(blocks) if isinstance(b, dict)]


def config_refs(plan, address, *path):
    """References of an expression in the plan's configuration (address without index)."""
    base = re.sub(r"\[[^\]]*\]$", "", address)
    for resource in plan.get("configuration", {}).get("root_module", {}).get("resources", []):
        if resource.get("address") == base:
            node = resource.get("expressions") or {}
            for key in path:
                node = node[key] if isinstance(node, list) and isinstance(key, int) and key < len(node) else (
                    node.get(key) if isinstance(node, dict) else None)
                if node is None:
                    return set()
            return set(node.get("references") or []) if isinstance(node, dict) else set()
    return set()


def is_reference_to(refs, target):
    """True if refs name exactly `target` (plus Terraform's parent prefixes of it)."""
    parents = {target}
    head = target
    while "." in head.split("]")[-1] or head.endswith("]"):
        head = head.rsplit(".", 1)[0] if not head.endswith("]") else head.rsplit("[", 1)[0]
        parents.add(head)
    return target in refs and refs <= parents


def run_base_gate(plan_json):
    script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "review_plan.py")
    base = subprocess.run([sys.executable, script, plan_json, "--allow-noop"], capture_output=True, text=True)
    stderr_lines = [line for line in base.stderr.splitlines() if line.strip()]
    try:
        verdict = json.loads(base.stdout.splitlines()[0]).get("verdict")
    except (IndexError, ValueError, AttributeError):
        verdict = None
    clean = (base.returncode == 0 and verdict == "PASS" and not stderr_lines) or (
        base.returncode == 1 and verdict == "FAIL" and bool(stderr_lines)
        and all(line.startswith("PROBLEM: ") for line in stderr_lines))
    findings = [line[len("PROBLEM: "):] for line in stderr_lines if line.startswith("PROBLEM: ")]
    return base, verdict, clean, findings


def main(argv=None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("plan_json")
    parser.add_argument("--mode", choices=("off", "create", "noop", "remove"), required=True)
    parser.add_argument("--expect-zip-sha256-base64", help="source_code_hash the plan must carry (build script's base64sha256)")
    parser.add_argument("--expect-handlers-sha256", type=str.lower, help="sha256 (hex) of the ws namespace code_handlers")
    parser.add_argument("--summary-out")
    args = parser.parse_args(argv)

    with open(args.plan_json) as handle:
        plan = json.load(handle)
    problems: list[str] = []
    deferred: list[str] = []
    facts: dict = {}
    expect = lambda ok, message: ok or problems.append(message)  # noqa: E731

    # 1. Base gate.
    base, base_verdict, clean, findings = run_base_gate(args.plan_json)
    expect(clean, f"base gate did not run cleanly (exit {base.returncode}, verdict {base_verdict!r})")
    expected = set(EXPECTED_BASE_FINDINGS)
    if args.mode == "remove":
        expected |= {f"{address}: action ['delete'] is not allowed" for address in REALTIME_ADDRESSES}
    dropped = sorted(f for f in findings if f in expected)
    not_reported = sorted(EXPECTED_BASE_FINDINGS - set(findings))  # informational: depends on the base version
    problems += [f"base gate: {f}" for f in findings if f not in expected]

    # 2. Plan-level facts.
    managed = [c for c in plan.get("resource_changes", []) if c.get("mode") == "managed"]
    reads = [c for c in plan.get("resource_changes", []) if c.get("mode") == "data"]
    changes = {c["address"]: c["change"] for c in managed}
    actions = {address: change["actions"] for address, change in changes.items()}
    has_changes = any(a != ["no-op"] for a in actions.values()) or any(
        o.get("actions") != ["no-op"] for o in (plan.get("output_changes") or {}).values())
    expect(not plan.get("errored") and plan.get("complete") is not False and not (has_changes and plan.get("applyable") is False),
           "plan errored, is incomplete, or is not applyable")
    expect(plan.get("terraform_version") == TERRAFORM_VERSION, f"terraform_version {plan.get('terraform_version')!r}, expected {TERRAFORM_VERSION}")
    prior = {r["address"]: r.get("values", {}) for r in plan.get("prior_state", {}).get("values", {}).get("root_module", {}).get("resources", [])}
    account = prior.get("data.aws_caller_identity.current", {}).get("account_id")
    region = prior.get("data.aws_region.current", {}).get("region")
    expect(account == ACCOUNT and region == REGION, f"plan made against {account!r}/{region!r}, expected {ACCOUNT}/{REGION}")
    # A -var value is stored as given ("true"), a default as a JSON bool.
    enabled = (plan.get("variables", {}).get("realtime_appsync_enabled") or {}).get("value")
    expect(enabled in ((True, "true") if args.mode in ("create", "noop") else (False, "false")), f"realtime_appsync_enabled is {enabled!r} in {args.mode} mode")
    relevant = {(r["resource"], r["attribute"][0]) for r in plan.get("relevant_attributes", []) if r.get("attribute")}
    drift_summary = {}
    for drift in plan.get("resource_drift", []):
        address, change = drift["address"], drift["change"]
        before, after_state = change.get("before") or {}, change.get("after") or {}
        changed = sorted(k for k in set(before) | set(after_state) if not same_modulo_empty(before.get(k), after_state.get(k)))
        if not changed:
            continue
        drift_summary[address] = changed
        expect(actions.get(address) == ["no-op"], f"drift on {address}, which this plan also changes")
        for attribute in changed:
            expect(attribute in BENIGN_DRIFT.get(drift["type"], set()) and (address, attribute) not in relevant,
                   f"drift outside Terraform: {address}.{attribute}")

    # 3. Action allowlist per mode.
    types = {c["address"]: c["type"] for c in managed}
    for address, act in sorted(actions.items()):
        in_slice, appsync = address in REALTIME_ADDRESSES, types[address].startswith("aws_appsync_")
        if args.mode == "off" and (in_slice or appsync):
            problems.append(f"{address}: {act} planned with the slice off (off mode plans nothing of it)")
        elif args.mode in ("create", "remove") and in_slice:
            want = ["create"] if args.mode == "create" else ["delete"]
            expect(act == want, f"{address}: {act}, expected {want[0]}")
        elif appsync and not in_slice:
            problems.append(f"{address}: {act}: no AppSync resource other than sb12-events and its ws namespace")
        else:
            expect(act == ["no-op"], f"{address}: {act} not allowed in {args.mode} mode (expected no-op)")
    if args.mode != "off":
        missing = REALTIME_ADDRESSES - set(actions)
        expect(not missing, f"realtime resources absent from the plan: {sorted(missing)}")
    for read in reads:
        expect(args.mode == "create" and read["address"] == PUBLISH_DOC, f"{read['address']}: unexpected data read in {args.mode} mode")
    for name, change in sorted((plan.get("output_changes") or {}).items()):
        act = change.get("actions")
        if name in REALTIME_OUTPUTS and args.mode in ("create", "remove"):
            want = ["create"] if args.mode == "create" else ["delete"]
            expect(act == want, f"output {name}: {act}, expected {want[0]}")
        else:
            expect(act == ["no-op"], f"output {name}: {act} not allowed in {args.mode} mode")
        if name in REALTIME_OUTPUTS and args.mode == "off":
            expect(change.get("after") is None, f"output {name} is not null with the slice off")

    # 4. Spec of the slice (create and noop).
    if args.mode in ("create", "noop"):
        noop = args.mode == "noop"
        after = {a: (changes.get(a) or {}).get("after") or {} for a in REALTIME_ADDRESSES}
        unknown = {a: (changes.get(a) or {}).get("after_unknown") or {} for a in REALTIME_ADDRESSES}

        def known_or_reference(address, key, target, label):
            """Known (noop): the value; create: unknown and configured as exactly `target`."""
            value = after[address].get(key)
            if unknown[address].get(key) is True and not noop:
                expect(is_reference_to(config_refs(plan, address, key), target), f"{address}: {key} is not configured as {target}")
                deferred.append(f"{address}.{key} ({label}, known after apply)")
                return None
            expect(isinstance(value, str) and value != "", f"{address}: {key} is missing")
            return value

        for address in REALTIME_ADDRESSES:
            if "region" in after[address] or unknown[address].get("region") is True:
                expect(after[address].get("region") == REGION, f"{address}: region {after[address].get('region')!r}, expected {REGION}")

        # API.
        api = after[API]
        expect(api.get("name") == "sb12-events" and (api.get("tags") or {}).get("Name") == "sb12-events", "API name/Name tag is not sb12-events")
        config = first(api.get("event_config")) or {}
        expect(bool(config), "API must have exactly one event_config")
        providers = [p for p in as_list(config.get("auth_provider")) if isinstance(p, dict)]
        expect(sorted(auth_types(providers)) == ["AWS_IAM", "AWS_LAMBDA"], f"API auth providers {auth_types(providers)}, expected exactly AWS_IAM + AWS_LAMBDA")
        for provider in providers:
            nested = {k: as_list(provider.get(k)) for k in ("cognito_config", "openid_connect_config", "lambda_authorizer_config")}
            expect(not nested["cognito_config"] and not nested["openid_connect_config"], f"API provider {provider.get('auth_type')} has a Cognito/OIDC config")
            if provider.get("auth_type") == "AWS_LAMBDA":
                lam = first(nested["lambda_authorizer_config"]) or {}
                expect(lam.get("authorizer_uri") == FUNCTION_ARN, f"Lambda authorizer is {lam.get('authorizer_uri')!r}, expected {FUNCTION_ARN}")
                expect(lam.get("authorizer_result_ttl_in_seconds") == AUTHORIZER_TTL, f"authorizer cache TTL {lam.get('authorizer_result_ttl_in_seconds')!r}, expected {AUTHORIZER_TTL}")
                expect(lam.get("identity_validation_expression") == TICKET_PATTERN, "identity_validation_expression is not the compact-JWS ticket pattern")
            else:
                expect(not nested["lambda_authorizer_config"], "AWS_IAM provider carries a Lambda config")
        for key, want in (("connection_auth_mode", ["AWS_LAMBDA"]), ("default_publish_auth_mode", ["AWS_IAM"]), ("default_subscribe_auth_mode", ["AWS_LAMBDA"])):
            expect(auth_types(config.get(key)) == want, f"API {key} {auth_types(config.get(key))}, expected {want}")
        expect(not as_list(config.get("log_config")), "API logging must stay off (no log_config)")
        api_arn = api_id = None
        if noop:
            match = API_ARN_RE.match(str(api.get("api_arn")))
            expect(bool(match) and match.group(1) == api.get("api_id"), f"API ARN {api.get('api_arn')!r} is not apis/<api_id> in {ACCOUNT}/{REGION}")
            api_arn, api_id = (api.get("api_arn"), api.get("api_id")) if match else (None, None)
            hosts = list((api.get("dns") or {}).values())
            for kind, pattern in HOST_RE.items():
                expect(sum(1 for h in hosts if pattern.match(str(h))) == 1, f"API dns has no single {kind} host in {REGION}")
            facts["api"] = {"api_id": api_id, "dns": api.get("dns")}
        else:
            deferred.append(f"{API}.api_arn/api_id/dns (AWS-assigned)")

        # Namespace.
        ns = after[NAMESPACE]
        expect(ns.get("name") == "ws", f"namespace name {ns.get('name')!r}, expected ws")
        expect((ns.get("tags") or {}).get("Name") == NAMESPACE_TAG_NAME,
               f"namespace ws Name tag {(ns.get('tags') or {}).get('Name')!r}, expected {NAMESPACE_TAG_NAME}")
        expect(auth_types(ns.get("publish_auth_mode")) == ["AWS_IAM"], f"namespace ws publish auth {auth_types(ns.get('publish_auth_mode'))}, expected AWS_IAM only")
        expect(auth_types(ns.get("subscribe_auth_mode")) == ["AWS_LAMBDA"], f"namespace ws subscribe auth {auth_types(ns.get('subscribe_auth_mode'))}, expected AWS_LAMBDA only")
        expect(not as_list(ns.get("handler_configs")), "namespace ws must not use data-source (DIRECT/integration) handlers")
        code = ns.get("code_handlers")
        if isinstance(code, str) and code:
            digest = hashlib.sha256(code.encode()).hexdigest()
            facts["code_handlers_sha256"] = digest
            expect(re.search(r"export\s+function\s+onSubscribe\s*\(", code) is not None, "namespace code exports no onSubscribe function")
            expect("util.unauthorized()" in code and "handlerContext" in code, "namespace onSubscribe does not reject on handlerContext with util.unauthorized()")
            expect(re.search(r"export\s+(async\s+)?(function|const|let|var)\s+onPublish\b", code) is None, "namespace code must not export onPublish")
            expect(args.expect_handlers_sha256 in (None, digest), f"code_handlers sha256 {digest} != --expect-handlers-sha256")
        else:
            problems.append("namespace ws code_handlers is not known at plan time")
        ns_api_id = known_or_reference(NAMESPACE, "api_id", "aws_appsync_api.events[0].api_id", "the API id")
        if noop:
            expect(ns_api_id == api_id, "namespace ws is not on the sb12-events API")
            expect(ns.get("channel_namespace_arn") == f"{api_arn}/channelNamespace/ws", f"namespace ARN {ns.get('channel_namespace_arn')!r} is not <api_arn>/channelNamespace/ws")
        namespace_arn = f"{api_arn}/channelNamespace/ws" if noop and api_arn else None

        # Function and log group.
        fn = after[FUNCTION]
        spec = {"function_name": FUNCTION_NAME, "runtime": "nodejs22.x", "architectures": ["arm64"], "handler": "index.handler",
                "memory_size": 128, "timeout": 3, "package_type": "Zip"}
        for key, want in spec.items():
            expect(fn.get(key) == want, f"function {key} {fn.get(key)!r}, expected {want!r}")
        expect(fn.get("reserved_concurrent_executions") in (None, -1), "function must not reserve concurrency (account limit 10)")
        for key in ("layers", "vpc_config", "file_system_config", "image_uri", "dead_letter_config"):
            expect(not fn.get(key), f"function {key} must be empty")
        logging = first(fn.get("logging_config")) or {}
        expect(logging.get("log_group") == LOG_GROUP_NAME and logging.get("log_format") == "Text", f"function logs {logging}, expected Text to {LOG_GROUP_NAME}")
        role = known_or_reference(FUNCTION, "role", "aws_iam_role.realtime_authorizer[0].arn", "the authorizer role ARN")
        expect(role in (None, AUTHORIZER_ROLE_ARN), f"function role {role!r}, expected {AUTHORIZER_ROLE_ARN}")
        code_hash = fn.get("source_code_hash")
        expect(isinstance(code_hash, str) and B64_SHA256_RE.match(code_hash) is not None, "function source_code_hash is not a base64 sha256")
        expect(args.expect_zip_sha256_base64 in (None, code_hash), f"source_code_hash {code_hash!r} != --expect-zip-sha256-base64")
        expect(str(fn.get("filename") or "").endswith(".zip"), "function filename is not a .zip package")
        facts["source_code_hash"] = code_hash
        env = (first(fn.get("environment")) or {}).get("variables") or {}
        expect(sorted(env) == ["TICKET_PUBLIC_KEYS"], f"function env names {sorted(env)}, expected only TICKET_PUBLIC_KEYS")
        try:
            keys = json.loads(env.get("TICKET_PUBLIC_KEYS") or "null")
        except (TypeError, ValueError):
            keys = None
        if not isinstance(keys, dict) or "PRIVATE" in str(env.get("TICKET_PUBLIC_KEYS")):
            problems.append("TICKET_PUBLIC_KEYS is not a known JSON map of public keys (private key material is never allowed)")
        else:
            expect(len(keys) <= 10, "TICKET_PUBLIC_KEYS has more than 10 keys")
            for kid, pem in keys.items():
                expect(KID_RE.match(kid) is not None and isinstance(pem, str) and PEM_RE.match(pem) is not None,
                       f"TICKET_PUBLIC_KEYS entry {kid[:64]!r} is not kid => SPKI PEM public key")
            facts["ticket_kids"] = sorted(keys)
        log = after[LOG_GROUP]
        expect(log.get("name") == LOG_GROUP_NAME and log.get("retention_in_days") == 14, "authorizer log group is not /sb12/realtime-authorizer with 14 days")

        # Permission.
        perm = after[PERMISSION]
        expect(perm.get("action") == "lambda:InvokeFunction" and perm.get("principal") == "appsync.amazonaws.com",
               f"authorizer permission {perm.get('action')!r} for {perm.get('principal')!r}, expected lambda:InvokeFunction for appsync.amazonaws.com")
        expect(perm.get("function_name") in (FUNCTION_NAME, FUNCTION_ARN), f"permission is for {perm.get('function_name')!r}")
        expect(perm.get("source_account") == ACCOUNT, "permission source_account is not this account")
        for key in ("qualifier", "event_source_token", "principal_org_id", "function_url_auth_type"):
            expect(not perm.get(key), f"permission {key} must be unset")
        source_arn = known_or_reference(PERMISSION, "source_arn", "aws_appsync_api.events[0].api_arn", "the API ARN")
        if source_arn is not None:
            expect(API_ARN_RE.match(source_arn) is not None and (not noop or source_arn == api_arn),
                   f"permission source_arn {source_arn!r} is not the sb12-events API ARN")

        # Roles and policies.
        def check_role(address, name, trust, label):
            role_after = after[address]
            expect(role_after.get("name") == name and (role_after.get("tags") or {}).get("Name") == name, f"{address}: name is not {name}")
            expect(role_after.get("path", "/") == "/" and not role_after.get("permissions_boundary"), f"{address}: unexpected path or permissions boundary")
            expect(role_after.get("max_session_duration") == 3600, f"{address}: max_session_duration {role_after.get('max_session_duration')!r}, expected 3600")
            expect(one_statement(role_after.get("assume_role_policy")) == canonical(trust), f"{address}: trust policy is not exactly {label}")

        check_role(AUTHORIZER_ROLE, FUNCTION_NAME, LAMBDA_TRUST, "lambda.amazonaws.com for this account")
        check_role(VERCEL_ROLE, VERCEL_ROLE_NAME, VERCEL_TRUST, "StringEquals aud + the two Production subjects")
        auth_policy = after[AUTHORIZER_POLICY]
        expect(auth_policy.get("name") == FUNCTION_NAME and auth_policy.get("role") == FUNCTION_NAME, "authorizer policy name/role is not sb12-realtime-authorizer")
        expect(one_statement(auth_policy.get("policy")) == canonical(AUTHORIZER_LOGS), "authorizer policy is not exactly CreateLogStream/PutLogEvents on its log streams")

        doc = next((c["change"] for c in reads if c["address"] == PUBLISH_DOC), None)
        for address, name, role_name in ((VERCEL_POLICY, VERCEL_ROLE_NAME, VERCEL_ROLE_NAME), (WORKER_POLICY, "sb12-worker-task-realtime", WORKER_ROLE_NAME)):
            pol = after[address]
            expect(pol.get("name") == name and pol.get("role") == role_name, f"{address}: name/role is not {name} on {role_name}")
            if unknown[address].get("policy") is True and not noop:
                expect(is_reference_to(config_refs(plan, address, "policy"), f"{PUBLISH_DOC}.json"), f"{address}: policy is not the realtime_publish document")
                deferred.append(f"{address}.policy (EventPublish on <api_arn>/channelNamespace/ws, known after apply)")
            elif namespace_arn:
                expect(one_statement(pol.get("policy")) == canonical({"Effect": "Allow", "Action": "appsync:EventPublish", "Resource": namespace_arn}),
                       f"{address}: policy is not exactly appsync:EventPublish on {namespace_arn}")
            else:
                problems.append(f"{address}: policy is not exactly appsync:EventPublish on the planned ws namespace")
        if not noop:
            statements = as_list(((doc or {}).get("after") or {}).get("statement"))
            flags = as_list(((doc or {}).get("after_unknown") or {}).get("statement"))
            s = statements[0] if len(statements) == 1 and isinstance(statements[0], dict) else {}
            f = flags[0] if flags and isinstance(flags[0], dict) else {}
            expect(s.get("effect") == "Allow" and s.get("actions") == ["appsync:EventPublish"]
                   and as_list(s.get("resources")) == [None] and f.get("resources") == [True]
                   and not any(s.get(k) for k in ("condition", "not_actions", "not_principals", "not_resources", "principals")),
                   f"{PUBLISH_DOC}: expected one Allow appsync:EventPublish statement on one (deferred) resource")
            expect(is_reference_to(config_refs(plan, PUBLISH_DOC, "statement", 0, "resources"), "aws_appsync_channel_namespace.ws[0].channel_namespace_arn"),
                   f"{PUBLISH_DOC}: the resource is not the ws namespace's channel_namespace_arn")

        # Nothing else may touch the slice.
        for c in managed:
            a, t, val = c["address"], c["type"], c["change"].get("after") or {}
            if a in REALTIME_ADDRESSES:
                continue
            if t == "aws_iam_role_policy_attachment" and val.get("role") in SLICE_ROLES:
                problems.append(f"{a}: managed policy on {val.get('role')}")
            if t == "aws_iam_role_policy" and val.get("role") in SLICE_ROLES:
                problems.append(f"{a}: another inline policy on {val.get('role')}")
            if t in ("aws_lambda_permission", "aws_lambda_function_url") and FUNCTION_NAME in str(val.get("function_name")):
                problems.append(f"{a}: another {t} on {FUNCTION_NAME}")

    summary = {
        "mode": args.mode,
        "terraform_version": plan.get("terraform_version"),
        "realtime_actions": {a: actions.get(a) for a in sorted(REALTIME_ADDRESSES)},
        "other_actions": sorted({"+".join(v) for a, v in actions.items() if a not in REALTIME_ADDRESSES}),
        "data_reads": sorted(c["address"] for c in reads),
        "output_actions": {k: v.get("actions") for k, v in sorted((plan.get("output_changes") or {}).items()) if k in REALTIME_OUTPUTS},
        "drift": drift_summary,
        "base_gate_exit": base.returncode,
        "base_gate_stdout": base.stdout.strip().splitlines(),
        "base_findings_dropped": dropped,
        "base_findings_not_reported": not_reported,
        "deferred_to_readback": deferred,
        "facts": facts,
        "problems": problems,
        "verdict": "PASS" if not problems else "FAIL",
    }
    if args.summary_out:
        with open(args.summary_out, "w") as handle:
            json.dump(summary, handle, indent=2, sort_keys=True)
    print(json.dumps({k: summary[k] for k in ("mode", "realtime_actions", "other_actions", "data_reads", "verdict")}, sort_keys=True))
    print(f"base findings dropped: {dropped}")
    print(f"expected base findings not reported: {not_reported}")
    print(f"deferred to read-back: {deferred}")
    for problem in problems:
        print(f"PROBLEM: {problem}", file=sys.stderr)
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
