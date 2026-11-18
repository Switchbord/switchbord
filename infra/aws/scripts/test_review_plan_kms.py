#!/usr/bin/env python3
"""Fixture tests for the KMS rules of review_plan.py (BORD-1113, kms.tf). Stdlib only.

Run: python3 infra/aws/scripts/test_review_plan_kms.py
RED proof against another copy of the gate: REVIEW_PLAN_SCRIPT=/path/to/old.py python3 ...

The fixtures mirror `terraform show -json` of the kms.tf plan: the key policy is the planned
document (statement order and the descending action order of aws_iam_policy_document included),
the alias carries the literal "alias/" prefix, and the two roles carry their real trust policies.
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.environ.get("REVIEW_PLAN_SCRIPT") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "review_plan.py")
ACCOUNT = "311011099108"
REGION = "eu-south-1"
ROLE = f"arn:aws:iam::{ACCOUNT}:role/"
OPERATOR = f"{ROLE}SwitchbordLabBootstrap"
CONTEXT = {
    "ForAllValues:StringEquals": {"kms:EncryptionContextKeys": ["purpose", "workspace_id", "secret_kind"]},
    "StringEquals": {"kms:EncryptionContext:purpose": "sb12-tenant-secret"},
}
ADMIN_ACTIONS = [
    "kms:UpdateKeyDescription", "kms:UpdateAlias", "kms:UntagResource", "kms:TagResource",
    "kms:ScheduleKeyDeletion", "kms:PutKeyPolicy", "kms:ListResourceTags", "kms:GetKeyRotationStatus",
    "kms:GetKeyPolicy", "kms:EnableKeyRotation", "kms:EnableKey", "kms:DisableKeyRotation",
    "kms:DisableKey", "kms:DescribeKey", "kms:DeleteAlias", "kms:CreateAlias", "kms:CancelKeyDeletion",
]


def key_policy_statements():
    return [
        {"Sid": "KeyAdministration", "Effect": "Allow", "Principal": {"AWS": OPERATOR},
         "Action": list(ADMIN_ACTIONS), "Resource": "*"},
        {"Sid": "DecryptTenantSecrets", "Effect": "Allow", "Action": "kms:Decrypt", "Resource": "*",
         "Principal": {"AWS": [f"{ROLE}sb12-worker-task", f"{ROLE}sb12-vercel-secrets"]}, "Condition": CONTEXT},
        {"Sid": "EncryptTenantSecrets", "Effect": "Allow", "Action": "kms:GenerateDataKey", "Resource": "*",
         "Principal": {"AWS": [f"{ROLE}sb12-vercel-secrets", f"{ROLE}sb12-tenant-secrets-migrator"]}, "Condition": CONTEXT},
    ]


def policy(statements):
    return json.dumps({"Version": "2012-10-17", "Statement": statements})


VERCEL_TRUST = policy([{
    "Sid": "VercelProductionWebIdentity", "Effect": "Allow", "Action": "sts:AssumeRoleWithWebIdentity",
    "Principal": {"Federated": f"arn:aws:iam::{ACCOUNT}:oidc-provider/oidc.vercel.com/switchbord"},
    "Condition": {"StringEquals": {
        "oidc.vercel.com/switchbord:aud": "https://vercel.com/switchbord",
        "oidc.vercel.com/switchbord:sub": [
            "owner:switchbord:project:switchbord-api:environment:production",
            "owner:switchbord:project:switchbord-app:environment:production",
        ],
    }},
}])
MIGRATOR_TRUST = policy([{"Sid": "OperatorAssumeRole", "Effect": "Allow", "Action": "sts:AssumeRole", "Principal": {"AWS": OPERATOR}}])


def change(address, rtype, actions, after):
    return {
        "address": address,
        "mode": "managed",
        "type": rtype,
        "name": address.split(".")[1].split("[")[0],
        "change": {"actions": actions, "after": after, "after_unknown": {}},
    }


def key(statements=None, actions=("create",), address="aws_kms_key.tenant_secrets", rtype="aws_kms_key"):
    after = {
        "region": REGION, "key_usage": "ENCRYPT_DECRYPT", "customer_master_key_spec": "SYMMETRIC_DEFAULT",
        "multi_region": False, "enable_key_rotation": True, "rotation_period_in_days": 365,
        "deletion_window_in_days": 30, "bypass_policy_lockout_safety_check": False,
        "policy": policy(key_policy_statements() if statements is None else statements),
    }
    if rtype == "aws_kms_key":
        after["tags"] = {"Name": "sb12-tenant-secrets"}
    return change(address, rtype, list(actions), after)


def alias(name="alias/sb12-tenant-secrets", actions=("create",)):
    return change("aws_kms_alias.tenant_secrets", "aws_kms_alias", list(actions), {"region": REGION, "name": name})


def kms_changes(actions=("create",)):
    return [
        key(actions=actions),
        alias(actions=actions),
        change("aws_iam_role.vercel_secrets[0]", "aws_iam_role", list(actions),
               {"name": "sb12-vercel-secrets", "assume_role_policy": VERCEL_TRUST, "max_session_duration": 3600,
                "tags": {"Name": "sb12-vercel-secrets"}}),
        change("aws_iam_role.tenant_secrets_migrator", "aws_iam_role", list(actions),
               {"name": "sb12-tenant-secrets-migrator", "assume_role_policy": MIGRATOR_TRUST, "max_session_duration": 3600,
                "tags": {"Name": "sb12-tenant-secrets-migrator"}}),
    ]


def noop_changes():
    return [
        change("aws_vpc.main", "aws_vpc", ["no-op"], {"region": REGION, "tags": {"Name": "sb12-vpc"}}),
        change("aws_iam_role.worker_task", "aws_iam_role", ["no-op"],
               {"name": "sb12-worker-task", "assume_role_policy": "", "tags": {"Name": "sb12-worker-task"}}),
    ]


def plan(changes):
    return {
        "format_version": "1.2",
        "terraform_version": "1.11.4",
        "resource_changes": changes,
        "prior_state": {"values": {"root_module": {"resources": [
            {"address": "data.aws_caller_identity.current", "mode": "data", "values": {"account_id": ACCOUNT}},
            {"address": "data.aws_region.current", "mode": "data", "values": {"region": REGION}},
        ]}}},
    }


def with_statement(index, **fields):
    statements = key_policy_statements()
    statements[index] = {**statements[index], **fields}
    return statements


class ReviewPlanKmsTest(unittest.TestCase):
    def run_review(self, plan_doc, *flags):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
            json.dump(plan_doc, handle)
            path = handle.name
        try:
            result = subprocess.run([sys.executable, SCRIPT, path, *flags], capture_output=True, text=True)
        finally:
            os.unlink(path)
        return result.returncode, result.stderr

    def assert_pass(self, plan_doc, *flags):
        code, stderr = self.run_review(plan_doc, *flags)
        self.assertEqual(code, 0, stderr)
        self.assertEqual(stderr, "")

    def assert_fail(self, plan_doc, *flags, expect):
        code, stderr = self.run_review(plan_doc, *flags)
        self.assertEqual(code, 1, stderr)
        self.assertIn(expect, stderr)

    def key_plan(self, statements):
        return plan([key(statements)])

    # The kms.tf slice as planned: key (Resource "*" in its key policy), alias, two roles.
    def test_kms_slice_creates_pass(self):
        self.assert_pass(plan(noop_changes() + kms_changes()), "--allow-noop")

    def test_kms_slice_noops_pass_after_apply(self):
        self.assert_pass(plan(noop_changes() + kms_changes(actions=("no-op",))), "--allow-noop")

    # Alias names: the sb12 rule reads the part after the literal "alias/".
    def test_alias_name_after_prefix_must_be_sb12(self):
        self.assert_fail(plan([key(), alias("alias/tenant-secrets")]), expect="name 'tenant-secrets' lacks the sb12 prefix")

    def test_alias_in_aws_reserved_namespace_fails(self):
        self.assert_fail(plan([key(), alias("alias/aws/sb12-x")]), expect="name 'alias/aws/sb12-x' lacks the sb12 prefix")

    def test_alias_prefix_is_not_stripped_for_other_types(self):
        role = change("aws_iam_role.x", "aws_iam_role", ["create"], {"name": "alias/sb12-x", "assume_role_policy": MIGRATOR_TRUST})
        self.assert_fail(plan([role]), expect="name 'alias/sb12-x' lacks the sb12 prefix")

    # Resource "*" passes in a key policy only.
    def test_resource_star_outside_a_key_policy_still_fails(self):
        inline = change("aws_iam_role_policy.x", "aws_iam_role_policy", ["create"], {"name": "sb12-x", "role": "sb12-x", "policy": policy([
            {"Sid": "Kms", "Effect": "Allow", "Action": "kms:Decrypt", "Resource": "*"}])})
        self.assert_fail(plan([inline]), expect="statement Kms allows Resource '*' for ['kms:Decrypt']")

    def test_key_policy_resource_rule_also_covers_aws_kms_key_policy(self):
        code, stderr = self.run_review(plan([key(rtype="aws_kms_key_policy", address="aws_kms_key_policy.x")]))
        self.assertNotIn("allows Resource '*'", stderr)
        code, stderr = self.run_review(plan([key(with_statement(1, Principal={"AWS": "arn:aws:iam::123456789012:role/x"}),
                                                 rtype="aws_kms_key_policy", address="aws_kms_key_policy.x")]))
        self.assertEqual(code, 1)
        self.assertIn("aws_kms_key_policy.x: policy statement DecryptTenantSecrets allows principal 'arn:aws:iam::123456789012:role/x'", stderr)

    # Actions: no wildcard of any shape.
    def test_key_policy_service_wildcard_action_fails(self):
        self.assert_fail(self.key_plan(with_statement(0, Action="kms:*")), expect="statement KeyAdministration allows wildcard action kms:*")

    def test_key_policy_partial_wildcard_action_fails(self):
        self.assert_fail(self.key_plan(with_statement(2, Action="kms:GenerateDataKey*")),
                         expect="statement EncryptTenantSecrets allows wildcard action kms:GenerateDataKey*")

    # Principals: IAM roles of this account only; the root never with cryptographic actions.
    def test_key_policy_public_principal_fails(self):
        self.assert_fail(self.key_plan(with_statement(1, Principal={"AWS": "*"})), expect="statement DecryptTenantSecrets allows a public principal")
        self.assert_fail(self.key_plan(with_statement(1, Principal="*")),
                         expect=f"statement DecryptTenantSecrets must name IAM roles of account {ACCOUNT}")

    def test_key_policy_other_account_principal_fails(self):
        self.assert_fail(self.key_plan(with_statement(2, Principal={"AWS": ["arn:aws:iam::123456789012:role/sb12-vercel-secrets"]})),
                         expect="statement EncryptTenantSecrets allows principal 'arn:aws:iam::123456789012:role/sb12-vercel-secrets'")

    def test_key_policy_service_or_federated_principal_fails(self):
        self.assert_fail(self.key_plan(with_statement(1, Principal={"Service": "logs.eu-south-1.amazonaws.com"})),
                         expect="statement DecryptTenantSecrets must name IAM roles of account")
        self.assert_fail(self.key_plan(with_statement(1, Principal={"AWS": f"{ROLE}sb12-worker-task", "Federated": "x"})),
                         expect="statement DecryptTenantSecrets must name IAM roles of account")

    def test_key_policy_not_principal_fails(self):
        statements = key_policy_statements()
        statements[1].pop("Principal")
        statements[1]["NotPrincipal"] = {"AWS": f"{ROLE}x"}
        self.assert_fail(self.key_plan(statements), expect="statement DecryptTenantSecrets uses NotPrincipal")

    def test_key_policy_root_with_crypto_action_fails(self):
        root = {"Sid": "EnableIamPolicies", "Effect": "Allow", "Principal": {"AWS": f"arn:aws:iam::{ACCOUNT}:root"},
                "Action": ["kms:DescribeKey", "kms:Decrypt"], "Resource": "*"}
        self.assert_fail(self.key_plan(key_policy_statements() + [root]),
                         expect="statement EnableIamPolicies gives the account root ['kms:Decrypt']")
        bare = {**root, "Principal": {"AWS": ACCOUNT}, "Action": "kms:generatedatakey"}
        self.assert_fail(self.key_plan(key_policy_statements() + [bare]),
                         expect="statement EnableIamPolicies gives the account root ['kms:generatedatakey']")

    def test_key_policy_root_with_grant_or_policy_actions_fails(self):
        root = {"Sid": "RootAdmin", "Effect": "Allow", "Principal": {"AWS": f"arn:aws:iam::{ACCOUNT}:root"},
                "Action": ["kms:CreateGrant", "kms:PutKeyPolicy"], "Resource": "*"}
        self.assert_fail(self.key_plan(key_policy_statements() + [root]),
                         expect="statement RootAdmin gives the account root ['kms:CreateGrant', 'kms:PutKeyPolicy']")

    def test_key_policy_root_with_read_only_admin_actions_passes(self):
        root = {"Sid": "RootDescribe", "Effect": "Allow", "Principal": {"AWS": f"arn:aws:iam::{ACCOUNT}:root"},
                "Action": ["kms:DescribeKey", "kms:GetKeyPolicy"], "Resource": "*"}
        self.assert_pass(self.key_plan(key_policy_statements() + [root]))

    def test_key_policy_deny_statement_with_any_principal_passes(self):
        deny = {"Sid": "DenyInsecureTransport", "Effect": "Deny", "Principal": "*", "Action": "kms:*", "Resource": "*",
                "Condition": {"Bool": {"aws:SecureTransport": "false"}}}
        self.assert_pass(self.key_plan(key_policy_statements() + [deny]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
