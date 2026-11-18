#!/usr/bin/env python3
"""Fail-closed review of a saved sb12 foundation plan.

Reads `terraform show -json PLAN` output and refuses (exit 1) unless:
  * the plan was made against account 311011099108 in eu-south-1;
  * every managed change is allowed by the flags below. By default only pure creates pass:
    no-ops need --allow-noop, in-place updates need --allow-update-address ADDR (one
    address at a time) or --allow-update (any address, used by review_worker_plan.py),
    and the only deletes that can ever pass are the restore host's (--allow-restore-host-delete)
    and the Vercel media access slice's (--allow-vercel-media-delete).
    Replacements never pass. Re-creating the restore host needs --allow-restore-host-create;
  * every resource that carries a name/bucket/identifier/Name tag uses the sb12 prefix
    (AWS-assigned names, such as the VPC default security group's "default", are skipped);
  * no forbidden resource types (NAT, EIP, secret versions, IAM users/keys, budgets,
    Organizations, public RDS), no secret-bearing attributes, no ingress from 0.0.0.0/0 or
    ::/0, and managed-policy attachments only from ALLOWED_POLICY_ARNS;
  * every IAM/bucket policy that is known at plan time has no wildcard Allow actions and
    uses Resource "*" only for ecr:GetAuthorizationToken. An empty policy ("" or "{}", as the
    provider stores "no resource policy") counts as absent. Policies whose JSON is only
    known after apply are listed for the post-apply read-back;
  * web-identity federation is exact (BORD-1109): an OIDC provider must be allowlisted in
    ALLOWED_OIDC_PROVIDERS with allowlisted client ids only, and every trust statement that allows
    sts:AssumeRoleWithWebIdentity must federate an allowlisted provider of this account and pin
    both `<issuer>:aud` (an allowlisted audience) and `<issuer>:sub` (allowlisted subjects only,
    ALLOWED_OIDC_SUBJECTS: Production) with StringEquals. Any other operator on those claims
    (StringLike, ...IfExists, ForAnyValue:...), a `*`/`?` in a value or a `$` (policy variable,
    e.g. `${<issuer>:sub}`, which equals every token's own claim) fails.

Usage: python3 review_plan.py PLAN.json [--summary-out FILE] [--allow-noop]
           [--allow-update | --allow-update-address ADDR ...]
           [--allow-restore-host-delete] [--allow-restore-host-create]
           [--allow-vercel-media-delete]
Tests: python3 infra/aws/scripts/test_review_plan.py
"""

import argparse
import json
import sys
from collections import Counter

EXPECTED_ACCOUNT = "311011099108"
EXPECTED_REGION = "eu-south-1"
NAME_KEYS = (
    "name",
    "bucket",
    "cluster_identifier",
    "identifier",
    "repository",
    "role",
    "final_snapshot_identifier",
    "family",
    "alarm_name",
    "log_group_name",
)
# Names AWS assigns and Terraform only reads back: every VPC default security group is "default".
AWS_ASSIGNED_NAMES = {("aws_default_security_group", "name")}
FORBIDDEN_TYPES = {
    "aws_nat_gateway",
    "aws_eip",
    "aws_secretsmanager_secret_version",
    "aws_iam_user",
    "aws_iam_access_key",
    "aws_iam_user_policy",
    "aws_iam_group",
    "aws_budgets_budget",
    "aws_budgets_budget_action",
    "aws_db_instance",
    "aws_dynamodb_table",
    "aws_s3_bucket_acl",
}
FORBIDDEN_TYPE_PREFIXES = ("aws_organizations_", "aws_account_", "aws_iam_account_")
UNNAMED_CHILD_TYPES = {"aws_route", "aws_route_table_association", "terraform_data"}
POLICY_KEYS = ("policy", "assume_role_policy")
EMPTY_POLICIES = (None, "", "{}")
SECRET_KEYS = ("master_password", "master_password_wo", "secret_string", "secret_binary", "password")
WILDCARD_RESOURCE_ACTIONS = {"ecr:GetAuthorizationToken"}
ALLOWED_POLICY_ARNS = {"arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"}
OPEN_CIDRS = {"0.0.0.0/0", "::/0"}
RESTORE_HOST_ADDRESSES = {
    "aws_instance.restore[0]",
    "aws_iam_instance_profile.restore[0]",
    "aws_iam_role.restore[0]",
    "aws_iam_role_policy.restore[0]",
    "aws_iam_role_policy_attachment.restore_ssm[0]",
}
# Web-identity issuers this root may trust (issuer host/path -> allowed audiences). Vercel team
# issuer of the "switchbord" team (vercel_media_access.tf). Extend in code, through review.
ALLOWED_OIDC_PROVIDERS = {"oidc.vercel.com/switchbord": {"https://vercel.com/switchbord"}}
# Exact subjects each issuer may be trusted for: Production of switchbord-api and switchbord-app
# only (vercel_media_access.tf). Preview, development, custom environments and other projects
# fail the gate. Extend in code, through review, together with the .tf.
ALLOWED_OIDC_SUBJECTS = {
    "oidc.vercel.com/switchbord": {
        "owner:switchbord:project:switchbord-api:environment:production",
        "owner:switchbord:project:switchbord-app:environment:production",
    },
}
OIDC_PROVIDER_ARN_PREFIX = f"arn:aws:iam::{EXPECTED_ACCOUNT}:oidc-provider/"
WEB_IDENTITY_ACTION = "sts:assumerolewithwebidentity"
WILDCARD_CHARS = ("*", "?")
VERCEL_MEDIA_ADDRESSES = {
    "aws_iam_openid_connect_provider.vercel[0]",
    "aws_iam_role.vercel_media[0]",
    "aws_iam_role_policy.vercel_media[0]",
}
# KMS (BORD-1113, kms.tf). In a key policy Resource "*" means "this key" (AWS KMS docs), so it passes
# there and only there. A key policy is the key's whole access list, so every Allow statement must
# name IAM roles of this account (no "*", service, federated or other-account principal, no
# NotPrincipal) and explicit actions (no wildcard at all, not even "kms:Generate*"). The account root
# lets IAM policies grant access, so it may hold administrative actions only: never a cryptographic
# action, nor CreateGrant, PutKeyPolicy or ReplicateKey, which would let it hand those out.
KMS_KEY_POLICY_KEYS = {("aws_kms_key", "policy"), ("aws_kms_key_policy", "policy")}
KMS_CRYPTO_ACTIONS = {
    "kms:decrypt",
    "kms:encrypt",
    "kms:reencryptfrom",
    "kms:reencryptto",
    "kms:generatedatakey",
    "kms:generatedatakeywithoutplaintext",
    "kms:generatedatakeypair",
    "kms:generatedatakeypairwithoutplaintext",
    "kms:generatemac",
    "kms:verifymac",
    "kms:sign",
    "kms:verify",
    "kms:derivesharedsecret",
    "kms:creategrant",
    "kms:putkeypolicy",
    "kms:replicatekey",
}
KMS_ROLE_ARN_PREFIX = f"arn:aws:iam::{EXPECTED_ACCOUNT}:role/"
KMS_ACCOUNT_ROOTS = {EXPECTED_ACCOUNT, f"arn:aws:iam::{EXPECTED_ACCOUNT}:root"}
# aws_kms_alias names are "alias/<name>": the sb12 name rule reads <name>. AWS reserves "alias/aws/".
KMS_ALIAS_PREFIX = "alias/"


def is_sb12(value: str) -> bool:
    return value == "sb12" or value.startswith(("sb12-", "sb12/", "/sb12/"))


def as_list(value):
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def review_policy(address, key, document, problems, key_policy=False):
    """Resource "*" passes only for WILDCARD_RESOURCE_ACTIONS, or in a KMS key policy (key_policy),
    where it means the key itself; review_kms_key_policy then checks that policy's principals."""
    try:
        policy = json.loads(document)
    except (TypeError, json.JSONDecodeError):
        problems.append(f"{address}: {key} is not valid JSON")
        return
    for statement in as_list(policy.get("Statement")):
        sid = statement.get("Sid", "?")
        if "NotAction" in statement or "NotResource" in statement:
            problems.append(f"{address}: {key} statement {sid} uses NotAction/NotResource")
        actions = as_list(statement.get("Action"))
        effect = statement.get("Effect")
        if effect == "Allow":
            for action in actions:
                if action == "*" or action.endswith(":*"):
                    problems.append(f"{address}: {key} statement {sid} allows wildcard action {action}")
            resources = as_list(statement.get("Resource"))
            if "*" in resources and not key_policy and not set(actions) <= WILDCARD_RESOURCE_ACTIONS:
                problems.append(f"{address}: {key} statement {sid} allows Resource '*' for {actions}")
            principal = statement.get("Principal")
            if principal == "*" or (isinstance(principal, dict) and "*" in as_list(principal.get("AWS"))):
                problems.append(f"{address}: {key} statement {sid} allows a public principal")


def review_kms_key_policy(address, key, document, problems):
    """KMS key policy checks on top of review_policy (BORD-1113, see KMS_KEY_POLICY_KEYS)."""
    try:
        policy = json.loads(document)
    except (TypeError, json.JSONDecodeError):
        return  # review_policy already reported the invalid JSON
    for statement in as_list(policy.get("Statement")):
        if statement.get("Effect") != "Allow":
            continue
        sid = statement.get("Sid", "?")
        actions = [str(action) for action in as_list(statement.get("Action"))]
        for action in actions:
            # "*" and "<service>:*" are already reported by review_policy.
            if any(char in action for char in WILDCARD_CHARS) and not (action == "*" or action.endswith(":*")):
                problems.append(f"{address}: {key} statement {sid} allows wildcard action {action}")
        if "NotPrincipal" in statement:
            problems.append(f"{address}: {key} statement {sid} uses NotPrincipal")
        principal = statement.get("Principal")
        if not isinstance(principal, dict) or set(principal) != {"AWS"} or not as_list(principal.get("AWS")):
            problems.append(f"{address}: {key} statement {sid} must name IAM roles of account {EXPECTED_ACCOUNT} (Principal AWS only)")
            continue
        crypto = sorted(action for action in actions if action.lower() in KMS_CRYPTO_ACTIONS)
        for value in as_list(principal.get("AWS")):
            text = str(value)
            if text in KMS_ACCOUNT_ROOTS:
                if crypto:
                    problems.append(f"{address}: {key} statement {sid} gives the account root {crypto}; IAM policies could then grant use of the key")
            elif not text.startswith(KMS_ROLE_ARN_PREFIX) or text == KMS_ROLE_ARN_PREFIX or any(char in text for char in WILDCARD_CHARS):
                problems.append(f"{address}: {key} statement {sid} allows principal {text!r}, not an IAM role of account {EXPECTED_ACCOUNT}")


def kms_alias_name_view(rtype, after):
    """Return `after` with an aws_kms_alias name "alias/<name>" reduced to <name> for the sb12 name rule.
    Other types, "alias/aws/..." (AWS managed keys) and unknown names are returned unchanged."""
    name = after.get("name")
    if rtype != "aws_kms_alias" or not isinstance(name, str) or not name.startswith(KMS_ALIAS_PREFIX):
        return after
    if name.startswith(f"{KMS_ALIAS_PREFIX}aws/"):
        return after
    return {**after, "name": name[len(KMS_ALIAS_PREFIX):]}


def review_web_identity_trust(address, document, problems):
    """Fail web-identity trust statements that do not pin an allowlisted issuer, its audience and
    exact subjects. IAM condition keys are case-insensitive, so keys are compared lower-cased."""
    try:
        policy = json.loads(document)
    except (TypeError, json.JSONDecodeError):
        return  # review_policy already reported the invalid JSON
    for statement in as_list(policy.get("Statement")):
        if statement.get("Effect") != "Allow":
            continue
        sid = statement.get("Sid", "?")
        principal = statement.get("Principal")
        federated = as_list(principal.get("Federated")) if isinstance(principal, dict) else []
        actions = [str(action).lower() for action in as_list(statement.get("Action"))]
        if WEB_IDENTITY_ACTION not in actions and not federated:
            continue
        if not federated:
            problems.append(f"{address}: trust statement {sid} allows web identity without a Federated principal")
            continue
        conditions = {
            str(operator): {str(key).lower(): value for key, value in (block or {}).items()}
            for operator, block in (statement.get("Condition") or {}).items()
        }
        for provider in federated:
            text = str(provider)
            host = text[len(OIDC_PROVIDER_ARN_PREFIX):] if text.startswith(OIDC_PROVIDER_ARN_PREFIX) else None
            if host not in ALLOWED_OIDC_PROVIDERS:
                problems.append(f"{address}: trust statement {sid} federates {provider!r}, not an allowlisted OIDC provider")
                continue
            for claim in ("aud", "sub"):
                key = f"{host}:{claim}".lower()
                for operator, block in conditions.items():
                    if key in block and operator != "StringEquals":
                        problems.append(f"{address}: trust statement {sid} matches {key} with {operator}; only StringEquals is allowed")
                values = as_list(conditions.get("StringEquals", {}).get(key))
                if not values:
                    problems.append(f"{address}: trust statement {sid} does not pin {key} with StringEquals")
                for value in values:
                    if not isinstance(value, str) or not value or any(char in value for char in WILDCARD_CHARS):
                        problems.append(f"{address}: trust statement {sid} has a wildcard or empty value in {key}: {value!r}")
                    elif "$" in value:
                        problems.append(f"{address}: trust statement {sid} uses a policy variable in {key}: {value!r}")
                    elif claim == "aud" and value not in ALLOWED_OIDC_PROVIDERS[host]:
                        problems.append(f"{address}: trust statement {sid} allows audience {value!r}, not allowlisted for {host}")
                    elif claim == "sub" and value not in ALLOWED_OIDC_SUBJECTS.get(host, set()):
                        problems.append(f"{address}: trust statement {sid} allows subject {value!r}, not an allowlisted Production subject for {host}")


def review_oidc_provider(address, after, after_unknown, problems):
    url = after.get("url") if isinstance(after.get("url"), str) else ""
    host = url.removeprefix("https://").rstrip("/")
    if host not in ALLOWED_OIDC_PROVIDERS:
        problems.append(f"{address}: OIDC provider {url!r} is not allowlisted")
        return
    client_ids = as_list(after.get("client_id_list"))
    if after_unknown.get("client_id_list") is True or not client_ids:
        problems.append(f"{address}: OIDC provider client_id_list must be known and non-empty at plan time")
    for client_id in client_ids:
        if client_id not in ALLOWED_OIDC_PROVIDERS[host]:
            problems.append(f"{address}: OIDC client id {client_id!r} is not allowlisted for {host}")


def open_ingress(rtype, after):
    """Return the open CIDRs an ingress rule or inline security-group ingress block admits."""
    found = []
    if rtype == "aws_vpc_security_group_ingress_rule":
        found += [after.get("cidr_ipv4"), after.get("cidr_ipv6")]
    elif rtype == "aws_security_group_rule" and after.get("type") == "ingress":
        found += as_list(after.get("cidr_blocks")) + as_list(after.get("ipv6_cidr_blocks"))
    elif rtype in ("aws_security_group", "aws_default_security_group"):
        for block in as_list(after.get("ingress")):
            found += as_list(block.get("cidr_blocks")) + as_list(block.get("ipv6_cidr_blocks"))
    return sorted({cidr for cidr in found if cidr in OPEN_CIDRS})


def action_allowed(address, actions, args, allowed):
    if actions in allowed:
        return True
    if actions == ("update",) and address in (args.allow_update_address or []):
        return True
    if args.allow_vercel_media_delete and actions == ("delete",) and address in VERCEL_MEDIA_ADDRESSES:
        return True
    return args.allow_restore_host_delete and actions == ("delete",) and address in RESTORE_HOST_ADDRESSES


def main(argv=None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("plan_json")
    parser.add_argument("--summary-out")
    parser.add_argument("--allow-noop", action="store_true")
    parser.add_argument("--allow-update", action="store_true", help="Permit in-place updates on any address.")
    parser.add_argument(
        "--allow-update-address",
        action="append",
        metavar="ADDR",
        help="Permit an in-place update on exactly this resource address (repeatable).",
    )
    parser.add_argument(
        "--allow-restore-host-delete",
        action="store_true",
        help="Permit deleting ONLY the restore host and its IAM role/profile (restore_host_enabled = false).",
    )
    parser.add_argument(
        "--allow-restore-host-create",
        action="store_true",
        help="Permit (re-)creating the restore host (a reviewed change to restore_host_enabled = true).",
    )
    parser.add_argument(
        "--allow-vercel-media-delete",
        action="store_true",
        help="Permit deleting ONLY the Vercel OIDC provider and sb12-vercel-media (vercel_media_access_enabled = false).",
    )
    args = parser.parse_args(argv)

    with open(args.plan_json) as handle:
        plan = json.load(handle)

    problems: list[str] = []
    deferred_policies: list[str] = []
    checked_policies: list[str] = []
    counts: Counter = Counter()
    names: dict[str, list[str]] = {}
    changes: dict[str, list[str]] = {}

    if plan.get("errored"):
        problems.append("plan errored")

    # Boundary evidence from data sources read during planning.
    prior = plan.get("prior_state", {}).get("values", {}).get("root_module", {}).get("resources", [])
    data = {r["address"]: r.get("values", {}) for r in prior if r.get("mode") == "data"}
    account = data.get("data.aws_caller_identity.current", {}).get("account_id")
    region = data.get("data.aws_region.current", {}).get("region")
    if account != EXPECTED_ACCOUNT:
        problems.append(f"caller account is {account!r}, expected {EXPECTED_ACCOUNT}")
    if region != EXPECTED_REGION:
        problems.append(f"provider region is {region!r}, expected {EXPECTED_REGION}")

    allowed = {("create",)}
    if args.allow_noop:
        allowed.add(("no-op",))
    if args.allow_update:
        allowed.add(("update",))

    for change in plan.get("resource_changes", []):
        if change.get("mode") != "managed":
            continue
        address = change["address"]
        rtype = change["type"]
        actions = tuple(change["change"]["actions"])
        after = change["change"].get("after") or {}
        after_unknown = change["change"].get("after_unknown") or {}
        after = kms_alias_name_view(rtype, after)  # BORD-1113: differs only for an aws_kms_alias name
        counts[actions[0] if len(actions) == 1 else "+".join(actions)] += 1
        if actions != ("no-op",):
            changes[address] = list(actions)

        if not action_allowed(address, actions, args, allowed):
            problems.append(f"{address}: action {list(actions)} is not allowed")
        if "create" in actions and address in RESTORE_HOST_ADDRESSES and not args.allow_restore_host_create:
            problems.append(f"{address}: re-creating the restore host needs --allow-restore-host-create")
        if actions == ("delete",):
            continue
        if change.get("action_reason", "").startswith("replace"):
            problems.append(f"{address}: replacement ({change['action_reason']})")
        if rtype in FORBIDDEN_TYPES or rtype.startswith(FORBIDDEN_TYPE_PREFIXES):
            problems.append(f"{address}: forbidden resource type {rtype}")

        resource_region = after.get("region")
        if resource_region is not None and resource_region != EXPECTED_REGION:
            problems.append(f"{address}: region {resource_region!r}")

        found = []
        for key in NAME_KEYS:
            if (rtype, key) in AWS_ASSIGNED_NAMES:
                continue
            value = after.get(key)
            if isinstance(value, str) and value:
                found.append(value)
        tag_name = (after.get("tags") or {}).get("Name")
        if isinstance(tag_name, str):
            found.append(tag_name)
        names[address] = found
        for value in found:
            if not is_sb12(value):
                problems.append(f"{address}: name {value!r} lacks the sb12 prefix")
        if not found and rtype not in UNNAMED_CHILD_TYPES:
            problems.append(f"{address}: no sb12 name, bucket, identifier or Name tag known at plan time")

        for key in SECRET_KEYS:
            if after.get(key) not in (None, "", False) or after_unknown.get(key) is True:
                problems.append(f"{address}: secret-bearing attribute {key} is set")

        for cidr in open_ingress(rtype, after):
            problems.append(f"{address}: ingress from {cidr} is not allowed")
        if rtype == "aws_iam_role_policy_attachment" and after.get("policy_arn") not in ALLOWED_POLICY_ARNS:
            problems.append(f"{address}: managed policy {after.get('policy_arn')!r} is not in the allowlist")

        if rtype == "aws_iam_openid_connect_provider":
            review_oidc_provider(address, after, after_unknown, problems)

        if rtype == "aws_rds_cluster_instance" and after.get("publicly_accessible") is not False:
            problems.append(f"{address}: publicly_accessible must be false")
        if rtype == "aws_rds_cluster":
            if after.get("manage_master_user_password") is not True:
                problems.append(f"{address}: manage_master_user_password must be true")
            if after.get("storage_encrypted") is not True or after.get("deletion_protection") is not True:
                problems.append(f"{address}: storage_encrypted and deletion_protection must be true")
        if rtype == "aws_instance":
            metadata = (after.get("metadata_options") or [{}])[0]
            if metadata.get("http_tokens") != "required":
                problems.append(f"{address}: IMDSv2 (http_tokens=required) is not enforced")
            root = (after.get("root_block_device") or [{}])[0]
            if root.get("encrypted") is not True:
                problems.append(f"{address}: root volume must be encrypted")

        for key in POLICY_KEYS:
            if key not in after and key not in after_unknown:
                continue
            if after_unknown.get(key) is not True and after.get(key) in EMPTY_POLICIES:
                continue  # no policy attached (the provider stores "" for "none", e.g. secretsmanager)
            if after_unknown.get(key) is True or not isinstance(after.get(key), str):
                deferred_policies.append(f"{address}.{key}")
                continue
            checked_policies.append(f"{address}.{key}")
            key_policy = (rtype, key) in KMS_KEY_POLICY_KEYS
            review_policy(address, key, after[key], problems, key_policy=key_policy)
            if key_policy:
                review_kms_key_policy(address, key, after[key], problems)
            if key == "assume_role_policy":
                review_web_identity_trust(address, after[key], problems)

    summary = {
        "account": account,
        "region": region,
        "terraform_version": plan.get("terraform_version"),
        "actions": dict(counts),
        "changes": changes,
        "resource_types": dict(
            Counter(c["type"] for c in plan.get("resource_changes", []) if c.get("mode") == "managed")
        ),
        "names": names,
        "policies_checked_at_plan": checked_policies,
        "policies_deferred_to_readback": deferred_policies,
        "problems": problems,
        "verdict": "PASS" if not problems else "FAIL",
    }
    if args.summary_out:
        with open(args.summary_out, "w") as handle:
            json.dump(summary, handle, indent=2, sort_keys=True)
    print(json.dumps({k: summary[k] for k in ("account", "region", "actions", "verdict")}, sort_keys=True))
    print(f"changes: {json.dumps(changes, sort_keys=True)}")
    print(f"policies checked at plan: {len(checked_policies)}; deferred to read-back: {deferred_policies}")
    for problem in problems:
        print(f"PROBLEM: {problem}", file=sys.stderr)
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
