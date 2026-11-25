#!/usr/bin/env python3
"""Offline tests for readback_kms.py (BORD-1113). Stdlib only, no AWS call.

Run: python3 infra/aws/scripts/test_readback_kms.py
"""

import contextlib
import copy
import io
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import readback_kms as rb  # noqa: E402

CONTEXT = {
    "ForAllValues:StringEquals": {"kms:EncryptionContextKeys": ["purpose", "workspace_id", "secret_kind"]},
    "StringEquals": {"kms:EncryptionContext:purpose": "sb12-tenant-secret"},
}


def planned_policy(vercel=True):
    """The key policy as aws_iam_policy_document renders it (descending actions, scalar for one value)."""
    v = [f"{rb.ROLE}sb12-vercel-secrets"] if vercel else []
    return {"Version": "2012-10-17", "Statement": [
        {"Sid": "KeyAdministration", "Effect": "Allow", "Principal": {"AWS": rb.OPERATOR_ROLE_ARN},
         "Action": sorted(rb.ADMIN_ACTIONS, reverse=True), "Resource": "*"},
        {"Sid": "DecryptTenantSecrets", "Effect": "Allow", "Action": "kms:Decrypt", "Resource": "*", "Condition": CONTEXT,
         "Principal": {"AWS": [f"{rb.ROLE}sb12-worker-task", *v] if v else f"{rb.ROLE}sb12-worker-task"}},
        {"Sid": "EncryptTenantSecrets", "Effect": "Allow", "Action": "kms:GenerateDataKey", "Resource": "*", "Condition": CONTEXT,
         "Principal": {"AWS": [*v, f"{rb.ROLE}sb12-tenant-secrets-migrator"] if v else f"{rb.ROLE}sb12-tenant-secrets-migrator"}},
    ]}


def failed(document, vercel=True):
    report = rb.Report()
    rb.check_key_policy(report, json.dumps(document), vercel_enabled=vercel)
    return sorted(c["id"] for c in report.checks if not c["ok"])


def plan_doc(policy=None, rotation=365):
    def rc(address, after):
        return {"address": address, "mode": "managed", "change": {"actions": ["create"], "after": after}}
    key = dict(rb.KEY_ATTRIBUTES, rotation_period_in_days=rotation, policy=json.dumps(policy or planned_policy()))
    return {"resource_changes": [
        rc("aws_kms_key.tenant_secrets", key),
        rc("aws_kms_alias.tenant_secrets", {"name": rb.ALIAS}),
        rc("aws_iam_role.vercel_secrets[0]", {"assume_role_policy": json.dumps(rb.VERCEL_TRUST), "max_session_duration": 3600}),
        rc("aws_iam_role.tenant_secrets_migrator", {"assume_role_policy": json.dumps(rb.MIGRATOR_TRUST), "max_session_duration": 3600}),
    ]}


class ReadbackKmsTest(unittest.TestCase):
    def test_planned_policy_shape_matches_spec(self):
        self.assertEqual(failed(planned_policy()), [])
        self.assertEqual(failed(planned_policy(vercel=False), vercel=False), [])
        self.assertIn("key_policy.statements", failed(planned_policy(vercel=False), vercel=True))

    def test_root_statement_fails(self):
        doc = planned_policy()
        doc["Statement"].append({"Sid": "EnableIamUserPermissions", "Effect": "Allow", "Action": "kms:*", "Resource": "*",
                                 "Principal": {"AWS": f"arn:aws:iam::{rb.ACCOUNT}:root"}})
        self.assertEqual(failed(doc), ["key_policy.no_root_or_foreign_principal", "key_policy.statements"])

    def test_admin_with_crypto_action_fails(self):
        doc = planned_policy()
        doc["Statement"][0]["Action"].append("kms:Decrypt")
        self.assertEqual(failed(doc), ["key_policy.admin_has_no_crypto", "key_policy.statements"])

    def test_extra_principal_or_condition_change_fails(self):
        doc = planned_policy()
        doc["Statement"][1]["Principal"]["AWS"].append(f"{rb.ROLE}sb12-vercel-media")
        self.assertEqual(failed(doc), ["key_policy.statements"])
        doc = planned_policy()
        doc["Statement"][2]["Condition"] = {"StringEquals": CONTEXT["StringEquals"]}
        self.assertEqual(failed(doc), ["key_policy.statements"])

    def test_negative_result_accepts_access_denied_only(self):
        denied = "An error occurred (AccessDeniedException) when calling the GenerateDataKey operation: ..."
        self.assertEqual(rb.negative_result(254, denied), (True, "AccessDeniedException"))
        self.assertEqual(rb.negative_result(254, "An error occurred (NotFoundException) when ...")[0], False)
        self.assertEqual(rb.negative_result(0, "")[0], False)

    def run_check_plan(self, doc):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
            json.dump(doc, handle)
            path = handle.name
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                return rb.main(["--check-plan", path])
        finally:
            os.unlink(path)

    def test_check_plan_offline(self):
        self.assertEqual(self.run_check_plan(plan_doc()), 0)
        self.assertEqual(self.run_check_plan(plan_doc(rotation=90)), 1)
        trust = copy.deepcopy(rb.VERCEL_TRUST)
        trust["Statement"][0]["Condition"] = {"StringLike": trust["Statement"][0]["Condition"]["StringEquals"]}
        doc = plan_doc()
        doc["resource_changes"][2]["change"]["after"]["assume_role_policy"] = json.dumps(trust)
        self.assertEqual(self.run_check_plan(doc), 1)


if __name__ == "__main__":
    unittest.main(verbosity=2)
