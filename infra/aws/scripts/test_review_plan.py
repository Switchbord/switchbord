#!/usr/bin/env python3
"""Fixture tests for review_plan.py (stdlib only).

Run: python3 infra/aws/scripts/test_review_plan.py
The fixtures mirror `terraform show -json` shapes from the applied sb12 stack. A no-op entry
carries the full state object in `after`, including two values the provider sets on read:
the VPC default security group's AWS-assigned name "default", and policy "" on a secret
without a resource policy.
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
EXEC_POLICY = json.dumps({
    "Version": "2012-10-17",
    "Statement": [
        {"Sid": "EcrAuthorizationToken", "Effect": "Allow", "Action": "ecr:GetAuthorizationToken", "Resource": "*"},
        {"Sid": "ReadWorkerEnvSecret", "Effect": "Allow", "Action": "secretsmanager:GetSecretValue",
         "Resource": f"arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:sb12/worker/env-abcdef"},
    ],
})
BACKUPS_POLICY = json.dumps({
    "Version": "2012-10-17",
    "Statement": [
        {"Sid": "DenyInsecureTransport", "Effect": "Deny", "Principal": "*", "Action": "s3:*",
         "Resource": ["arn:aws:s3:::sb12-backups", "arn:aws:s3:::sb12-backups/*"],
         "Condition": {"Bool": {"aws:SecureTransport": "false"}}},
        {"Sid": "DenyObjectDeletionExceptAdmin", "Effect": "Deny", "Principal": "*", "Action": "s3:DeleteObject*",
         "Resource": "arn:aws:s3:::sb12-backups/*",
         "Condition": {"ArnNotEquals": {"aws:PrincipalArn": f"arn:aws:iam::{ACCOUNT}:role/SwitchbordLabBootstrap"}}},
    ],
})


def change(address, rtype, actions, after):
    return {
        "address": address,
        "mode": "managed",
        "type": rtype,
        "name": address.split(".")[1].split("[")[0],
        "change": {"actions": actions, "after": after, "after_unknown": {}},
    }


def noop_changes():
    return [
        change("aws_vpc.main", "aws_vpc", ["no-op"], {"region": REGION, "tags": {"Name": "sb12-vpc"}}),
        change("aws_default_security_group.default", "aws_default_security_group", ["no-op"],
               {"region": REGION, "name": "default", "ingress": [], "egress": [], "tags": {"Name": "sb12-default-deny"}}),
        change("aws_secretsmanager_secret.worker_env", "aws_secretsmanager_secret", ["no-op"],
               {"region": REGION, "name": "sb12/worker/env", "policy": "", "tags": {"Name": "sb12/worker/env"}}),
        change("aws_iam_role_policy.worker_exec", "aws_iam_role_policy", ["no-op"],
               {"name": "sb12-worker-exec", "role": "sb12-worker-exec", "policy": EXEC_POLICY}),
        change("aws_ecs_service.worker", "aws_ecs_service", ["no-op"],
               {"region": REGION, "name": "sb12-worker", "desired_count": 0, "tags": {"Name": "sb12-worker"}}),
        change("aws_rds_cluster.main", "aws_rds_cluster", ["no-op"],
               {"region": REGION, "cluster_identifier": "sb12-aurora", "final_snapshot_identifier": "sb12-aurora-final",
                "manage_master_user_password": True, "storage_encrypted": True, "deletion_protection": True,
                "master_password": None}),
        change("aws_route_table_association.public[\"a\"]", "aws_route_table_association", ["no-op"], {"region": REGION}),
    ]


def restore_deletes():
    return [
        change(address, address.split(".")[0], ["delete"], None)
        for address in (
            "aws_instance.restore[0]",
            "aws_iam_instance_profile.restore[0]",
            "aws_iam_role.restore[0]",
            "aws_iam_role_policy.restore[0]",
            "aws_iam_role_policy_attachment.restore_ssm[0]",
        )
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


class ReviewPlanTest(unittest.TestCase):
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

    # Blocker 1: real no-op state values (AWS-assigned "default", empty secret policy) pass.
    def test_noop_plan_passes_with_allow_noop(self):
        self.assert_pass(plan(noop_changes()), "--allow-noop")

    def test_noop_plan_fails_in_default_create_only_mode(self):
        self.assert_fail(plan(noop_changes()), expect="action ['no-op'] is not allowed")

    def test_restore_host_removal_passes(self):
        self.assert_pass(plan(noop_changes() + restore_deletes()), "--allow-noop", "--allow-restore-host-delete")

    def test_restore_host_delete_needs_flag(self):
        self.assert_fail(plan(noop_changes() + restore_deletes()), "--allow-noop",
                         expect="aws_instance.restore[0]: action ['delete'] is not allowed")

    def test_unexpected_delete_fails_even_with_removal_flags(self):
        changes = noop_changes() + restore_deletes()
        changes.append(change("aws_ecs_task_definition.worker", "aws_ecs_task_definition", ["delete"], None))
        self.assert_fail(plan(changes), "--allow-noop", "--allow-restore-host-delete",
                         expect="aws_ecs_task_definition.worker: action ['delete'] is not allowed")

    def test_replacement_fails(self):
        changes = noop_changes()
        changes[1] = change("aws_rds_cluster.main", "aws_rds_cluster", ["delete", "create"], noop_changes()[5]["change"]["after"])
        self.assert_fail(plan(changes), "--allow-noop", "--allow-restore-host-delete",
                         expect="aws_rds_cluster.main: action ['delete', 'create'] is not allowed")

    # Updates are scoped to named addresses.
    def test_scoped_update_passes_only_for_named_address(self):
        changes = noop_changes() + [change("aws_s3_bucket_policy.this[\"backups\"]", "aws_s3_bucket_policy", ["update"],
                                           {"region": REGION, "bucket": "sb12-backups", "policy": BACKUPS_POLICY})]
        self.assert_pass(plan(changes), "--allow-noop", "--allow-update-address", "aws_s3_bucket_policy.this[\"backups\"]")
        self.assert_fail(plan(changes), "--allow-noop", "--allow-update-address", "aws_s3_bucket_policy.this[\"media\"]",
                         expect="aws_s3_bucket_policy.this[\"backups\"]: action ['update'] is not allowed")

    def test_update_of_ecs_service_fails_when_only_bucket_updates_allowed(self):
        changes = noop_changes()
        changes[4] = change("aws_ecs_service.worker", "aws_ecs_service", ["update"],
                            {"region": REGION, "name": "sb12-worker", "desired_count": 1})
        self.assert_fail(plan(changes), "--allow-noop", "--allow-update-address", "aws_s3_bucket_policy.this[\"backups\"]",
                         expect="aws_ecs_service.worker: action ['update'] is not allowed")

    # Blocker 2 guard: the host does not come back silently.
    def test_restore_host_create_needs_flag(self):
        creates = [change("aws_instance.restore[0]", "aws_instance", ["create"], {
            "region": REGION, "tags": {"Name": "sb12-restore"},
            "metadata_options": [{"http_tokens": "required"}], "root_block_device": [{"encrypted": True}],
        })]
        self.assert_fail(plan(noop_changes() + creates), "--allow-noop", expect="needs --allow-restore-host-create")
        self.assert_pass(plan(noop_changes() + creates), "--allow-noop", "--allow-restore-host-create")

    # Coverage additions.
    def test_admin_policy_attachment_fails(self):
        changes = noop_changes() + [change("aws_iam_role_policy_attachment.extra", "aws_iam_role_policy_attachment", ["create"],
                                           {"role": "sb12-worker-task", "policy_arn": "arn:aws:iam::aws:policy/AdministratorAccess"})]
        self.assert_fail(plan(changes), "--allow-noop", expect="is not in the allowlist")

    def test_open_ingress_fails(self):
        changes = noop_changes() + [change("aws_vpc_security_group_ingress_rule.open", "aws_vpc_security_group_ingress_rule", ["create"],
                                           {"region": REGION, "cidr_ipv4": "0.0.0.0/0", "tags": {"Name": "sb12-open"}})]
        self.assert_fail(plan(changes), "--allow-noop", expect="ingress from 0.0.0.0/0 is not allowed")

    def test_wildcard_allow_in_known_policy_fails(self):
        bad = json.dumps({"Statement": [{"Sid": "All", "Effect": "Allow", "Action": "s3:*", "Resource": "*"}]})
        changes = noop_changes() + [change("aws_iam_role_policy.bad", "aws_iam_role_policy", ["create"],
                                           {"name": "sb12-bad", "role": "sb12-worker-task", "policy": bad})]
        self.assert_fail(plan(changes), "--allow-noop", expect="allows wildcard action s3:*")

    def test_wrong_account_fails(self):
        doc = plan(noop_changes())
        doc["prior_state"]["values"]["root_module"]["resources"][0]["values"]["account_id"] = "000000000000"
        self.assert_fail(doc, "--allow-noop", expect="caller account is '000000000000'")


if __name__ == "__main__":
    unittest.main(verbosity=2)
