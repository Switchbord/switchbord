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

    # BORD-1109: Vercel OIDC federation for the media bucket (vercel_media_access.tf).
    def test_vercel_media_access_creates_pass(self):
        self.assert_pass(plan(noop_changes() + vercel_media_creates()), "--allow-noop")

    def test_trust_wildcard_sub_with_string_like_fails(self):
        trust = vercel_trust(sub_operator="StringLike", subs=["owner:switchbord:project:*:environment:production"])
        self.assert_fail(plan(noop_changes() + vercel_media_creates(trust)), "--allow-noop",
                         expect="matches oidc.vercel.com/switchbord:sub with StringLike")

    def test_trust_wildcard_sub_in_string_equals_fails(self):
        trust = vercel_trust(subs=["owner:switchbord:project:switchbord-app:environment:*"])
        self.assert_fail(plan(noop_changes() + vercel_media_creates(trust)), "--allow-noop",
                         expect="has a wildcard or empty value in oidc.vercel.com/switchbord:sub")

    def test_trust_sub_with_if_exists_operator_fails(self):
        trust = vercel_trust(sub_operator="StringEqualsIfExists")
        self.assert_fail(plan(noop_changes() + vercel_media_creates(trust)), "--allow-noop",
                         expect="with StringEqualsIfExists; only StringEquals is allowed")

    def test_trust_without_sub_or_aud_fails(self):
        self.assert_fail(plan(noop_changes() + vercel_media_creates(vercel_trust(subs=None))), "--allow-noop",
                         expect="does not pin oidc.vercel.com/switchbord:sub")
        self.assert_fail(plan(noop_changes() + vercel_media_creates(vercel_trust(aud=None))), "--allow-noop",
                         expect="does not pin oidc.vercel.com/switchbord:aud")

    def test_trust_foreign_audience_or_issuer_fails(self):
        self.assert_fail(plan(noop_changes() + vercel_media_creates(vercel_trust(aud="sts.amazonaws.com"))),
                         "--allow-noop", expect="allows audience 'sts.amazonaws.com'")
        trust = vercel_trust(federated="arn:aws:iam::311011099108:oidc-provider/oidc.vercel.com")
        self.assert_fail(plan(noop_changes() + vercel_media_creates(trust)), "--allow-noop",
                         expect="not an allowlisted OIDC provider")

    def test_web_identity_without_federated_principal_fails(self):
        trust = json.dumps({"Version": "2012-10-17", "Statement": [{
            "Sid": "Open", "Effect": "Allow", "Action": "sts:AssumeRoleWithWebIdentity", "Principal": {"AWS": "arn:aws:iam::311011099108:root"}}]})
        self.assert_fail(plan(noop_changes() + vercel_media_creates(trust)), "--allow-noop",
                         expect="allows web identity without a Federated principal")

    def test_oidc_provider_outside_allowlist_fails(self):
        creates = vercel_media_creates()
        creates[0]["change"]["after"]["url"] = "https://gitlab.com"
        self.assert_fail(plan(noop_changes() + creates), "--allow-noop", expect="is not allowlisted")
        creates = vercel_media_creates()
        creates[0]["change"]["after"]["client_id_list"] = ["sts.amazonaws.com"]
        self.assert_fail(plan(noop_changes() + creates), "--allow-noop",
                         expect="OIDC client id 'sts.amazonaws.com' is not allowlisted")

    # GitHub Actions OIDC for worker image deploys (github_worker_deploy.tf).
    def test_github_worker_deploy_creates_pass(self):
        self.assert_pass(plan(noop_changes() + github_worker_deploy_creates()), "--allow-noop")

    def test_github_trust_other_ref_or_event_fails(self):
        for sub in ("repo:Switchbord/switchbord:pull_request",
                    "repo:Switchbord/switchbord:ref:refs/heads/dev",
                    "repo:Switchbord/switchbord:environment:production",
                    "repo:someone-else/switchbord:ref:refs/heads/main"):
            self.assert_fail(plan(noop_changes() + github_worker_deploy_creates(github_trust(subs=[sub]))),
                             "--allow-noop", expect=f"allows subject {sub!r}")

    def test_github_trust_wildcard_sub_fails(self):
        trust = github_trust(sub_operator="StringLike", subs=["repo:Switchbord/switchbord:*"])
        self.assert_fail(plan(noop_changes() + github_worker_deploy_creates(trust)), "--allow-noop",
                         expect="matches token.actions.githubusercontent.com:sub with StringLike")

    def test_github_trust_foreign_audience_fails(self):
        trust = github_trust(aud="https://github.com/Switchbord")
        self.assert_fail(plan(noop_changes() + github_worker_deploy_creates(trust)), "--allow-noop",
                         expect="allows audience 'https://github.com/Switchbord'")

    def test_star_resource_for_register_task_definition_fails(self):
        creates = github_worker_deploy_creates()
        policy = json.loads(creates[2]["change"]["after"]["policy"])
        policy["Statement"].append({"Sid": "AnyFamily", "Effect": "Allow", "Action": "ecs:RegisterTaskDefinition", "Resource": "*"})
        creates[2]["change"]["after"]["policy"] = json.dumps(policy)
        self.assert_fail(plan(noop_changes() + creates), "--allow-noop",
                         expect="statement AnyFamily allows Resource '*' for ['ecs:RegisterTaskDefinition']")

    def test_star_resource_beyond_task_definitions_fails(self):
        creates = github_worker_deploy_creates()
        policy = json.loads(creates[2]["change"]["after"]["policy"])
        policy["Statement"].append({"Sid": "TooBroad", "Effect": "Allow", "Action": "ecs:UpdateService", "Resource": "*"})
        creates[2]["change"]["after"]["policy"] = json.dumps(policy)
        self.assert_fail(plan(noop_changes() + creates), "--allow-noop",
                         expect="statement TooBroad allows Resource '*' for ['ecs:UpdateService']")

    def test_vercel_media_delete_needs_flag(self):
        deletes = [change(c["address"], c["type"], ["delete"], None) for c in vercel_media_creates()]
        self.assert_fail(plan(noop_changes() + deletes), "--allow-noop",
                         expect="aws_iam_role.vercel_media[0]: action ['delete'] is not allowed")
        self.assert_pass(plan(noop_changes() + deletes), "--allow-noop", "--allow-vercel-media-delete")
        # The flag is scoped to the slice: it never lets another delete through.
        other = deletes + [change("aws_iam_role.worker_task", "aws_iam_role", ["delete"], None)]
        self.assert_fail(plan(noop_changes() + other), "--allow-noop", "--allow-vercel-media-delete",
                         expect="aws_iam_role.worker_task: action ['delete'] is not allowed")

    # Review N1: the gate itself pins "Production only". Exact but non-production subjects and
    # policy variables (`${<issuer>:sub}` equals every token's own sub, so it trusts any
    # deployment) contain no wildcard, so the operator/wildcard checks alone let them through.
    def test_trust_non_production_subject_fails(self):
        preview = "owner:switchbord:project:switchbord-app:environment:preview"
        for subs in ([preview], VERCEL_SUBS + [preview],
                     ["owner:switchbord:project:switchbord-web:environment:production"]):
            self.assert_fail(plan(noop_changes() + vercel_media_creates(vercel_trust(subs=subs))), "--allow-noop",
                             expect=f"allows subject {subs[-1]!r}, not an allowlisted Production subject")

    def test_trust_policy_variable_fails(self):
        trust = vercel_trust(subs=[f"${{{VERCEL_HOST}:sub}}"])
        self.assert_fail(plan(noop_changes() + vercel_media_creates(trust)), "--allow-noop",
                         expect=f"uses a policy variable in {VERCEL_HOST}:sub")
        trust = vercel_trust(aud=f"${{{VERCEL_HOST}:aud}}")
        self.assert_fail(plan(noop_changes() + vercel_media_creates(trust)), "--allow-noop",
                         expect=f"uses a policy variable in {VERCEL_HOST}:aud")

    def test_trust_string_like_wildcard_next_to_exact_subjects_fails(self):
        trust = json.loads(vercel_trust())
        trust["Statement"][0]["Condition"]["StringLike"] = {
            f"{VERCEL_HOST}:sub": "owner:switchbord:project:*:environment:*"}
        self.assert_fail(plan(noop_changes() + vercel_media_creates(json.dumps(trust))), "--allow-noop",
                         expect=f"matches {VERCEL_HOST}:sub with StringLike; only StringEquals is allowed")

    # ADR q §11 (BORD-1110): HTTP API + Lambda ingress through the shared gate. Integrations, routes and
    # Lambda permissions have no name or tags in the AWS API, an HTTP API's default stage is literally
    # "$default", and a Lambda's `role` is its execution role ARN. Without these rules every later plan
    # of the shared root fails on those no-op entries.
    def review_summary(self, plan_doc, *flags):
        with tempfile.TemporaryDirectory() as tmp:
            path, out = os.path.join(tmp, "plan.json"), os.path.join(tmp, "summary.json")
            with open(path, "w") as handle:
                json.dump(plan_doc, handle)
            result = subprocess.run([sys.executable, SCRIPT, path, "--summary-out", out, *flags],
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            with open(out) as handle:
                return json.load(handle)

    def test_ingress_creates_pass(self):
        self.assert_pass(plan(noop_changes() + ingress_changes()), "--allow-noop")

    def test_ingress_noops_pass_in_later_plans(self):
        self.assert_pass(plan(noop_changes() + ingress_changes(["no-op"])), "--allow-noop")

    def test_unknown_permission_source_arn_is_deferred_to_readback(self):
        summary = self.review_summary(plan(noop_changes() + ingress_changes()), "--allow-noop")
        self.assertEqual(summary["verdict"], "PASS")
        self.assertIn("aws_lambda_permission.ingress_api[0].source_arn", summary["policies_deferred_to_readback"])

    def test_lambda_permission_without_source_arn_fails(self):
        for actions in (["create"], ["no-op"]):
            for missing in (None, ""):
                changes = ingress_changes(actions)
                permission = changes[PERMISSION]["change"]
                permission["after_unknown"].pop("source_arn", None)
                permission["after"]["source_arn"] = missing
                self.assert_fail(plan(noop_changes() + changes), "--allow-noop",
                                 expect="aws_lambda_permission.ingress_api[0]: source_arn must be set")

    def test_lambda_permission_wildcard_source_arn_fails(self):
        for bad in ("*", "not-an-arn", f"arn:aws:execute-api:*:{ACCOUNT}:a1b2c3d4e5/*/*/webhooks/*",
                    f"arn:aws:execute-api:{REGION}:*:*/*/*/*", f"arn:aws:execute-api:{REGION}:{ACCOUNT}:"):
            changes = ingress_changes(["no-op"])
            changes[PERMISSION]["change"]["after"]["source_arn"] = bad
            self.assert_fail(plan(noop_changes() + changes), "--allow-noop",
                             expect=f"aws_lambda_permission.ingress_api[0]: source_arn {bad!r} must be an ARN")

    def test_lambda_permission_principal_must_be_an_aws_service(self):
        for principal in ("*", ACCOUNT, f"arn:aws:iam::{ACCOUNT}:root", "*.amazonaws.com",
                          "apigateway.amazonaws.com.example.org", "amazonaws.com"):
            changes = ingress_changes()
            changes[PERMISSION]["change"]["after"]["principal"] = principal
            self.assert_fail(plan(noop_changes() + changes), "--allow-noop",
                             expect=f"aws_lambda_permission.ingress_api[0]: principal {principal!r} is not an AWS service principal")
        changes = ingress_changes()
        unknown(changes[PERMISSION], "principal")
        self.assert_fail(plan(noop_changes() + changes), "--allow-noop",
                         expect="aws_lambda_permission.ingress_api[0]: principal None is not an AWS service principal")

    def test_stage_name_other_than_exact_default_needs_prefix(self):
        for name in ("prod", "$Default", "$default-x", " $default"):
            changes = ingress_changes()
            changes[STAGE]["change"]["after"]["name"] = name
            self.assert_fail(plan(noop_changes() + changes), "--allow-noop",
                             expect=f"aws_apigatewayv2_stage.ingress[0]: name {name!r} lacks the sb12 prefix")
        # "$default" is allowed for aws_apigatewayv2_stage only.
        changes = ingress_changes()
        changes[0]["change"]["after"]["name"] = "$default"
        self.assert_fail(plan(noop_changes() + changes), "--allow-noop",
                         expect="aws_apigatewayv2_api.ingress[0]: name '$default' lacks the sb12 prefix")

    def test_default_stage_still_needs_an_sb12_name_tag(self):
        changes = ingress_changes()
        del changes[STAGE]["change"]["after"]["tags"]
        self.assert_fail(plan(noop_changes() + changes), "--allow-noop",
                         expect="aws_apigatewayv2_stage.ingress[0]: no sb12 name, bucket, identifier or Name tag")

    def test_lambda_role_arn_must_be_an_sb12_role_of_this_account(self):
        for role, expect in (
            (f"arn:aws:iam::{ACCOUNT}:role/OtherRole", "name 'OtherRole' lacks the sb12 prefix"),
            (f"arn:aws:iam::{ACCOUNT}:role/service-role/other", "name 'other' lacks the sb12 prefix"),
            ("arn:aws:iam::000000000000:role/sb12-ingress-lambda", "is not an IAM role ARN of account 311011099108"),
            (f"arn:aws:iam::{ACCOUNT}:user/sb12-ingress-lambda", "is not an IAM role ARN of account 311011099108"),
        ):
            changes = ingress_changes(["no-op"])
            changes[FUNCTION]["change"]["after"]["role"] = role
            self.assert_fail(plan(noop_changes() + changes), "--allow-noop",
                             expect=f"aws_lambda_function.ingress[0]: {'name' if 'name' in expect else 'role'}")
            self.assert_fail(plan(noop_changes() + changes), "--allow-noop", expect=expect)

    def test_function_url_must_use_iam_auth(self):
        for auth in ("NONE", None):
            url = change("aws_lambda_function_url.ingress[0]", "aws_lambda_function_url", ["create"],
                         {"region": REGION, "function_name": "sb12-ingress", "authorization_type": auth})
            self.assert_fail(plan(noop_changes() + [url]), "--allow-noop",
                             expect=f"aws_lambda_function_url.ingress[0]: authorization_type {auth!r}")


VERCEL_HOST = "oidc.vercel.com/switchbord"
VERCEL_SUBS = [
    "owner:switchbord:project:switchbord-api:environment:production",
    "owner:switchbord:project:switchbord-app:environment:production",
]
VERCEL_MEDIA_POLICY = json.dumps({"Version": "2012-10-17", "Statement": [{
    "Sid": "MediaObjects", "Effect": "Allow", "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
    "Resource": "arn:aws:s3:::sb12-media-311011099108-eu-south-1/*"}]})


def vercel_trust(aud: "str | None" = "https://vercel.com/switchbord", subs: "list[str] | None" = VERCEL_SUBS,
                 sub_operator="StringEquals", federated=f"arn:aws:iam::{ACCOUNT}:oidc-provider/{VERCEL_HOST}"):
    """Trust policy as aws_iam_policy_document renders it (a single value is a string)."""
    conditions = {}
    if aud is not None:
        conditions.setdefault("StringEquals", {})[f"{VERCEL_HOST}:aud"] = aud
    if subs is not None:
        conditions.setdefault(sub_operator, {})[f"{VERCEL_HOST}:sub"] = subs
    return json.dumps({"Version": "2012-10-17", "Statement": [{
        "Sid": "VercelProductionWebIdentity", "Effect": "Allow", "Action": "sts:AssumeRoleWithWebIdentity",
        "Principal": {"Federated": federated}, "Condition": conditions}]})


def vercel_media_creates(trust=None):
    return [
        change("aws_iam_openid_connect_provider.vercel[0]", "aws_iam_openid_connect_provider", ["create"], {
            "url": f"https://{VERCEL_HOST}", "client_id_list": ["https://vercel.com/switchbord"],
            "tags": {"Name": "sb12-vercel-oidc"}}),
        change("aws_iam_role.vercel_media[0]", "aws_iam_role", ["create"], {
            "name": "sb12-vercel-media", "assume_role_policy": trust or vercel_trust(), "max_session_duration": 7200,
            "tags": {"Name": "sb12-vercel-media"}}),
        change("aws_iam_role_policy.vercel_media[0]", "aws_iam_role_policy", ["create"], {
            "name": "sb12-vercel-media", "role": "sb12-vercel-media", "policy": VERCEL_MEDIA_POLICY}),
    ]


GITHUB_HOST = "token.actions.githubusercontent.com"
GITHUB_SUBS = ["repo:Switchbord/switchbord:ref:refs/heads/main"]
GITHUB_DEPLOY_POLICY = json.dumps({"Version": "2012-10-17", "Statement": [
    {"Sid": "EcrAuth", "Effect": "Allow", "Action": "ecr:GetAuthorizationToken", "Resource": "*"},
    {"Sid": "EcrWorkerRepository", "Effect": "Allow",
     "Action": ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:CompleteLayerUpload", "ecr:DescribeImages",
                "ecr:GetDownloadUrlForLayer", "ecr:InitiateLayerUpload", "ecr:PutImage", "ecr:UploadLayerPart"],
     "Resource": f"arn:aws:ecr:{REGION}:{ACCOUNT}:repository/sb12-worker"},
    {"Sid": "DescribeTaskDefinitions", "Effect": "Allow", "Action": "ecs:DescribeTaskDefinition", "Resource": "*"},
    {"Sid": "RegisterWorkerTaskDefinitions", "Effect": "Allow", "Action": "ecs:RegisterTaskDefinition",
     "Resource": f"arn:aws:ecs:{REGION}:{ACCOUNT}:task-definition/sb12-worker:*"},
    {"Sid": "TagWorkerTaskDefinitionsOnRegister", "Effect": "Allow", "Action": "ecs:TagResource",
     "Resource": f"arn:aws:ecs:{REGION}:{ACCOUNT}:task-definition/sb12-worker:*",
     "Condition": {"StringEquals": {"ecs:CreateAction": "RegisterTaskDefinition"}}},
    {"Sid": "DescribeWorkerService", "Effect": "Allow", "Action": "ecs:DescribeServices",
     "Resource": f"arn:aws:ecs:{REGION}:{ACCOUNT}:service/sb12/sb12-worker"},
    {"Sid": "UpdateWorkerService", "Effect": "Allow", "Action": "ecs:UpdateService",
     "Resource": f"arn:aws:ecs:{REGION}:{ACCOUNT}:service/sb12/sb12-worker",
     "Condition": {"ArnLike": {"ecs:task-definition": f"arn:aws:ecs:{REGION}:{ACCOUNT}:task-definition/sb12-worker:*"},
                   "BoolIfExists": {"ecs:enable-execute-command": "false"}}},
    {"Sid": "PassWorkerRoles", "Effect": "Allow", "Action": "iam:PassRole",
     "Resource": [f"arn:aws:iam::{ACCOUNT}:role/sb12-worker-exec", f"arn:aws:iam::{ACCOUNT}:role/sb12-worker-task"],
     "Condition": {"StringEquals": {"iam:PassedToService": "ecs-tasks.amazonaws.com"}}},
]})


def github_trust(aud: "str | None" = "sts.amazonaws.com", subs: "list[str] | None" = GITHUB_SUBS,
                 sub_operator="StringEquals", federated=f"arn:aws:iam::{ACCOUNT}:oidc-provider/{GITHUB_HOST}"):
    """Trust policy as aws_iam_policy_document renders it (a single value is a string)."""
    conditions = {}
    if aud is not None:
        conditions.setdefault("StringEquals", {})[f"{GITHUB_HOST}:aud"] = aud
    if subs is not None:
        conditions.setdefault(sub_operator, {})[f"{GITHUB_HOST}:sub"] = subs[0] if len(subs) == 1 else subs
    return json.dumps({"Version": "2012-10-17", "Statement": [{
        "Sid": "GitHubMainWebIdentity", "Effect": "Allow", "Action": "sts:AssumeRoleWithWebIdentity",
        "Principal": {"Federated": federated}, "Condition": conditions}]})


def github_worker_deploy_creates(trust=None):
    return [
        change("aws_iam_openid_connect_provider.github", "aws_iam_openid_connect_provider", ["create"], {
            "url": f"https://{GITHUB_HOST}", "client_id_list": ["sts.amazonaws.com"],
            "tags": {"Name": "sb12-github-oidc"}}),
        change("aws_iam_role.github_worker_deploy", "aws_iam_role", ["create"], {
            "name": "sb12-github-worker-deploy", "assume_role_policy": trust or github_trust(),
            "max_session_duration": 3600, "tags": {"Name": "sb12-github-worker-deploy"}}),
        change("aws_iam_role_policy.github_worker_deploy", "aws_iam_role_policy", ["create"], {
            "name": "sb12-github-worker-deploy", "role": "sb12-github-worker-deploy", "policy": GITHUB_DEPLOY_POLICY}),
    ]


# ADR q Appendix A ingress.tf (BORD-1110), as `terraform show -json` renders it.
INGRESS_ROLE_ARN = f"arn:aws:iam::{ACCOUNT}:role/sb12-ingress-lambda"
INGRESS_SOURCE_ARN = f"arn:aws:execute-api:{REGION}:{ACCOUNT}:a1b2c3d4e5/*/*/webhooks/*"
STAGE, FUNCTION, PERMISSION = 4, 5, 6  # indexes into ingress_changes()


def unknown(entry, *keys):
    """Mark keys as known only after apply: absent from `after`, true in `after_unknown`."""
    for key in keys:
        entry["change"]["after"].pop(key, None)
        entry["change"]["after_unknown"][key] = True
    return entry


def ingress_changes(actions=None):
    """Create entries by default: the role ARN and the permission's source_arn (built from the API's
    execution_arn) are unknown until apply. With ["no-op"] every value is known, as in later plans."""
    actions = actions or ["create"]
    tags = {"Name": "sb12-ingress", "Issue": "BORD-1110"}
    entries = [
        change("aws_apigatewayv2_api.ingress[0]", "aws_apigatewayv2_api", actions,
               {"region": REGION, "name": "sb12-ingress", "protocol_type": "HTTP", "tags": tags}),
        change("aws_apigatewayv2_integration.ingress[0]", "aws_apigatewayv2_integration", actions,
               {"region": REGION, "integration_type": "AWS_PROXY", "payload_format_version": "2.0"}),
        change('aws_apigatewayv2_route.ingress["POST /webhooks/meta"]', "aws_apigatewayv2_route", actions,
               {"region": REGION, "route_key": "POST /webhooks/meta", "authorization_type": "NONE"}),
        change('aws_apigatewayv2_route.ingress["GET /webhooks/meta"]', "aws_apigatewayv2_route", actions,
               {"region": REGION, "route_key": "GET /webhooks/meta", "authorization_type": "NONE"}),
        change("aws_apigatewayv2_stage.ingress[0]", "aws_apigatewayv2_stage", actions,
               {"region": REGION, "name": "$default", "auto_deploy": True, "tags": tags}),
        change("aws_lambda_function.ingress[0]", "aws_lambda_function", actions,
               {"region": REGION, "function_name": "sb12-ingress", "role": INGRESS_ROLE_ARN, "tags": tags}),
        change("aws_lambda_permission.ingress_api[0]", "aws_lambda_permission", actions,
               {"region": REGION, "action": "lambda:InvokeFunction", "function_name": "sb12-ingress",
                "principal": "apigateway.amazonaws.com", "source_arn": INGRESS_SOURCE_ARN}),
    ]
    if actions == ["create"]:
        unknown(entries[FUNCTION], "role")
        unknown(entries[PERMISSION], "source_arn")
    return entries


if __name__ == "__main__":
    unittest.main(verbosity=2)
