#!/usr/bin/env python3
"""Public CLI tests of the R1 wrapper, using a local Terraform-show double, never a provider."""

import copy
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile

from test_review_cognito_plan import (
    ACCOUNT, CLIENT, FAKE_CLIENT_SECRET, FUNCTION, HERE, OIDC, POOL, REGION, ZIP_BYTES,
    ZIP_PATH, ZIP_SHA256, after, change, cognito_plan, entry,
)

SCRIPTS = Path(HERE)
SES = "aws_sesv2_email_identity.cognito"
OIDC_DEP = "aws_iam_openid_connect_provider.vercel[0]"
BOUNDARY = "terraform_data.boundary_guard"
OIDC_ARN = f"arn:aws:iam::{ACCOUNT}:oidc-provider/{OIDC}"
OUTPUT_UNKNOWN = dict.fromkeys(("admin_role_arn", "app_client_id", "identity_secret_arn", "issuer",
                                "triggers_function_arn", "user_pool_arn", "user_pool_id"), True)
TARGETS = sorted([c["address"] for c in cognito_plan()["resource_changes"]
                  if c["change"]["actions"] == ["create"]] + [SES])


def targeted_plan():
    plan = cognito_plan()
    plan["complete"] = False
    plan["resource_changes"].remove(entry(plan, "aws_vpc.main"))
    plan["resource_changes"].append(change(BOUNDARY, ["no-op"], {"id": "fixture"}))
    for address in (OIDC_DEP, BOUNDARY):
        c = entry(plan, address)["change"]
        c["before"] = copy.deepcopy(c["after"])
        c["before_sensitive"] = c["after_sensitive"]
    plan["output_changes"] = {
        "cognito": {"actions": ["create"], "before": None,
                    "after": {"ses_dkim_tokens": None, "triggers_log_group": "/sb12/lambda/cognito-triggers"},
                    "after_unknown": dict(OUTPUT_UNKNOWN), "before_sensitive": False, "after_sensitive": False},
        "vercel_oidc_provider_arn": {"actions": ["no-op"], "before": OIDC_ARN, "after": OIDC_ARN,
                                    "after_unknown": False, "before_sensitive": False, "after_sensitive": False},
    }
    checks = [POOL, "aws_iam_role.vercel_cognito_admin", BOUNDARY]
    checks += [f"var.{v}" for v in plan["variables"] if v.startswith("cognito_")]
    plan["checks"] = [{"address": {"to_display": name}, "status": "pass",
                       "instances": [{"address": {"to_display": name}, "status": "pass"}]}
                      for name in checks]
    return plan


def text_field(number, value):
    # Only the small, single-byte fields needed by these synthetic envelopes.
    encoded = value.encode()
    return bytes((number * 8 + 2, len(encoded))) + encoded


class TargetedReviewTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.infra = self.root / "infra/aws"
        self.foundation = self.infra / "foundation"
        self.foundation.mkdir(parents=True)
        self.scripts = self.infra / "scripts"
        self.scripts.mkdir()
        for file in ("review_plan.py", "review_cognito_plan.py", "review_cognito_r1.py"):
            source = SCRIPTS / file
            if source.exists():  # permits RED on the pre-fix gate
                shutil.copyfile(source, self.scripts / file)
        self.hcl = {"cognito.tf": '# Synthetic fixture\n', ".terraform.lock.hcl": '# Synthetic lock\n'}
        for name, text in self.hcl.items():
            (self.foundation / name).write_text(text)
        self.zip = self.foundation / ZIP_PATH
        self.zip.parent.mkdir(parents=True)
        self.zip.write_bytes(ZIP_BYTES)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.terraform = self.bin / "terraform"
        self.terraform.write_text(
            f"#!{sys.executable}\n"
            "import os, pathlib, sys\n"
            "if sys.argv[1:3] != ['show', '-json'] or len(sys.argv) != 4 or 'TF_CLI_ARGS_show' in os.environ:\n"
            "    sys.exit(2)\n"
            "sys.stdout.buffer.write((pathlib.Path.cwd() / 'fixture-show.json').read_bytes())\n"
        )
        self.terraform.chmod(0o700)
        self.saved = self.root / "fixture.tfplan"

    def review(self, plan, *flags, targets=TARGETS, metadata=b"", use_zip=True, embedded=None):
        (self.foundation / "fixture-show.json").write_text(json.dumps(plan))
        version = text_field(14, plan.get("terraform_version", "1.11.4"))
        with zipfile.ZipFile(self.saved, "w") as archive:
            archive.writestr("tfplan", b"\x08\x03" + version + b"".join(text_field(5, t) for t in targets) + metadata)
            archive.writestr("tfconfig/modules.json", '[{"Key":"","Dir":"."}]')
            archive.writestr("tfconfig/m-/cognito.tf", self.hcl["cognito.tf"] if embedded is None else embedded)
            archive.writestr(".terraform.lock.hcl", self.hcl[".terraform.lock.hcl"])
        command = [sys.executable, str(self.scripts / "review_cognito_plan.py"), str(self.saved),
                   "--mode", "targeted-create", "--expect-zip-sha256", ZIP_SHA256, *flags]
        if use_zip:
            command.extend(("--zip", str(self.zip)))
        return subprocess.run(command, cwd=self.foundation, capture_output=True, text=True,
                              env={**os.environ, "PATH": f"{self.bin}:{os.environ['PATH']}",
                                   "TF_CLI_ARGS_show": "-invalid-fixture-argument"})

    def reject(self, plan, expect, *flags, **kwargs):
        result = self.review(plan, *flags, **kwargs)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn(expect, result.stderr)
        return result

    def test_exact_targeted_create_passes(self):
        result = self.review(targeted_plan(), targets=list(reversed(TARGETS)))
        self.assertEqual(result.returncode, 0, result.stderr)
        summary = json.loads(result.stdout)
        self.assertEqual(summary["verdict"], "PASS")
        self.assertTrue(summary["zip"]["file_is_plan_filename"])
        self.assertEqual(summary["target_count"], 11)

    def test_actual_targets_not_inferred_from_json(self):
        for targets in ([], [t for t in TARGETS if t != SES], TARGETS + [SES],
                        TARGETS + ["aws_ecs_service.postgrest"], [t if t != SES else f"{SES}[0]" for t in TARGETS]):
            with self.subTest(targets=targets):
                self.reject(targeted_plan(), "exact Cognito R1 targets", targets=targets)

    def test_binary_scope_and_config(self):
        for metadata in (text_field(16, FUNCTION), b"\x88\x01\x02", b"\xda\x01\x00", b"\xe2\x01\x00", b"\xff"):
            with self.subTest(metadata=metadata):
                self.reject(targeted_plan(), "saved plan metadata", metadata=metadata)
        self.reject(targeted_plan(), "embedded foundation configuration", embedded="changed HCL")

    def test_flags_and_mutations(self):
        for key, value in (("applyable", False), ("complete", True), ("errored", True), ("applyable", 1),
                           ("complete", None), ("format_version", "2.0")):
            with self.subTest(key=key, value=value):
                self.reject(dict(targeted_plan(), **{key: value}), "targeted plan flags")
        for key in ("resource_drift", "deferred_changes"):
            self.reject(dict(targeted_plan(), **{key: [{}]}), "drift or deferred changes")
        for alteration in ({"importing": {}}, {"generated_config": "fixture"}, {"actions": ["delete", "create"]}):
            plan = targeted_plan()
            entry(plan, POOL)["change"].update(alteration)
            self.reject(plan, "targeted resource changes")
        for alteration in ({"previous_address": "old"}, {"deposed": "00000001"}, {"mode": "other"}):
            plan = targeted_plan()
            entry(plan, POOL).update(alteration)
            self.reject(plan, "targeted resource changes")

    def test_exact_resources_dependencies_and_reads(self):
        create = change(f"{SES}[0]", ["create"], {})
        extra = change("aws_ecs_service.postgrest", ["no-op"], {})
        duplicate = copy.deepcopy(entry(targeted_plan(), POOL))
        for append in (create, extra, duplicate, change("data.aws_iam_policy_document.other", ["read"], {})):
            plan = targeted_plan()
            plan["resource_changes"].append(append)
            self.reject(plan, "targeted resource changes")
        for address in TARGETS[:-1] + [OIDC_DEP, BOUNDARY, "data.aws_iam_policy_document.cognito_triggers"]:
            plan = targeted_plan()
            plan["resource_changes"].remove(entry(plan, address))
            self.reject(plan, "targeted resource changes")
        plan = targeted_plan()
        entry(plan, BOUNDARY)["change"]["after"] = {"id": "changed"}
        self.reject(plan, "targeted resource changes")
        plan = targeted_plan()
        entry(plan, "data.aws_iam_policy_document.cognito_triggers")["action_reason"] = "read_because_dependency_pending"
        self.reject(plan, "targeted resource changes")

    def test_exact_outputs(self):
        plan = targeted_plan()
        del plan["output_changes"]["cognito"]
        self.reject(plan, "targeted output changes")
        for name in ("outbox_doorbell_queue_url_template", "postgrest_internal_url"):
            for actions in (["create"], ["no-op"]):
                plan = targeted_plan()
                plan["output_changes"][name] = {"actions": actions}
                self.reject(plan, "targeted output changes")
        for key, value in (("after", {"ses_dkim_tokens": ["unexpected"]}), ("after_unknown", True),
                           ("after_unknown", {**OUTPUT_UNKNOWN, "app_client_id": False}), ("after_sensitive", True)):
            plan = targeted_plan()
            plan["output_changes"]["cognito"][key] = value
            self.reject(plan, "targeted output changes")
        plan = targeted_plan()
        plan["output_changes"]["vercel_oidc_provider_arn"]["after"] = "wrong"
        self.reject(plan, "targeted output changes")

    def test_zip_path_and_bytes_are_both_required(self):
        self.reject(targeted_plan(), "requires --zip", use_zip=False)
        other = self.root / "identical-copy.zip"
        other.write_bytes(ZIP_BYTES)
        self.reject(targeted_plan(), "must be the plan filename", "--zip", str(other), use_zip=False)
        self.zip.write_bytes(b"wrong bytes")
        self.reject(targeted_plan(), "ZIP digest")

    def test_scope_flags_and_checks(self):
        for flag in ("--allow-ses-identity", "--allow-other-zip-path"):
            self.reject(targeted_plan(), "not supported in targeted-create", flag)
        plan = targeted_plan()
        plan["checks"][0]["status"] = "unknown"
        self.reject(plan, "targeted check results")
        plan = targeted_plan()
        plan["variables"]["cognito_ses_identity_domain"]["value"] = "example.invalid"
        self.reject(plan, "count-zero SES")

    def test_semantic_checks_and_real_base_gate_still_run(self):
        plan = targeted_plan()
        after(plan, POOL)["region"] = "us-east-1"
        self.reject(plan, "base gate rejected")
        plan = targeted_plan()
        after(plan, POOL)["deletion_protection"] = "INACTIVE"
        self.reject(plan, "Cognito semantic checks failed")

    def test_developer_email_is_explicit_and_matches_inputs(self):
        plan = targeted_plan()
        site = "https://preview.example.invalid"
        arn = f"arn:aws:ses:{REGION}:{ACCOUNT}:identity/example.invalid"
        sender = "sender@example.invalid"
        for name, value in {"cognito_site_url": site, "cognito_identity_endpoint": f"{site}/api/internal/cognito/identity",
                            "cognito_ses_identity_arn": arn, "cognito_email_from": sender}.items():
            plan["variables"][name]["value"] = value
        email = after(plan, POOL)["email_configuration"][0]
        email.update(email_sending_account="DEVELOPER", source_arn=arn, from_email_address=sender)
        self.reject(plan, "requires COGNITO_DEFAULT or explicit")
        result = self.review(plan, "--allow-developer-email")
        self.assertEqual(result.returncode, 0, result.stderr)
        email["from_email_address"] = "other@example.invalid"
        self.reject(plan, "must match the explicit SES ARN and From", "--allow-developer-email")
        plan["variables"]["cognito_site_url"]["value"] = "https://other.example.invalid"
        self.reject(plan, "endpoint must match the site origin", "--allow-developer-email")

    def test_summary_is_private_and_does_not_echo_artifact_values(self):
        plan = targeted_plan()
        plan["variables"]["cognito_fixture_token"] = {"value": FAKE_CLIENT_SECRET}
        plan["configuration"]["root_module"]["variables"]["cognito_fixture_token"] = {"sensitive": True}
        output = self.root / "summary.json"
        result = self.review(plan, "--summary-out", str(output))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(output.stat().st_mode & 0o777, 0o600)
        self.assertNotIn(FAKE_CLIENT_SECRET, result.stdout + result.stderr + output.read_text())
        self.assertEqual(json.loads(output.read_text())["sensitive_values_in_plan_json"], 1)
        self.reject(plan, "could not read or review", "--summary-out", str(output))

    def test_secrets_do_not_leave_failed_review(self):
        plan = targeted_plan()
        # Malformed provider-shaped values used to risk escaping in error diagnostics.
        after(plan, CLIENT)["client_secret"] = FAKE_CLIENT_SECRET
        result = self.reject(plan, "client secret must be computed")
        self.assertNotIn(FAKE_CLIENT_SECRET, result.stdout + result.stderr)
        plan = targeted_plan()
        after(plan, CLIENT)["name"] = FAKE_CLIENT_SECRET  # real base gate would echo it
        result = self.reject(plan, "base gate rejected")
        self.assertNotIn(FAKE_CLIENT_SECRET, result.stdout + result.stderr)
        self.terraform.write_text(f"#!{sys.executable}\nimport sys\nprint({FAKE_CLIENT_SECRET!r}, file=sys.stderr)\nsys.exit(1)\n")
        result = self.reject(targeted_plan(), "offline terraform show failed")
        self.assertNotIn(FAKE_CLIENT_SECRET, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
