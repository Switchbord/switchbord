#!/usr/bin/env python3
"""Read back the tenant secrets KMS slice (BORD-1113, foundation/kms.tf) after apply.

Read-only AWS CLI calls (sts, kms describe/get/list, iam get/list), plus one optional negative test
that stores nothing: as the operator role (SwitchbordLabBootstrap, the key administrator) a
GenerateDataKey with the contract encryption context must be refused with AccessDeniedException.
Only the error code is printed; on an unexpected success the CLI output (--query KeyId) is dropped,
so no data key is ever printed or kept.

Usage:
  python3 readback_kms.py OUTPUTS.json OUT.json [--plan-json PLAN.json] [--negative-test]
  python3 readback_kms.py --check-plan PLAN.json   # offline: the planned key policy and trusts vs this spec
OUTPUTS.json = `terraform -chdir=infra/aws/foundation output -json`; PLAN.json = `terraform show -json`
of the applied plan (then the live key policy must equal the planned one). Exit 1 if any check fails.
Tests: python3 infra/aws/scripts/test_readback_kms.py
"""

import argparse
import json
import os
import re
import subprocess
import sys
from typing import Any

ACCOUNT = "311011099108"
REGION = "eu-south-1"
ENV = dict(os.environ, AWS_PROFILE=os.environ.get("AWS_PROFILE", "switchbord-lab"), AWS_REGION=REGION, AWS_PAGER="")
ALIAS = "alias/sb12-tenant-secrets"
ROLE = f"arn:aws:iam::{ACCOUNT}:role/"
OPERATOR_ROLE_ARN = f"{ROLE}SwitchbordLabBootstrap"
WORKER_TASK_ROLE_ARN = f"{ROLE}sb12-worker-task"
VERCEL_SECRETS_ROLE = "sb12-vercel-secrets"
MIGRATOR_ROLE = "sb12-tenant-secrets-migrator"
ADMIN_ACTIONS = [
    "kms:CancelKeyDeletion", "kms:CreateAlias", "kms:DeleteAlias", "kms:DescribeKey", "kms:DisableKey",
    "kms:DisableKeyRotation", "kms:EnableKey", "kms:EnableKeyRotation", "kms:GetKeyPolicy",
    "kms:GetKeyRotationStatus", "kms:ListResourceTags", "kms:PutKeyPolicy", "kms:ScheduleKeyDeletion",
    "kms:TagResource", "kms:UntagResource", "kms:UpdateAlias", "kms:UpdateKeyDescription",
]
CRYPTO_ACTIONS = {"kms:decrypt", "kms:encrypt", "kms:generatedatakey", "kms:generatedatakeywithoutplaintext",
                  "kms:generatedatakeypair", "kms:generatedatakeypairwithoutplaintext", "kms:reencryptfrom",
                  "kms:reencryptto", "kms:sign", "kms:verify", "kms:generatemac", "kms:verifymac",
                  "kms:derivesharedsecret", "kms:creategrant"}
CONTEXT_CONDITION = {
    "StringEquals": {"kms:EncryptionContext:purpose": "sb12-tenant-secret"},
    "ForAllValues:StringEquals": {"kms:EncryptionContextKeys": ["purpose", "workspace_id", "secret_kind"]},
}
NEGATIVE_CONTEXT = "purpose=sb12-tenant-secret,workspace_id=00000000-0000-4000-8000-000000000000,secret_kind=readback-negative-test"
VERCEL_HOST = "oidc.vercel.com/switchbord"
VERCEL_TRUST = {"Statement": [{
    "Sid": "VercelProductionWebIdentity", "Effect": "Allow", "Action": "sts:AssumeRoleWithWebIdentity",
    "Principal": {"Federated": f"arn:aws:iam::{ACCOUNT}:oidc-provider/{VERCEL_HOST}"},
    "Condition": {"StringEquals": {
        f"{VERCEL_HOST}:aud": "https://vercel.com/switchbord",
        f"{VERCEL_HOST}:sub": [f"owner:switchbord:project:{p}:environment:production" for p in ("switchbord-api", "switchbord-app")],
    }},
}]}
MIGRATOR_TRUST = {"Statement": [{"Sid": "OperatorAssumeRole", "Effect": "Allow", "Action": "sts:AssumeRole", "Principal": {"AWS": OPERATOR_ROLE_ARN}}]}
KEY_ATTRIBUTES = {"key_usage": "ENCRYPT_DECRYPT", "customer_master_key_spec": "SYMMETRIC_DEFAULT", "multi_region": False,
                  "is_enabled": True, "enable_key_rotation": True, "rotation_period_in_days": 365,
                  "deletion_window_in_days": 30, "bypass_policy_lockout_safety_check": False}


class Report:
    def __init__(self):
        self.checks: list[dict] = []
        self.facts: dict = {}

    def check(self, check_id, ok, expected=None, actual=None):
        self.checks.append({"id": check_id, "ok": bool(ok), "expected": expected, "actual": actual})

    @property
    def ok(self):
        return bool(self.checks) and all(c["ok"] for c in self.checks)


def as_list(value):
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def norm_policy(document):
    """Order-insensitive form of a policy: statements by Sid, every value list sorted."""
    doc = json.loads(document) if isinstance(document, str) else (document or {})
    out = []
    for st in as_list(doc.get("Statement")):
        item = {"Sid": st.get("Sid"), "Effect": st.get("Effect")}
        for field in ("Action", "NotAction", "Resource", "NotResource"):
            if field in st:
                item[field] = sorted(str(v) for v in as_list(st[field]))
        for field in ("Principal", "NotPrincipal"):
            if field in st:
                p = st[field]
                item[field] = p if isinstance(p, str) else {k: sorted(str(v) for v in as_list(x)) for k, x in sorted(p.items())}
        if st.get("Condition"):
            item["Condition"] = {op: {k: sorted(str(v) for v in as_list(x)) for k, x in sorted(block.items())}
                                 for op, block in sorted(st["Condition"].items())}
        out.append(item)
    return sorted(out, key=lambda s: str(s.get("Sid")))


def expected_key_policy(vercel_enabled=True):
    vercel = [f"{ROLE}{VERCEL_SECRETS_ROLE}"] if vercel_enabled else []
    return norm_policy({"Statement": [
        {"Sid": "KeyAdministration", "Effect": "Allow", "Principal": {"AWS": OPERATOR_ROLE_ARN}, "Action": ADMIN_ACTIONS, "Resource": "*"},
        {"Sid": "DecryptTenantSecrets", "Effect": "Allow", "Principal": {"AWS": [WORKER_TASK_ROLE_ARN, *vercel]},
         "Action": "kms:Decrypt", "Resource": "*", "Condition": CONTEXT_CONDITION},
        {"Sid": "EncryptTenantSecrets", "Effect": "Allow", "Principal": {"AWS": [*vercel, f"{ROLE}{MIGRATOR_ROLE}"]},
         "Action": "kms:GenerateDataKey", "Resource": "*", "Condition": CONTEXT_CONDITION},
    ]})


def principal_values(statement):
    """Every principal of a normalized statement as text; non-AWS principal types are prefixed."""
    principal = statement.get("Principal", statement.get("NotPrincipal"))
    if not isinstance(principal, dict):
        return [str(principal)]
    return [value if kind == "AWS" else f"{kind}:{value}" for kind, values in principal.items() for value in values]


def check_key_policy(report, document, vercel_enabled=True, prefix="key_policy"):
    actual = norm_policy(document)
    report.check(f"{prefix}.statements", actual == expected_key_policy(vercel_enabled), expected_key_policy(vercel_enabled), actual)
    foreign = [v for st in actual for v in principal_values(st)
               if v in (ACCOUNT, f"arn:aws:iam::{ACCOUNT}:root") or not v.startswith(ROLE) or "*" in v]
    report.check(f"{prefix}.no_root_or_foreign_principal", not foreign, [], foreign)
    admin = next((st for st in actual if st.get("Sid") == "KeyAdministration"), {})
    crypto = [a for a in admin.get("Action", []) if a.lower() in CRYPTO_ACTIONS or "*" in a]
    report.check(f"{prefix}.admin_has_no_crypto", bool(admin) and not crypto, [], crypto)


def error_code(stderr):
    match = re.search(r"\(([A-Za-z]+(?:Exception)?)\)", stderr or "")
    return match.group(1) if match else "unknown"


def negative_result(returncode, stderr):
    """(ok, code) for the operator's GenerateDataKey: only AccessDeniedException is a pass."""
    if returncode == 0:
        return False, "SUCCEEDED (the key administrator can generate data keys)"
    code = error_code(stderr)
    return code == "AccessDeniedException", code


def aws(*args) -> Any:
    proc = subprocess.run(["aws", *args, "--output", "json"], env=ENV, capture_output=True, text=True)
    if proc.returncode:
        return {"__error__": error_code(proc.stderr)}
    return json.loads(proc.stdout) if proc.stdout.strip() else {}


def check_role(report, name, expected_arn, trust):
    role = aws("iam", "get-role", "--role-name", name).get("Role", {})
    report.check(f"{name}.arn", role.get("Arn") == expected_arn, expected_arn, role.get("Arn"))
    report.check(f"{name}.max_session", role.get("MaxSessionDuration") == 3600, 3600, role.get("MaxSessionDuration"))
    actual = norm_policy(role.get("AssumeRolePolicyDocument"))
    report.check(f"{name}.trust", actual == norm_policy(trust), norm_policy(trust), actual)
    inline = aws("iam", "list-role-policies", "--role-name", name).get("PolicyNames")
    attached = aws("iam", "list-attached-role-policies", "--role-name", name).get("AttachedPolicies")
    report.check(f"{name}.no_iam_policies", inline == [] and attached == [], {"inline": [], "attached": []}, {"inline": inline, "attached": attached})


def live(args):
    report = Report()
    outputs = {k: v["value"] for k, v in json.load(open(args.outputs_json)).items()}
    key_arn = outputs.get("tenant_secrets_kms_key_arn")
    vercel_arn = outputs.get("vercel_secrets_role_arn")
    identity = aws("sts", "get-caller-identity")
    report.check("account", identity.get("Account") == ACCOUNT, ACCOUNT, identity.get("Account"))
    report.check("output.alias", outputs.get("tenant_secrets_kms_alias") == ALIAS, ALIAS, outputs.get("tenant_secrets_kms_alias"))

    meta = aws("kms", "describe-key", "--key-id", ALIAS).get("KeyMetadata", {})
    report.facts["key"] = {k: meta.get(k) for k in ("Arn", "KeyState", "KeySpec", "KeyUsage", "MultiRegion", "Origin", "KeyManager")}
    report.check("key.arn", meta.get("Arn") == key_arn and str(key_arn).startswith(f"arn:aws:kms:{REGION}:{ACCOUNT}:key/"), key_arn, meta.get("Arn"))
    for field, want in (("Enabled", True), ("KeyState", "Enabled"), ("KeySpec", "SYMMETRIC_DEFAULT"), ("KeyUsage", "ENCRYPT_DECRYPT"),
                        ("MultiRegion", False), ("Origin", "AWS_KMS"), ("KeyManager", "CUSTOMER"), ("EncryptionAlgorithms", ["SYMMETRIC_DEFAULT"])):
        report.check(f"key.{field}", meta.get(field) == want, want, meta.get(field))
    key_id = meta.get("KeyId", "")
    rotation = aws("kms", "get-key-rotation-status", "--key-id", key_id or ALIAS)
    report.check("key.rotation", (rotation.get("KeyRotationEnabled"), rotation.get("RotationPeriodInDays")) == (True, 365), [True, 365],
                 [rotation.get("KeyRotationEnabled"), rotation.get("RotationPeriodInDays")])
    aliases = aws("kms", "list-aliases", "--key-id", key_id or ALIAS).get("Aliases", [])
    report.check("key.aliases", [(a.get("AliasName"), a.get("TargetKeyId")) for a in aliases] == [(ALIAS, key_id)], [[ALIAS, key_id]],
                 [[a.get("AliasName"), a.get("TargetKeyId")] for a in aliases])
    tags = {t["TagKey"]: t["TagValue"] for t in aws("kms", "list-resource-tags", "--key-id", key_id or ALIAS).get("Tags", [])}
    report.check("key.tag_name", tags.get("Name") == "sb12-tenant-secrets", "sb12-tenant-secrets", tags.get("Name"))
    live_policy = aws("kms", "get-key-policy", "--key-id", key_id or ALIAS, "--policy-name", "default").get("Policy")
    report.facts["key_policy"] = norm_policy(live_policy) if live_policy else None
    check_key_policy(report, live_policy, vercel_enabled=vercel_arn is not None)
    if args.plan_json:
        planned = planned_after(json.load(open(args.plan_json)), "aws_kms_key.tenant_secrets").get("policy")
        report.check("key_policy.equals_plan", norm_policy(live_policy) == norm_policy(planned), "as planned", "differs" if norm_policy(live_policy) != norm_policy(planned) else "as planned")

    if vercel_arn is not None:
        check_role(report, VERCEL_SECRETS_ROLE, f"{ROLE}{VERCEL_SECRETS_ROLE}", VERCEL_TRUST)
    check_role(report, MIGRATOR_ROLE, outputs.get("tenant_secrets_migrator_role_arn"), MIGRATOR_TRUST)
    report.check("output.migrator_arn", outputs.get("tenant_secrets_migrator_role_arn") == f"{ROLE}{MIGRATOR_ROLE}", f"{ROLE}{MIGRATOR_ROLE}",
                 outputs.get("tenant_secrets_migrator_role_arn"))

    if args.negative_test:
        caller = str(identity.get("Arn", ""))
        report.check("negative.caller_is_operator", caller.startswith(f"arn:aws:sts::{ACCOUNT}:assumed-role/SwitchbordLabBootstrap/"),
                     "assumed-role/SwitchbordLabBootstrap/*", caller.split("/")[1] if "/" in caller else caller)
        proc = subprocess.run(["aws", "kms", "generate-data-key", "--key-id", ALIAS, "--key-spec", "AES_256",
                               "--encryption-context", NEGATIVE_CONTEXT, "--query", "KeyId", "--output", "text"],
                              env=ENV, capture_output=True, text=True)
        ok, code = negative_result(proc.returncode, proc.stderr)  # proc.stdout is never printed or stored
        print(f"negative test: GenerateDataKey as the key administrator -> {code}")
        report.check("negative.operator_generate_data_key_denied", ok, "AccessDeniedException", code)
    return report


def planned_after(plan, address):
    for item in plan.get("resource_changes", []):
        if item.get("address") == address:
            return item["change"].get("after") or {}
    return {}


def offline(plan_path):
    report = Report()
    plan = json.load(open(plan_path))
    key = planned_after(plan, "aws_kms_key.tenant_secrets")
    for field, want in KEY_ATTRIBUTES.items():
        report.check(f"plan.key.{field}", key.get(field) == want, want, key.get(field))
    report.check("plan.alias", planned_after(plan, "aws_kms_alias.tenant_secrets").get("name") == ALIAS, ALIAS,
                 planned_after(plan, "aws_kms_alias.tenant_secrets").get("name"))
    vercel = planned_after(plan, "aws_iam_role.vercel_secrets[0]")
    check_key_policy(report, key.get("policy"), vercel_enabled=bool(vercel), prefix="plan.key_policy")
    for name, after, trust in ((VERCEL_SECRETS_ROLE, vercel, VERCEL_TRUST),
                               (MIGRATOR_ROLE, planned_after(plan, "aws_iam_role.tenant_secrets_migrator"), MIGRATOR_TRUST)):
        if name == VERCEL_SECRETS_ROLE and not after:
            continue
        report.check(f"plan.{name}.trust", norm_policy(after.get("assume_role_policy")) == norm_policy(trust), norm_policy(trust),
                     norm_policy(after.get("assume_role_policy")))
        report.check(f"plan.{name}.max_session", after.get("max_session_duration") == 3600, 3600, after.get("max_session_duration"))
    return report


def main(argv=None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("outputs_json", nargs="?")
    parser.add_argument("out_json", nargs="?")
    parser.add_argument("--plan-json", help="the applied plan's `terraform show -json`: the live key policy must equal it")
    parser.add_argument("--negative-test", action="store_true", help="as the operator role, GenerateDataKey must be AccessDenied")
    parser.add_argument("--check-plan", metavar="PLAN.json", help="offline check of a plan against this spec (no AWS call)")
    args = parser.parse_args(argv)
    if args.check_plan:
        report = offline(args.check_plan)
    elif args.outputs_json and args.out_json:
        report = live(args)
        with open(args.out_json, "w") as handle:
            json.dump({"checks": report.checks, "facts": report.facts}, handle, indent=2, sort_keys=True)
    else:
        parser.error("give OUTPUTS.json OUT.json, or --check-plan PLAN.json")
    failed = [c for c in report.checks if not c["ok"]]
    print(f"{len(report.checks) - len(failed)}/{len(report.checks)} checks passed")
    for c in failed:
        print(f"FAIL {c['id']}: expected {json.dumps(c['expected'])[:300]} got {json.dumps(c['actual'])[:300]}", file=sys.stderr)
    return 0 if report.ok else 1


if __name__ == "__main__":
    sys.exit(main())
