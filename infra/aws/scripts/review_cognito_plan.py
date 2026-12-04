#!/usr/bin/env python3
"""Fail-closed review of a saved foundation plan that adds the Cognito slice (BORD-1112, PR E).

Reads `terraform show -json PLAN` and exits 1 unless:
  * the base gate (review_plan.py --allow-noop) ran cleanly and reports nothing beyond two
    findings, which are dropped by exact string if present and never required: the trigger
    function's `role` is the sb12-cognito-triggers role ARN (main's base gate reads every `role`
    value as a name), and aws_lambda_permission has no name or tags (this gate checks it
    instead). The BORD-1110 base gate reports neither. A crashed or otherwise unrecognised base
    run fails the review;
  * the plan is complete and made with Terraform 1.11.4. Drift is allowed only in the benign
    refresh mirrors of unchanged resources (the review_worker_plan.py table), never on a
    Cognito address;
  * --mode create (the first apply): exactly the ten Cognito addresses are created, plus the
    SES identity with --allow-ses-identity. The `cognito` output is added, and every other
    resource and output is a no-op. --mode noop (a re-plan after apply): everything is a no-op;
  * no aws_cognito_* type other than the pool and the client appears (no domain, identity
    provider or identity pool), and nothing references the sb2-staging pool;
  * ADR impl/adr/auth.md 3.2 holds for the pool: Essentials tier, deletion protection,
    immutable custom:uid (String, 36 characters), case-insensitive email usernames, a changed
    email verified before it takes effect, codes, recovery by verified email only, MFA and
    threat protection off, the four triggers and pre token generation V2_0 on
    sb12-cognito-triggers only, and COGNITO_DEFAULT email unless --allow-developer-email;
  * it holds for the client: confidential, exactly USER_PASSWORD_AUTH + REFRESH_TOKEN_AUTH,
    existence errors ENABLED, token revocation on, no OAuth, tokens 15 min / 15 min / 30 days,
    and the ADR's read and write attributes;
  * the function is nodejs22.x, arm64, 256 MB, 5 s, with no reserved concurrency. Its role is
    sb12-cognito-triggers and its logs go to /sb12/lambda/cognito-triggers. Its package hash
    is the committed pin: source_code_hash is var.cognito_triggers_zip_sha256_base64 at its
    default (never overridden), so no plan reads the zip. The pin equals --expect-zip-sha256.
    With --zip FILE (run right before apply), FILE's sha256 must equal the pin and the plan's
    source_code_hash. The package is the apps/cognito-triggers build output unless
    --allow-other-zip-path is given. Its env is SB_IDENTITY_ENDPOINT, SB_IDENTITY_SECRET_ARN
    and SITE_URL;
  * Cognito may invoke the function only for this account and the pool's ARN;
  * the trigger role trusts lambda.amazonaws.com and may write its logs and read
    sb12/cognito/identity, nothing else;
  * the admin role trusts switchbord-app Production only, and may call the four Admin*
    actions on the pool only.
Values known only after apply (the pool, secret and client ARNs and ids) are checked through
their configuration references in create mode, and by value in noop mode.
Sensitive values are never printed. `terraform show -json` prints them in plain text (after
apply, the client secret is in every plan of this root), so every value at a sensitive path
(after_sensitive, before_sensitive, sensitive_values, sensitive variables) is masked before the
checks and redacted from stdout, stderr and the summary, the base gate's findings included.

Usage: python3 review_cognito_plan.py PLAN.json --expect-zip-sha256 HEX [--mode create|noop]
           [--zip FILE] [--allow-other-zip-path] [--allow-ses-identity] [--allow-developer-email]
           [--summary-out FILE]
Tests: python3 infra/aws/scripts/test_review_cognito_plan.py

BORD-1138: --mode targeted-create takes a local saved .tfplan (not JSON), requires
the exact R1 target set and result, and binds --zip to the plan filename. See COGNITO-R1.md.
"""

import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys

ACCOUNT = "311011099108"
REGION = "eu-south-1"
TERRAFORM_VERSION = "1.11.4"

POOL = "aws_cognito_user_pool.users"
CLIENT = "aws_cognito_user_pool_client.app"
FUNCTION = "aws_lambda_function.cognito_triggers"
PERMISSION = "aws_lambda_permission.cognito_triggers"
LOG_GROUP = "aws_cloudwatch_log_group.cognito_triggers"
SECRET = "aws_secretsmanager_secret.cognito_identity"
TRIGGERS_ROLE = "aws_iam_role.cognito_triggers"
TRIGGERS_POLICY = "aws_iam_role_policy.cognito_triggers"
ADMIN_ROLE = "aws_iam_role.vercel_cognito_admin"
ADMIN_POLICY = "aws_iam_role_policy.vercel_cognito_admin"
SES_TARGET = "aws_sesv2_email_identity.cognito"
SES_IDENTITY = f"{SES_TARGET}[0]"
TRIGGERS_DOC = "data.aws_iam_policy_document.cognito_triggers"
ADMIN_DOC = "data.aws_iam_policy_document.vercel_cognito_admin"
COGNITO_ADDRESSES = {POOL, CLIENT, FUNCTION, PERMISSION, LOG_GROUP, SECRET, TRIGGERS_ROLE, TRIGGERS_POLICY, ADMIN_ROLE, ADMIN_POLICY}
NEW_OUTPUTS = {"cognito"}
ALLOWED_COGNITO_TYPES = {"aws_cognito_user_pool", "aws_cognito_user_pool_client"}
FORBIDDEN_STRINGS = ("sb2-staging", "eu-south-1_nwYCnsNm4")  # the cancelled 2.0 pool: never touch or reference

FUNCTION_NAME = "sb12-cognito-triggers"
FUNCTION_ARN = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:{FUNCTION_NAME}"
TRIGGERS_ROLE_ARN = f"arn:aws:iam::{ACCOUNT}:role/{FUNCTION_NAME}"
LOG_GROUP_NAME = "/sb12/lambda/cognito-triggers"
LOG_STREAMS_ARN = f"arn:aws:logs:{REGION}:{ACCOUNT}:log-group:{LOG_GROUP_NAME}:log-stream:*"
SECRET_NAME = "sb12/cognito/identity"
ADMIN_ROLE_NAME = "sb12-vercel-cognito-admin"
DEFAULT_ZIP_PATH = "../../../apps/cognito-triggers/dist/cognito-triggers.zip"
PIN_VARIABLE = "cognito_triggers_zip_sha256_base64"  # committed package hash; plans read no file
B64_SHA256_RE = re.compile(r"^[A-Za-z0-9+/]{43}=$")
SENSITIVE = "<sensitive>"
SECRET_ARN_RE = re.compile(rf"^arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:sb12/cognito/identity-[A-Za-z0-9]{{6}}$")
POOL_ID_RE = re.compile(rf"^{REGION}_[A-Za-z0-9]+$")
POOL_ARN_RE = re.compile(rf"^arn:aws:cognito-idp:{REGION}:{ACCOUNT}:userpool/{REGION}_[A-Za-z0-9]+$")
SES_ARN_RE = re.compile(rf"^arn:aws:ses:{REGION}:{ACCOUNT}:identity/[A-Za-z0-9.@_+-]+$")
HOST = r"[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+"
ORIGIN_RE = re.compile(rf"^https://{HOST}$")
ENDPOINT_RE = re.compile(rf"^https://{HOST}/api/internal/cognito/identity$")

# Reported by main's review_plan.py. The BORD-1110 version checks the role name inside the ARN
# and treats aws_lambda_permission as an unnamed child, so it reports neither. Dropped only if present.
EXPECTED_BASE_FINDINGS = {
    f"{FUNCTION}: name '{TRIGGERS_ROLE_ARN}' lacks the sb12 prefix",
    f"{PERMISSION}: no sb12 name, bucket, identifier or Name tag known at plan time",
}
AUTH_FLOWS = ["ALLOW_REFRESH_TOKEN_AUTH", "ALLOW_USER_PASSWORD_AUTH"]
READ_ATTRIBUTES = ["custom:uid", "email", "email_verified", "family_name", "given_name", "name"]
WRITE_ATTRIBUTES = ["custom:uid", "email", "family_name", "given_name", "name"]
TOKEN_VALIDITY = {"access_token_validity": 15, "id_token_validity": 15, "refresh_token_validity": 30}
TOKEN_UNITS = {"access_token": "minutes", "id_token": "minutes", "refresh_token": "days"}
TRIGGERS = ("user_migration", "pre_sign_up", "post_confirmation", "custom_message")
UNUSED_TRIGGERS = ("pre_authentication", "post_authentication", "define_auth_challenge", "create_auth_challenge",
                   "verify_auth_challenge_response", "kms_key_id", "custom_email_sender", "custom_sms_sender")
ENV_NAMES = ["SB_IDENTITY_ENDPOINT", "SB_IDENTITY_SECRET_ARN", "SITE_URL"]
ENV_REFERENCES = {"var.cognito_identity_endpoint", "var.cognito_site_url", f"{SECRET}.arn", SECRET}
VERCEL_OIDC_HOST = "oidc.vercel.com/switchbord"
LAMBDA_TRUST = {"Effect": "Allow", "Action": "sts:AssumeRole", "Principal": {"Service": "lambda.amazonaws.com"},
                "Condition": {"StringEquals": {"aws:SourceAccount": ACCOUNT}}}
ADMIN_TRUST = {"Effect": "Allow", "Action": "sts:AssumeRoleWithWebIdentity",
               "Principal": {"Federated": f"arn:aws:iam::{ACCOUNT}:oidc-provider/{VERCEL_OIDC_HOST}"},
               "Condition": {"StringEquals": {f"{VERCEL_OIDC_HOST}:aud": "https://vercel.com/switchbord",
                                              f"{VERCEL_OIDC_HOST}:sub": "owner:switchbord:project:switchbord-app:environment:production"}}}
SECRET_LABEL = "<sb12/cognito/identity ARN>"
POOL_LABEL = "<sb12-users ARN>"
REFERENCE_LABELS = {f"{SECRET}.arn": SECRET_LABEL, f"{POOL}.arn": POOL_LABEL}
TRIGGERS_STATEMENTS = [
    ["ReadIdentitySecret", "Allow", ["secretsmanager:GetSecretValue"], [SECRET_LABEL]],
    ["WriteTriggerLogs", "Allow", ["logs:CreateLogStream", "logs:PutLogEvents"], [LOG_STREAMS_ARN]],
]
ADMIN_ACTIONS = ["cognito-idp:AdminDeleteUser", "cognito-idp:AdminGetUser", "cognito-idp:AdminSetUserPassword",
                 "cognito-idp:AdminUserGlobalSignOut"]
ADMIN_STATEMENTS = [["AdminOnSb12Users", "Allow", ADMIN_ACTIONS, [POOL_LABEL]]]
# Same table as review_worker_plan.py: computed mirrors that a refresh fills on unchanged resources.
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
    """The single nested block of a list attribute, or {}."""
    return value[0] if isinstance(value, list) and value and isinstance(value[0], dict) else {}


def same_modulo_empty(left, right) -> bool:
    """Equal, treating None, [], {} and "" as the same empty value at any depth."""
    empty = (None, [], {}, "")
    if left in empty and right in empty:
        return True
    if isinstance(left, dict) and isinstance(right, dict):
        return all(same_modulo_empty(left.get(k), right.get(k)) for k in set(left) | set(right))
    if isinstance(left, list) and isinstance(right, list) and len(left) == len(right):
        return all(same_modulo_empty(a, b) for a, b in zip(left, right))
    return left == right


def b64_sha256_hex(value):
    """Hex form of a base64 sha256 (43 characters and "="), or None."""
    if not isinstance(value, str) or not B64_SHA256_RE.match(value):
        return None
    return base64.b64decode(value).hex()


def mask(value, flags):
    """`value` with every leaf that `flags` (an after_sensitive / sensitive_values shape) marks replaced by SENSITIVE."""
    if flags is True:
        return SENSITIVE
    if isinstance(flags, dict) and isinstance(value, dict):
        return {k: mask(v, flags.get(k)) for k, v in value.items()}
    if isinstance(flags, list) and isinstance(value, list):
        return [mask(v, flags[i] if i < len(flags) else None) for i, v in enumerate(value)]
    return value


def sensitive_leaves(value, flags, out):
    """Add the text of every leaf of `value` that `flags` marks sensitive to `out`."""
    if flags is True:
        items = list(value.values()) if isinstance(value, dict) else value
        if isinstance(items, list):
            for item in items:
                sensitive_leaves(item, True, out)
        elif items is not None and not isinstance(items, bool) and str(items):
            out.add(str(items))
    elif isinstance(flags, dict) and isinstance(value, dict):
        for key, flag in flags.items():
            sensitive_leaves(value.get(key), flag, out)
    elif isinstance(flags, list) and isinstance(value, list):
        for item, flag in zip(value, flags):
            sensitive_leaves(item, flag, out)


def plan_secrets(plan):
    """Text of every value at a sensitive path of the plan JSON: changes, drift, outputs, state, variables."""
    out = set()
    for entry in (plan.get("resource_changes") or []) + (plan.get("resource_drift") or []) + list((plan.get("output_changes") or {}).values()):
        change = entry.get("change", entry) if isinstance(entry, dict) else {}
        for side in ("before", "after"):
            sensitive_leaves(change.get(side), change.get(f"{side}_sensitive"), out)

    def module(node):
        for resource in node.get("resources") or []:
            sensitive_leaves(resource.get("values"), resource.get("sensitive_values"), out)
        for child in node.get("child_modules") or []:
            module(child)

    for key in ("prior_state", "planned_values"):
        values = plan.get(key) or {}
        values = values.get("values", values)  # prior_state wraps its values object
        module(values.get("root_module") or {})
        for output in (values.get("outputs") or {}).values():
            if output.get("sensitive"):
                sensitive_leaves(output.get("value"), True, out)
    declared = plan.get("configuration", {}).get("root_module", {}).get("variables", {})
    for name, variable in (plan.get("variables") or {}).items():
        if (declared.get(name) or {}).get("sensitive"):
            sensitive_leaves((variable or {}).get("value"), True, out)
    return out


def mask_plan(plan):
    """Mask, in place, every sensitive value that the checks read."""
    for entry in (plan.get("resource_changes") or []) + (plan.get("resource_drift") or []):
        change = entry.get("change") or {}
        for side in ("before", "after"):
            change[side] = mask(change.get(side), change.get(f"{side}_sensitive"))
    declared = plan.get("configuration", {}).get("root_module", {}).get("variables", {})
    for name, variable in (plan.get("variables") or {}).items():
        if (declared.get(name) or {}).get("sensitive") and isinstance(variable, dict):
            variable["value"] = SENSITIVE


def redact(text, secrets):
    for secret in sorted(secrets, key=len, reverse=True):
        for form in (secret, json.dumps(secret)[1:-1]):
            text = text.replace(form, SENSITIVE)
    return text


def canonical(value):
    """Order-free form of a policy fragment: lists sorted, one-element lists as their element."""
    if isinstance(value, dict):
        return {k: canonical(v) for k, v in value.items()}
    if isinstance(value, list):
        items = sorted((canonical(v) for v in value), key=lambda v: json.dumps(v, sort_keys=True))
        return items[0] if len(items) == 1 else items
    return value


def one_statement(document):
    """The only statement of a policy JSON without its Sid, or None."""
    try:
        statements = as_list(json.loads(document).get("Statement"))
    except (TypeError, ValueError, AttributeError):
        return None
    if len(statements) != 1 or not isinstance(statements[0], dict):
        return None
    return {k: v for k, v in statements[0].items() if k != "Sid"}


def reference_label(refs):
    for ref, label in REFERENCE_LABELS.items():
        if refs in ({ref}, {ref, ref.rsplit(".", 1)[0]}):
            return label
    return f"<known after apply: {sorted(refs)}>"


def value_label(value, pool_arn):
    if isinstance(value, str) and SECRET_ARN_RE.match(value):
        return SECRET_LABEL
    if isinstance(value, str) and POOL_ARN_RE.match(value) and value == pool_arn:
        return POOL_LABEL
    return value


def statements_from_policy(document, pool_arn):
    try:
        statements = as_list(json.loads(document).get("Statement"))
    except (TypeError, ValueError, AttributeError):
        return None
    out = []
    for s in statements:
        extra = sorted(k for k in s if k not in ("Sid", "Effect", "Action", "Resource"))
        out.append([s.get("Sid"), s.get("Effect"), sorted(map(str, as_list(s.get("Action")))),
                    sorted(str(value_label(r, pool_arn)) for r in as_list(s.get("Resource")))] + ([extra] if extra else []))
    return out


def statements_from_document(doc_change, doc_config):
    """Planned statements of an aws_iam_policy_document read during apply. Unknown resources are
    labelled by their configuration references."""
    after = doc_change["change"].get("after") or {}
    unknown = doc_change["change"].get("after_unknown") or {}
    if unknown.get("statement") is True:
        return None
    unknown_statements = as_list(unknown.get("statement"))
    config_statements = as_list((doc_config.get("expressions") or {}).get("statement"))
    out = []
    for i, s in enumerate(as_list(after.get("statement"))):
        flags = unknown_statements[i].get("resources") if i < len(unknown_statements) and isinstance(unknown_statements[i], dict) else None
        refs = set((config_statements[i].get("resources") or {}).get("references") or []) if i < len(config_statements) else set()
        resources = []
        for j, resource in enumerate(as_list(s.get("resources"))):
            is_unknown = flags is True or (isinstance(flags, list) and j < len(flags) and flags[j] is True)
            resources.append(reference_label(refs) if is_unknown else str(resource))
        extra = sorted(k for k in ("condition", "not_actions", "not_principals", "not_resources", "principals") if s.get(k))
        out.append([s.get("sid"), s.get("effect"), sorted(map(str, as_list(s.get("actions")))), sorted(resources)]
                   + ([extra] if extra else []))
    return out


def main(argv=None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("plan_json", metavar="PLAN", help="Plan JSON, or a local saved .tfplan for targeted-create")
    parser.add_argument("--mode", choices=("create", "noop", "targeted-create"), default="create")
    parser.add_argument("--expect-zip-sha256", required=True, type=str.lower, help="sha256 (hex) of the trigger zip")
    parser.add_argument("--zip", help="The trigger zip that apply uploads: its sha256 must equal the pin and the plan's "
                        "source_code_hash. Run with it right before apply.")
    parser.add_argument("--allow-other-zip-path", action="store_true",
                        help="Accept a package outside apps/cognito-triggers/dist (provisional plans only).")
    parser.add_argument("--allow-ses-identity", action="store_true", help="Accept the optional SES domain identity.")
    parser.add_argument("--allow-developer-email", action="store_true", help="Accept DEVELOPER email through SES.")
    parser.add_argument("--summary-out")
    args = parser.parse_args(argv)
    if not re.fullmatch(r"[0-9a-f]{64}", args.expect_zip_sha256):
        parser.error("--expect-zip-sha256 must be 64 hex characters")

    if args.mode == "targeted-create":
        from review_cognito_r1 import R1PlanError, targeted_review

        try:
            return targeted_review(args, review)
        except R1PlanError as error:
            print(f"PROBLEM: {error}", file=sys.stderr)
            return 1
    with open(args.plan_json) as handle:
        raw = handle.read()
    return review(args, raw, json.loads(raw))


def review(args, raw, plan, *, targeted=False):
    secrets = plan_secrets(plan)  # redacted from every line this gate prints
    mask_plan(plan)
    problems: list[str] = []
    deferred: list[str] = []

    def expect(ok, message):
        if not ok:
            problems.append(message)

    # 1. Base gate. Only a clean run counts: exit 0 with verdict PASS and an empty stderr, or
    # exit 1 with verdict FAIL and only PROBLEM lines on stderr.
    here = os.path.dirname(os.path.abspath(__file__))
    base = subprocess.run([sys.executable, os.path.join(here, "review_plan.py"), args.plan_json, "--allow-noop"],
                          capture_output=True, text=True)
    stderr_lines = [line for line in base.stderr.splitlines() if line.strip()]
    try:
        base_verdict = json.loads(base.stdout.splitlines()[0]).get("verdict")
    except (IndexError, ValueError, AttributeError):
        base_verdict = None
    ran_cleanly = (base.returncode == 0 and base_verdict == "PASS" and not stderr_lines) or (
        base.returncode == 1 and base_verdict == "FAIL" and bool(stderr_lines)
        and all(line.startswith("PROBLEM: ") for line in stderr_lines)
    )
    if not ran_cleanly:
        problems.append(f"base gate did not run cleanly (exit {base.returncode}, verdict {base_verdict!r})")
    base_problems = [line[len("PROBLEM: "):] for line in stderr_lines if line.startswith("PROBLEM: ")]
    dropped = sorted(p for p in base_problems if p in EXPECTED_BASE_FINDINGS)  # if present; never required
    problems += [f"base gate: {p}" for p in base_problems if p not in EXPECTED_BASE_FINDINGS]

    # 2. Plan-level facts.
    managed = [c for c in plan.get("resource_changes", []) if c.get("mode") == "managed"]
    actions = {c["address"]: c["change"]["actions"] for c in managed}
    after = {c["address"]: c["change"].get("after") or {} for c in managed}
    unknown = {c["address"]: c["change"].get("after_unknown") or {} for c in managed}
    reads = {c["address"]: c for c in plan.get("resource_changes", []) if c.get("mode") == "data"}
    config = {r.get("address"): r for r in plan.get("configuration", {}).get("root_module", {}).get("resources", [])}
    outputs = plan.get("output_changes", {})
    variables = {k: (v or {}).get("value") for k, v in plan.get("variables", {}).items()}
    declared_variables = plan.get("configuration", {}).get("root_module", {}).get("variables", {})
    has_changes = any(a != ["no-op"] for a in actions.values()) or any(o.get("actions") != ["no-op"] for o in outputs.values())
    if not targeted and (plan.get("errored") or plan.get("complete") is False or (has_changes and plan.get("applyable") is False)):
        problems.append("plan errored, is incomplete, or is not applyable")
    expect(plan.get("terraform_version") == TERRAFORM_VERSION,
           f"terraform_version {plan.get('terraform_version')!r}, expected {TERRAFORM_VERSION}")
    for text in FORBIDDEN_STRINGS:
        expect(text not in raw, f"plan references {text!r} (the sb2-staging pool must not be touched or referenced)")

    def refs(address, *path):
        node = (config.get(address) or {}).get("expressions") or {}
        for key in path:
            if isinstance(key, int):
                node = node[key] if isinstance(node, list) and len(node) > key else {}
            else:
                node = node.get(key, {}) if isinstance(node, dict) else {}
        return set(node.get("references") or []) if isinstance(node, dict) else set()

    # 3. Allowlist of actions, types and outputs.
    cognito = COGNITO_ADDRESSES | ({SES_IDENTITY} & set(actions))
    for address, act in actions.items():
        rtype = address.split("[")[0].split(".")[0]
        if rtype.startswith("aws_cognito_") and rtype not in ALLOWED_COGNITO_TYPES:
            problems.append(f"{address}: resource type {rtype} is not allowed (no domain, identity provider or identity pool)")
        if address in cognito:
            allowed = [["no-op"]] if args.mode == "noop" else [["create"]] + ([["no-op"]] if address == SES_IDENTITY else [])
            if act not in allowed:
                problems.append(f"{address}: {act} not allowed in {args.mode} mode")
        elif act != ["no-op"]:
            problems.append(f"{address}: {act} on a resource outside the cognito allowlist")
    missing = COGNITO_ADDRESSES - set(actions)
    if missing:
        problems.append(f"cognito resources absent from the plan: {sorted(missing)}")
    for name, change in outputs.items():
        allowed = [["create"]] if name in NEW_OUTPUTS and args.mode == "create" else [["no-op"]]
        if change.get("actions") not in allowed:
            problems.append(f"output {name}: {change.get('actions')} not allowed in {args.mode} mode")
    if not NEW_OUTPUTS <= set(outputs):
        problems.append("output cognito is not added" if args.mode == "create" else "output cognito is missing")

    # 4. Drift: benign refresh mirrors only, on unchanged non-Cognito resources only.
    relevant = {(r["resource"], r["attribute"][0]) for r in plan.get("relevant_attributes", []) if r.get("attribute")}
    drift_summary = {}
    for drift in plan.get("resource_drift", []):
        address, change = drift["address"], drift.get("change") or {}
        before, after_state = change.get("before") or {}, change.get("after") or {}
        changed = sorted(k for k in set(before) | set(after_state) if not same_modulo_empty(before.get(k), after_state.get(k)))
        if not changed:
            continue
        drift_summary[address] = changed
        benign = set() if address in cognito else BENIGN_DRIFT.get(drift.get("type"), set())
        if actions.get(address) != ["no-op"]:
            problems.append(f"drift on {address}, which this plan also changes")
        for attribute in changed:
            if attribute not in benign or (address, attribute) in relevant:
                problems.append(f"drift outside Terraform: {address}.{attribute}")

    # 5. Variables: optional email features stay off without their flags.
    if not args.allow_ses_identity:
        expect(not variables.get("cognito_ses_identity_domain"), "variable cognito_ses_identity_domain is set; that needs --allow-ses-identity")
    if not args.allow_developer_email:
        expect(not variables.get("cognito_ses_identity_arn") and not variables.get("cognito_email_from"),
               "variables cognito_ses_identity_arn / cognito_email_from are set; that needs --allow-developer-email")

    # 6. User pool (ADR 3.2).
    pool, pool_unknown = after.get(POOL, {}), unknown.get(POOL, {})
    pool_arn = pool.get("arn") if pool_unknown.get("arn") is not True else None
    expect(pool.get("name") == "sb12-users", f"pool name {pool.get('name')!r}, expected 'sb12-users'")
    expect(pool.get("user_pool_tier") == "ESSENTIALS", f"user_pool_tier {pool.get('user_pool_tier')!r}, expected 'ESSENTIALS'")
    expect(pool.get("deletion_protection") == "ACTIVE", f"deletion_protection {pool.get('deletion_protection')!r}, expected 'ACTIVE'")
    expect(pool.get("mfa_configuration") == "OFF", f"mfa_configuration {pool.get('mfa_configuration')!r}, expected 'OFF'")
    expect(as_list(pool.get("username_attributes")) == ["email"] and not pool.get("alias_attributes"),
           "username_attributes must be ['email'] with no alias_attributes")
    expect(first(pool.get("username_configuration")).get("case_sensitive") is False, "usernames must be case-insensitive")
    expect(as_list(pool.get("auto_verified_attributes")) == ["email"], "auto_verified_attributes must be ['email']")
    expect(as_list(first(pool.get("user_attribute_update_settings")).get("attributes_require_verification_before_update")) == ["email"],
           "a changed email must be verified before it takes effect (attributes_require_verification_before_update = ['email'])")
    mechanisms = as_list(first(pool.get("account_recovery_setting")).get("recovery_mechanism"))
    expect([m.get("name") for m in mechanisms if isinstance(m, dict)] == ["verified_email"], "account recovery must be verified_email only")
    expect(first(pool.get("admin_create_user_config")).get("allow_admin_create_user_only") is False,
           "self sign-up must stay enabled (allow_admin_create_user_only = false)")
    expect(first(pool.get("verification_message_template")).get("default_email_option") == "CONFIRM_WITH_CODE",
           "verification must use codes (CONFIRM_WITH_CODE)")
    expect((first(pool.get("password_policy")).get("minimum_length") or 0) >= 8, "password minimum_length must be at least 8")
    expect(first(pool.get("user_pool_add_ons")).get("advanced_security_mode") in (None, "OFF"),
           "threat protection (user_pool_add_ons) must be off")
    if pool_unknown.get("sign_in_policy") is not True:  # computed at create, known after apply
        factors = as_list(first(pool.get("sign_in_policy")).get("allowed_first_auth_factors"))
        expect(set(factors) <= {"PASSWORD"}, "sign_in_policy first factors must be PASSWORD only")
    if pool_unknown.get("sms_configuration") is not True:
        expect(not pool.get("sms_configuration"), "the pool must not have an SMS configuration")
    schema = as_list(pool.get("schema"))
    expect(len(schema) == 1 and isinstance(schema[0], dict) and schema[0].get("name") == "uid",
           "schema must define exactly one attribute, custom:uid")
    uid = schema[0] if schema and isinstance(schema[0], dict) else {}
    constraints = first(uid.get("string_attribute_constraints"))
    expect(uid.get("mutable") is False, f"custom:uid must be immutable (mutable = false), got {uid.get('mutable')!r}")
    expect(uid.get("attribute_data_type") == "String" and constraints.get("min_length") == "36" and constraints.get("max_length") == "36",
           "custom:uid must be a String of exactly 36 characters")
    expect(uid.get("developer_only_attribute") is False and uid.get("required") is False,
           "custom:uid must be neither developer-only nor required")
    lambda_config = first(pool.get("lambda_config"))
    for key in TRIGGERS:
        expect(lambda_config.get(key) == FUNCTION_ARN, f"lambda_config.{key} is {lambda_config.get(key)!r}, expected {FUNCTION_ARN}")
    expect(as_list(lambda_config.get("pre_token_generation_config")) == [{"lambda_arn": FUNCTION_ARN, "lambda_version": "V2_0"}],
           "pre_token_generation_config must be V2_0 on sb12-cognito-triggers")
    if first(pool_unknown.get("lambda_config")).get("pre_token_generation") is not True:
        legacy = lambda_config.get("pre_token_generation")
        expect(legacy in (None, "", FUNCTION_ARN), f"lambda_config.pre_token_generation is {legacy!r}, expected {FUNCTION_ARN}")
    for key in UNUSED_TRIGGERS:
        expect(lambda_config.get(key) in (None, "", []), f"lambda_config.{key} must be unset")
    email = first(pool.get("email_configuration"))
    sending = email.get("email_sending_account")
    if sending == "COGNITO_DEFAULT":
        expect(not email.get("source_arn") and not email.get("from_email_address"), "COGNITO_DEFAULT must not set source_arn or from_email_address")
    elif sending == "DEVELOPER" and args.allow_developer_email:
        expect(bool(SES_ARN_RE.match(email.get("source_arn") or "")) and bool(email.get("from_email_address")),
               "DEVELOPER email needs an SES identity ARN in eu-south-1 of this account and a from address")
    elif sending == "DEVELOPER":
        problems.append("email_sending_account 'DEVELOPER' needs --allow-developer-email")
    else:
        problems.append(f"email_sending_account {sending!r}, expected 'COGNITO_DEFAULT'")

    # 7. App client. Never print client_secret (a no-op plan carries it in plain text).
    client, client_unknown = after.get(CLIENT, {}), unknown.get(CLIENT, {})
    expect(client.get("name") == "sb12-app", f"client name {client.get('name')!r}, expected 'sb12-app'")
    expect(client.get("generate_secret") is True, "the app client must be confidential (generate_secret = true)")
    flows = sorted(map(str, as_list(client.get("explicit_auth_flows"))))
    expect(flows == AUTH_FLOWS, f"explicit_auth_flows {flows}, expected exactly {AUTH_FLOWS}")
    expect(client.get("prevent_user_existence_errors") == "ENABLED",
           f"prevent_user_existence_errors {client.get('prevent_user_existence_errors')!r}, expected 'ENABLED'")
    expect(client.get("enable_token_revocation") is True, "token revocation must be enabled")
    for key in ("allowed_oauth_flows", "allowed_oauth_scopes", "callback_urls", "logout_urls"):
        if client_unknown.get(key) is True:
            problems.append(f"OAuth must be off: {key} is not known at plan time")
        elif client.get(key):
            problems.append(f"OAuth must be off: {key} is {sorted(map(str, as_list(client.get(key))))}")
    if client_unknown.get("allowed_oauth_flows_user_pool_client") is True or client.get("allowed_oauth_flows_user_pool_client") is not False:
        problems.append(f"OAuth must be off: allowed_oauth_flows_user_pool_client is {client.get('allowed_oauth_flows_user_pool_client')!r}")
    if client_unknown.get("default_redirect_uri") is not True and client.get("default_redirect_uri"):
        problems.append("OAuth must be off: default_redirect_uri is set")
    idps = sorted(map(str, as_list(client.get("supported_identity_providers"))))
    expect(client_unknown.get("supported_identity_providers") is not True and set(idps) <= {"COGNITO"},
           f"supported_identity_providers {idps}: COGNITO only (no federation)")
    validity = {k: client.get(k) for k in TOKEN_VALIDITY}
    units = {k: first(client.get("token_validity_units")).get(k) for k in TOKEN_UNITS}
    expect(validity == TOKEN_VALIDITY and units == TOKEN_UNITS,
           f"token validity {validity} {units}, expected access 15 minutes, ID 15 minutes, refresh 30 days")
    for key, wanted in (("read_attributes", READ_ATTRIBUTES), ("write_attributes", WRITE_ATTRIBUTES)):
        got = sorted(map(str, as_list(client.get(key))))
        expect(got == wanted, f"{key} {got}, expected {wanted}")
    if client_unknown.get("user_pool_id") is True:
        expect(refs(CLIENT, "user_pool_id") == {f"{POOL}.id", POOL}, "user_pool_id does not reference aws_cognito_user_pool.users")
        deferred.append(f"{CLIENT}.user_pool_id")
    else:
        pool_id = client.get("user_pool_id")
        expect(bool(POOL_ID_RE.match(pool_id or "")) and pool_id == pool.get("id"), f"user_pool_id {pool_id!r} is not the sb12-users pool")

    # 8. Trigger function, its invoke permission, log group and secret container.
    function, function_unknown = after.get(FUNCTION, {}), unknown.get(FUNCTION, {})
    for key, wanted in (("function_name", FUNCTION_NAME), ("role", TRIGGERS_ROLE_ARN), ("package_type", "Zip"),
                        ("runtime", "nodejs22.x"), ("architectures", ["arm64"]), ("handler", "index.handler"),
                        ("memory_size", 256), ("timeout", 5)):
        expect(function.get(key) == wanted, f"function {key} {function.get(key)!r}, expected {wanted!r}")
    expect(function.get("reserved_concurrent_executions") in (None, -1),
           "reserved concurrency must not be set (the lab account has 10 executions in total and cannot reserve any)")
    expect(not any(function.get(k) for k in ("layers", "vpc_config", "image_uri", "file_system_config")),
           "the function must not use layers, a VPC, a container image or a file system")
    # The package hash is the committed pin, so no plan reads the zip (every workstream plans this
    # root). The provider reads `filename` at apply only: --zip re-hashes that file right before.
    zip_sha256 = b64_sha256_hex(function.get("source_code_hash")) if function_unknown.get("source_code_hash") is not True else None
    expect(zip_sha256 == args.expect_zip_sha256, f"source_code_hash is sha256 {zip_sha256}, expected {args.expect_zip_sha256}")
    pin = (declared_variables.get(PIN_VARIABLE) or {}).get("default")
    pin_sha256 = b64_sha256_hex(pin)
    if pin_sha256 is None:
        problems.append(f"the committed pin {PIN_VARIABLE} is missing or is not a base64 sha256")
    else:
        expect(pin_sha256 == args.expect_zip_sha256, f"the committed pin {PIN_VARIABLE} is sha256 {pin_sha256}, expected {args.expect_zip_sha256}")
    expect(pin is not None and variables.get(PIN_VARIABLE) == pin,
           f"variable {PIN_VARIABLE} is overridden (-var or a tfvars file): the package hash must be the committed default")
    expect(refs(FUNCTION, "source_code_hash") == {f"var.{PIN_VARIABLE}"},
           f"source_code_hash must be var.{PIN_VARIABLE} (no plan-time file read)")
    file_sha256 = None
    if args.zip:
        try:
            with open(args.zip, "rb") as handle:
                file_sha256 = hashlib.sha256(handle.read()).hexdigest()
        except OSError as error:
            problems.append(f"--zip {args.zip}: cannot be read ({error.strerror or error})")
        if file_sha256 is not None:
            expect(file_sha256 == pin_sha256 == args.expect_zip_sha256, f"--zip {args.zip}: sha256 {file_sha256}, expected the pin {pin_sha256}")
            expect(file_sha256 == zip_sha256, f"--zip {args.zip}: sha256 {file_sha256}, but the plan's source_code_hash is sha256 {zip_sha256}")
    filename = function.get("filename")
    expect(isinstance(filename, str) and filename.endswith(".zip"), f"filename {filename!r} is not a .zip package")
    if not args.allow_other_zip_path:
        expect(filename == DEFAULT_ZIP_PATH, f"filename {filename!r} is not the apps/cognito-triggers build output "
               f"({DEFAULT_ZIP_PATH}); --allow-other-zip-path is for provisional plans only")
    logging = first(function.get("logging_config"))
    expect(logging.get("log_group") == LOG_GROUP_NAME and logging.get("log_format") == "Text",
           "logs must go to /sb12/lambda/cognito-triggers (Text)")
    if first(function_unknown.get("environment")).get("variables") is True:
        # The secret ARN is known after apply only, so the whole map is. Check what it is built from.
        env_refs = refs(FUNCTION, "environment", 0, "variables")
        expect(env_refs == ENV_REFERENCES, f"function environment references {sorted(env_refs)}, expected {sorted(ENV_REFERENCES)}")
        endpoint, site = variables.get("cognito_identity_endpoint"), variables.get("cognito_site_url")
        expect(bool(ENDPOINT_RE.match(endpoint or "")), f"variable cognito_identity_endpoint {endpoint!r} is not https://<host>/api/internal/cognito/identity")
        expect(bool(ORIGIN_RE.match(site or "")), f"variable cognito_site_url {site!r} is not an https origin")
        deferred.append(f"{FUNCTION}.environment (SB_IDENTITY_SECRET_ARN)")
    else:
        env = first(function.get("environment")).get("variables") or {}
        expect(sorted(env) == ENV_NAMES, f"function environment names {sorted(env)}, expected {ENV_NAMES}")
        expect(bool(ENDPOINT_RE.match(env.get("SB_IDENTITY_ENDPOINT") or "")), "SB_IDENTITY_ENDPOINT is not https://<host>/api/internal/cognito/identity")
        expect(bool(ORIGIN_RE.match(env.get("SITE_URL") or "")), "SITE_URL is not an https origin")
        expect(bool(SECRET_ARN_RE.match(env.get("SB_IDENTITY_SECRET_ARN") or "")), "SB_IDENTITY_SECRET_ARN is not the sb12/cognito/identity secret")

    permission, permission_unknown = after.get(PERMISSION, {}), unknown.get(PERMISSION, {})
    for key, wanted in (("action", "lambda:InvokeFunction"), ("principal", "cognito-idp.amazonaws.com"),
                        ("function_name", FUNCTION_NAME), ("source_account", ACCOUNT)):
        expect(permission.get(key) == wanted, f"invoke permission {key} {permission.get(key)!r}, expected {wanted!r}")
    expect(not any(permission.get(k) for k in ("qualifier", "event_source_token", "principal_org_id")),
           "invoke permission must not set qualifier, event_source_token or principal_org_id")
    if permission_unknown.get("source_arn") is True:
        expect(refs(PERMISSION, "source_arn") == {f"{POOL}.arn", POOL}, "invoke permission source_arn does not reference aws_cognito_user_pool.users.arn")
        deferred.append(f"{PERMISSION}.source_arn")
    else:
        source_arn = permission.get("source_arn")
        expect(bool(POOL_ARN_RE.match(source_arn or "")) and source_arn == pool_arn, f"invoke permission source_arn {source_arn!r} is not the sb12-users pool ARN")

    log_group = after.get(LOG_GROUP, {})
    expect(log_group.get("name") == LOG_GROUP_NAME, f"log group name {log_group.get('name')!r}, expected {LOG_GROUP_NAME!r}")
    expect(log_group.get("retention_in_days") == 30, f"log group retention_in_days {log_group.get('retention_in_days')!r}, expected 30")
    secret = after.get(SECRET, {})
    expect(secret.get("name") == SECRET_NAME, f"secret name {secret.get('name')!r}, expected {SECRET_NAME!r}")

    # 9. IAM: trust policies are known at plan time; permission policies are checked through
    # their planned statements (known values or configuration references).
    def policy_statements(address, doc_address):
        if unknown.get(address, {}).get("policy") is not True and isinstance(after.get(address, {}).get("policy"), str):
            return statements_from_policy(after[address]["policy"], pool_arn)
        if doc_address in reads:
            deferred.append(f"{address}.policy")
            return statements_from_document(reads[doc_address], config.get(doc_address) or {})
        return None

    def sort_statements(statements):
        return sorted(statements or [], key=lambda s: json.dumps(s, sort_keys=True))

    role = after.get(TRIGGERS_ROLE, {})
    expect(role.get("name") == FUNCTION_NAME, f"trigger role name {role.get('name')!r}, expected {FUNCTION_NAME!r}")
    trust = one_statement(role.get("assume_role_policy"))
    expect(trust is not None and canonical(trust) == canonical(LAMBDA_TRUST),
           f"trigger role trust must be exactly sts:AssumeRole by lambda.amazonaws.com with aws:SourceAccount = {ACCOUNT}")
    role_policy = after.get(TRIGGERS_POLICY, {})
    expect(role_policy.get("name") == FUNCTION_NAME and role_policy.get("role") == FUNCTION_NAME,
           "trigger role policy must be sb12-cognito-triggers on the sb12-cognito-triggers role")
    statements = policy_statements(TRIGGERS_POLICY, TRIGGERS_DOC)
    expect(statements is not None and sort_statements(statements) == TRIGGERS_STATEMENTS,
           f"trigger role policy statements {sort_statements(statements)}, expected {TRIGGERS_STATEMENTS}")

    admin = after.get(ADMIN_ROLE, {})
    expect(admin.get("name") == ADMIN_ROLE_NAME, f"admin role name {admin.get('name')!r}, expected {ADMIN_ROLE_NAME!r}")
    expect((admin.get("max_session_duration") or 0) <= 3600, "admin role max_session_duration must be at most 3600 s")
    trust = one_statement(admin.get("assume_role_policy"))
    expect(trust is not None and canonical(trust) == canonical(ADMIN_TRUST),
           "admin role trust must allow only switchbord-app Production through the Vercel OIDC provider (StringEquals aud and sub)")
    admin_policy = after.get(ADMIN_POLICY, {})
    expect(admin_policy.get("name") == ADMIN_ROLE_NAME and admin_policy.get("role") == ADMIN_ROLE_NAME,
           "admin role policy must be sb12-vercel-cognito-admin on the sb12-vercel-cognito-admin role")
    statements = policy_statements(ADMIN_POLICY, ADMIN_DOC)
    expect(statements is not None and sort_statements(statements) == ADMIN_STATEMENTS,
           f"admin role policy statements {sort_statements(statements)}, expected {ADMIN_STATEMENTS}")

    # 10. Optional SES identity.
    if SES_IDENTITY in actions:
        expect(args.allow_ses_identity, f"{SES_IDENTITY}: an SES identity needs --allow-ses-identity")
        identity = after.get(SES_IDENTITY, {}).get("email_identity")
        expect(identity == variables.get("cognito_ses_identity_domain"), f"SES identity {identity!r} is not cognito_ses_identity_domain")

    summary = {
        "mode": args.mode,
        "terraform_version": plan.get("terraform_version"),
        "zip": {"filename": filename, "sha256": zip_sha256, "expected_sha256": args.expect_zip_sha256, "pin_sha256": pin_sha256,
                "file": args.zip, "file_sha256": file_sha256,
                # Whether --zip is the file that apply uploads (filename, relative to infra/aws/foundation).
                "file_is_plan_filename": bool(args.zip and isinstance(filename, str) and os.path.realpath(args.zip)
                                              == os.path.realpath(os.path.join(here, "..", "foundation", filename)))},
        "variables": {k: v for k, v in sorted(variables.items()) if k.startswith("cognito_")},
        "cognito_actions": {a: actions.get(a) for a in sorted(cognito)},
        "other_actions": sorted({"+".join(v) for a, v in actions.items() if a not in cognito}),
        "data_reads": sorted(reads),
        "output_actions": {k: v.get("actions") for k, v in sorted(outputs.items())},
        "drift": drift_summary,
        "base_gate_exit": base.returncode,
        "base_gate_stdout": base.stdout.strip().splitlines(),
        "base_findings_dropped": dropped,
        "base_findings_not_reported": sorted(EXPECTED_BASE_FINDINGS - set(base_problems)),
        "sensitive_values_in_plan_json": len(secrets),
        "deferred_to_readback": sorted(set(deferred)),
        "problems": problems,
        "verdict": "PASS" if not problems else "FAIL",
    }
    if targeted:
        return {**summary, "base_gate_failed": not ran_cleanly}
    if args.summary_out:
        with open(args.summary_out, "w") as handle:
            handle.write(redact(json.dumps(summary, indent=2, sort_keys=True), secrets))
    keys = ("mode", "cognito_actions", "other_actions", "zip", "sensitive_values_in_plan_json", "verdict")
    print(redact(json.dumps({k: summary[k] for k in keys}, sort_keys=True), secrets))
    for problem in problems:
        print(redact(f"PROBLEM: {problem}", secrets), file=sys.stderr)
    return 0 if not problems else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        # Error diagnostics can include raw plan values, including credentials.
        print("PROBLEM: could not read or review the saved plan (invalid artifact, local toolchain or output)", file=sys.stderr)
        sys.exit(1)
