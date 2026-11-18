#!/usr/bin/env python3
"""Fixture tests for review_cognito_plan.py (stdlib only; runs review_plan.py as its base gate).

Run: python3 infra/aws/scripts/test_review_cognito_plan.py
The fixtures mirror the `terraform show -json` shapes of the BORD-1112 Cognito slice with AWS
provider 6.21.0: a create plan (the first apply) and a no-op plan (a re-plan after apply).
Every unsafe variant must FAIL with a specific finding.
"""

import base64
import copy
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.environ.get("REVIEW_COGNITO_PLAN_SCRIPT") or os.path.join(HERE, "review_cognito_plan.py")
COGNITO_TF = os.path.join(HERE, "..", "foundation", "cognito.tf")
ACCOUNT = "311011099108"
REGION = "eu-south-1"
ZIP_SHA256 = hashlib.sha256(b"fixture deployment package").hexdigest()
ZIP_PATH = "../../../apps/cognito-triggers/dist/cognito-triggers.zip"
FUNCTION_ARN = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:sb12-cognito-triggers"
ROLE_ARN = f"arn:aws:iam::{ACCOUNT}:role/sb12-cognito-triggers"
POOL_ID = f"{REGION}_AbCdEf123"
POOL_ARN = f"arn:aws:cognito-idp:{REGION}:{ACCOUNT}:userpool/{POOL_ID}"
SECRET_ARN = f"arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:sb12/cognito/identity-AbC123"
LOG_STREAMS = f"arn:aws:logs:{REGION}:{ACCOUNT}:log-group:/sb12/lambda/cognito-triggers:log-stream:*"
OIDC = "oidc.vercel.com/switchbord"
APP_SUBJECT = "owner:switchbord:project:switchbord-app:environment:production"
API_SUBJECT = "owner:switchbord:project:switchbord-api:environment:production"
ENDPOINT = "https://app.switchbord.ai/api/internal/cognito/identity"
SITE = "https://app.switchbord.ai"
FAKE_CLIENT_SECRET = "FIXTURE-NOT-A-REAL-CLIENT-SECRET"
ADMIN_ACTIONS = ["cognito-idp:AdminDeleteUser", "cognito-idp:AdminGetUser", "cognito-idp:AdminSetUserPassword", "cognito-idp:AdminUserGlobalSignOut"]
ENV_REFS = ["var.cognito_identity_endpoint", "aws_secretsmanager_secret.cognito_identity.arn", "aws_secretsmanager_secret.cognito_identity", "var.cognito_site_url"]

POOL = "aws_cognito_user_pool.users"
CLIENT = "aws_cognito_user_pool_client.app"
FUNCTION = "aws_lambda_function.cognito_triggers"
PERMISSION = "aws_lambda_permission.cognito_triggers"
TRIGGERS_ROLE = "aws_iam_role.cognito_triggers"
TRIGGERS_POLICY = "aws_iam_role_policy.cognito_triggers"
ADMIN_ROLE = "aws_iam_role.vercel_cognito_admin"
ADMIN_POLICY = "aws_iam_role_policy.vercel_cognito_admin"
TRIGGERS_DOC = "data.aws_iam_policy_document.cognito_triggers"
ADMIN_DOC = "data.aws_iam_policy_document.vercel_cognito_admin"


def b64_hash(hex_digest):
    return base64.b64encode(bytes.fromhex(hex_digest)).decode()


def change(address, actions, after, unknown=None, reason=None):
    parts = address.split("[")[0].split(".")
    mode, (rtype, name) = ("data", parts[1:3]) if parts[0] == "data" else ("managed", parts[0:2])
    entry = {"address": address, "mode": mode, "type": rtype, "name": name,
             "change": {"actions": actions, "before": None, "after": after, "after_unknown": unknown or {}}}
    if reason:
        entry["action_reason"] = reason
    return entry


def policy(*statements):
    return json.dumps({"Version": "2012-10-17", "Statement": list(statements)})


def lambda_trust():
    return {"Sid": "LambdaAssumeRole", "Effect": "Allow", "Action": "sts:AssumeRole",
            "Principal": {"Service": "lambda.amazonaws.com"},
            "Condition": {"StringEquals": {"aws:SourceAccount": ACCOUNT}}}


def admin_trust(sub=None):
    sub = APP_SUBJECT if sub is None else sub
    return {"Sid": "VercelAppProductionWebIdentity", "Effect": "Allow", "Action": "sts:AssumeRoleWithWebIdentity",
            "Principal": {"Federated": f"arn:aws:iam::{ACCOUNT}:oidc-provider/{OIDC}"},
            "Condition": {"StringEquals": {f"{OIDC}:aud": "https://vercel.com/switchbord", f"{OIDC}:sub": sub}}}


def doc_statement(sid, actions, resources):
    return {"actions": actions, "condition": [], "effect": "Allow", "not_actions": None, "not_principals": [],
            "not_resources": None, "principals": [], "resources": resources, "sid": sid}


def pool_after():
    return {
        "name": "sb12-users", "region": REGION, "user_pool_tier": "ESSENTIALS", "deletion_protection": "ACTIVE",
        "mfa_configuration": "OFF", "alias_attributes": None, "username_attributes": ["email"],
        "auto_verified_attributes": ["email"], "username_configuration": [{"case_sensitive": False}],
        "admin_create_user_config": [{"allow_admin_create_user_only": False, "invite_message_template": []}],
        "account_recovery_setting": [{"recovery_mechanism": [{"name": "verified_email", "priority": 1}]}],
        "user_attribute_update_settings": [{"attributes_require_verification_before_update": ["email"]}],
        "verification_message_template": [{"default_email_option": "CONFIRM_WITH_CODE"}],
        "password_policy": [{"minimum_length": 8, "password_history_size": None, "require_lowercase": False,
                             "require_numbers": False, "require_symbols": False, "require_uppercase": False,
                             "temporary_password_validity_days": 7}],
        "schema": [{"attribute_data_type": "String", "developer_only_attribute": False, "mutable": False, "name": "uid",
                    "number_attribute_constraints": [], "required": False,
                    "string_attribute_constraints": [{"max_length": "36", "min_length": "36"}]}],
        "lambda_config": [{"create_auth_challenge": None, "custom_email_sender": [], "custom_message": FUNCTION_ARN,
                           "custom_sms_sender": [], "define_auth_challenge": None, "kms_key_id": None,
                           "post_authentication": None, "post_confirmation": FUNCTION_ARN, "pre_authentication": None,
                           "pre_sign_up": FUNCTION_ARN,
                           "pre_token_generation_config": [{"lambda_arn": FUNCTION_ARN, "lambda_version": "V2_0"}],
                           "user_migration": FUNCTION_ARN, "verify_auth_challenge_response": None}],
        "email_configuration": [{"configuration_set": None, "email_sending_account": "COGNITO_DEFAULT",
                                 "from_email_address": None, "reply_to_email_address": None, "source_arn": None}],
        "device_configuration": [], "email_mfa_configuration": [], "software_token_mfa_configuration": [],
        "user_pool_add_ons": [], "web_authn_configuration": [], "tags": {"Name": "sb12-users"},
    }


def client_after():
    return {
        "name": "sb12-app", "region": REGION, "generate_secret": True,
        "explicit_auth_flows": ["ALLOW_REFRESH_TOKEN_AUTH", "ALLOW_USER_PASSWORD_AUTH"],
        "prevent_user_existence_errors": "ENABLED", "enable_token_revocation": True,
        "enable_propagate_additional_user_context_data": False, "allowed_oauth_flows_user_pool_client": False,
        "allowed_oauth_flows": [], "allowed_oauth_scopes": [], "callback_urls": [], "logout_urls": [],
        "supported_identity_providers": ["COGNITO"], "analytics_configuration": [], "refresh_token_rotation": [],
        "auth_session_validity": 3, "access_token_validity": 15, "id_token_validity": 15, "refresh_token_validity": 30,
        "token_validity_units": [{"access_token": "minutes", "id_token": "minutes", "refresh_token": "days"}],
        "read_attributes": ["custom:uid", "email", "email_verified", "family_name", "given_name", "name"],
        "write_attributes": ["custom:uid", "email", "family_name", "given_name", "name"],
    }


def function_after():
    return {
        "function_name": "sb12-cognito-triggers", "region": REGION, "role": ROLE_ARN, "package_type": "Zip",
        "runtime": "nodejs22.x", "architectures": ["arm64"], "handler": "index.handler", "memory_size": 256,
        "timeout": 5, "publish": False, "reserved_concurrent_executions": -1, "filename": ZIP_PATH,
        "source_code_hash": b64_hash(ZIP_SHA256), "environment": [{}], "layers": None, "image_uri": None,
        "vpc_config": [], "dead_letter_config": [], "file_system_config": [], "kms_key_arn": None,
        "logging_config": [{"application_log_level": None, "log_format": "Text",
                            "log_group": "/sb12/lambda/cognito-triggers", "system_log_level": None}],
        "tags": {"Name": "sb12-cognito-triggers"},
    }


def configuration():
    def res(address, expressions):
        mode = "data" if address.startswith("data.") else "managed"
        return {"address": address, "mode": mode, "expressions": expressions}

    return {"root_module": {"resources": [
        res(CLIENT, {"user_pool_id": {"references": [f"{POOL}.id", POOL]}}),
        res(FUNCTION, {"environment": [{"variables": {"references": list(ENV_REFS)}}]}),
        res(PERMISSION, {"source_arn": {"references": [f"{POOL}.arn", POOL]}}),
        res(TRIGGERS_DOC, {"statement": [
            {"resources": {"references": ["local.cognito_triggers_log_streams"]}},
            {"resources": {"references": ["aws_secretsmanager_secret.cognito_identity.arn", "aws_secretsmanager_secret.cognito_identity"]}},
        ]}),
        res(ADMIN_DOC, {"statement": [{"resources": {"references": [f"{POOL}.arn", POOL]}}]}),
    ]}}


def cognito_plan(mode="create"):
    """A create plan of the Cognito slice; mode "noop" is the same slice after apply."""
    changes = [
        change(TRIGGERS_DOC, ["read"], {"statement": [
            doc_statement("WriteTriggerLogs", ["logs:CreateLogStream", "logs:PutLogEvents"], [LOG_STREAMS]),
            doc_statement("ReadIdentitySecret", ["secretsmanager:GetSecretValue"], [None])]},
            {"json": True, "statement": [{"resources": [False]}, {"resources": [True]}]}, "read_because_config_unknown"),
        change(ADMIN_DOC, ["read"], {"statement": [doc_statement("AdminOnSb12Users", list(ADMIN_ACTIONS), [None])]},
               {"json": True, "statement": [{"resources": [True]}]}, "read_because_config_unknown"),
        change("aws_cloudwatch_log_group.cognito_triggers", ["create"], {
            "name": "/sb12/lambda/cognito-triggers", "region": REGION, "retention_in_days": 30,
            "tags": {"Name": "/sb12/lambda/cognito-triggers"}}, {"arn": True}),
        change(POOL, ["create"], pool_after(), {"arn": True, "id": True, "sign_in_policy": True, "sms_configuration": True,
                                                "lambda_config": [{"pre_token_generation": True}]}),
        change(CLIENT, ["create"], client_after(), {"client_secret": True, "default_redirect_uri": True, "id": True, "user_pool_id": True}),
        change(TRIGGERS_ROLE, ["create"], {"name": "sb12-cognito-triggers", "assume_role_policy": policy(lambda_trust()),
                                           "max_session_duration": 3600, "tags": {"Name": "sb12-cognito-triggers"}}, {"arn": True}),
        change(ADMIN_ROLE, ["create"], {"name": "sb12-vercel-cognito-admin", "assume_role_policy": policy(admin_trust()),
                                        "max_session_duration": 3600, "tags": {"Name": "sb12-vercel-cognito-admin"}}, {"arn": True}),
        change(TRIGGERS_POLICY, ["create"], {"name": "sb12-cognito-triggers", "role": "sb12-cognito-triggers"}, {"policy": True}),
        change(ADMIN_POLICY, ["create"], {"name": "sb12-vercel-cognito-admin", "role": "sb12-vercel-cognito-admin"}, {"policy": True}),
        change(FUNCTION, ["create"], function_after(), {"arn": True, "environment": [{"variables": True}]}),
        change(PERMISSION, ["create"], {
            "action": "lambda:InvokeFunction", "function_name": "sb12-cognito-triggers", "principal": "cognito-idp.amazonaws.com",
            "source_account": ACCOUNT, "statement_id": "sb12-users-invoke", "qualifier": None, "event_source_token": None,
            "principal_org_id": None, "function_url_auth_type": None, "region": REGION}, {"id": True, "source_arn": True}),
        change("aws_secretsmanager_secret.cognito_identity", ["create"], {
            "name": "sb12/cognito/identity", "recovery_window_in_days": 7, "region": REGION,
            "tags": {"Name": "sb12/cognito/identity"}}, {"arn": True, "policy": True}),
        change("aws_vpc.main", ["no-op"], {"region": REGION, "tags": {"Name": "sb12-vpc"}}),
        change("aws_iam_openid_connect_provider.vercel[0]", ["no-op"], {
            "url": f"https://{OIDC}", "client_id_list": ["https://vercel.com/switchbord"], "tags": {"Name": "sb12-vercel-oidc"}}),
    ]
    variables = {
        "cognito_triggers_zip_path": ZIP_PATH, "cognito_site_url": SITE, "cognito_identity_endpoint": ENDPOINT,
        "cognito_ses_identity_domain": "", "cognito_ses_identity_arn": "", "cognito_email_from": "",
        "vercel_media_access_enabled": True,
    }
    plan = {
        "format_version": "1.2", "terraform_version": "1.11.4", "applyable": True, "complete": True, "errored": False,
        "variables": {k: {"value": v} for k, v in variables.items()}, "resource_changes": changes,
        "output_changes": {"cognito": {"actions": ["create"]}, "vpc_id": {"actions": ["no-op"]}},
        "resource_drift": [], "configuration": configuration(),
        "prior_state": {"values": {"root_module": {"resources": [
            {"address": "data.aws_caller_identity.current", "mode": "data", "values": {"account_id": ACCOUNT}},
            {"address": "data.aws_region.current", "mode": "data", "values": {"region": REGION}},
        ]}}},
    }
    if mode == "noop":
        to_noop(plan)
    return plan


def to_noop(plan):
    """After apply: data sources are read at plan time, unknowns are known, nothing changes."""
    plan["resource_changes"] = [c for c in plan["resource_changes"] if c["mode"] == "managed"]
    known = {
        POOL: {"arn": POOL_ARN, "id": POOL_ID, "sign_in_policy": [{"allowed_first_auth_factors": ["PASSWORD"]}], "sms_configuration": []},
        CLIENT: {"id": "1exampleclientid23456789ab", "user_pool_id": POOL_ID, "client_secret": FAKE_CLIENT_SECRET, "default_redirect_uri": ""},
        FUNCTION: {"arn": FUNCTION_ARN, "environment": [{"variables": {
            "SB_IDENTITY_ENDPOINT": ENDPOINT, "SB_IDENTITY_SECRET_ARN": SECRET_ARN, "SITE_URL": SITE}}]},
        PERMISSION: {"source_arn": POOL_ARN},
        "aws_secretsmanager_secret.cognito_identity": {"arn": SECRET_ARN, "policy": ""},
        TRIGGERS_POLICY: {"policy": policy(
            {"Sid": "WriteTriggerLogs", "Effect": "Allow", "Action": ["logs:CreateLogStream", "logs:PutLogEvents"], "Resource": LOG_STREAMS},
            {"Sid": "ReadIdentitySecret", "Effect": "Allow", "Action": "secretsmanager:GetSecretValue", "Resource": SECRET_ARN})},
        ADMIN_POLICY: {"policy": policy({"Sid": "AdminOnSb12Users", "Effect": "Allow", "Action": list(ADMIN_ACTIONS), "Resource": POOL_ARN})},
    }
    for entry in plan["resource_changes"]:
        entry["change"]["actions"] = ["no-op"]
        entry.pop("action_reason", None)
        entry["change"]["after"].update(known.get(entry["address"], {}))
        entry["change"]["after_unknown"] = {}
        if entry["address"] == POOL:
            entry["change"]["after"]["lambda_config"][0]["pre_token_generation"] = FUNCTION_ARN
        entry["change"]["before"] = copy.deepcopy(entry["change"]["after"])
    plan["output_changes"]["cognito"]["actions"] = ["no-op"]
    plan["applyable"] = False


def entry(plan, address):
    return next(c for c in plan["resource_changes"] if c["address"] == address)


def after(plan, address):
    return entry(plan, address)["change"]["after"]


def config_resource(plan, address):
    return next(r for r in plan["configuration"]["root_module"]["resources"] if r["address"] == address)


def tf_lists(text, name):
    """Every flat list attribute `name = [ "a", "b" ]` in cognito.tf (one or several lines)."""
    found = [re.findall(r'"([^"]*)"', body) for body in re.findall(rf"^\s*{re.escape(name)}\s*=\s*\[(.*?)\]", text, re.S | re.M)]
    if not found:
        raise AssertionError(f"{name} not found in cognito.tf")
    return found


def tf_list(text, name):
    (values,) = tf_lists(text, name)
    return values


class ReviewCognitoPlanTest(unittest.TestCase):
    def run_review(self, plan, *flags, mode="create"):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "plan.json")
            summary = os.path.join(tmp, "summary.json")
            with open(path, "w") as handle:
                json.dump(plan, handle)
            cmd = [sys.executable, SCRIPT, path, "--mode", mode, "--expect-zip-sha256", ZIP_SHA256, "--summary-out", summary, *flags]
            result = subprocess.run(cmd, capture_output=True, text=True)
            summary_text = open(summary).read() if os.path.exists(summary) else ""
        return result.returncode, result.stdout, result.stderr, summary_text

    def assert_pass(self, plan, *flags, mode="create"):
        code, _, stderr, _ = self.run_review(plan, *flags, mode=mode)
        self.assertEqual(code, 0, stderr)

    def assert_fail(self, plan, *flags, expect, mode="create"):
        code, _, stderr, _ = self.run_review(plan, *flags, mode=mode)
        self.assertEqual(code, 1, stderr)
        self.assertIn(expect, stderr)

    # Baselines: the two expected base-gate findings are dropped, nothing else.
    def test_create_baseline_passes(self):
        self.assert_pass(cognito_plan())

    def test_noop_baseline_passes(self):
        self.assert_pass(cognito_plan("noop"), mode="noop")

    def test_create_plan_in_noop_mode_fails(self):
        self.assert_fail(cognito_plan(), mode="noop", expect=f"{POOL}: ['create'] not allowed in noop mode")

    def test_errored_incomplete_or_unapplyable_plan_fails(self):
        for key, value in (("errored", True), ("complete", False), ("applyable", False)):
            plan = cognito_plan()
            plan[key] = value
            self.assert_fail(plan, expect="plan errored, is incomplete, or is not applyable")

    def test_other_terraform_version_fails(self):
        plan = cognito_plan()
        plan["terraform_version"] = "1.12.0"
        self.assert_fail(plan, expect="terraform_version '1.12.0', expected 1.11.4")

    # Base gate: only a recognised run counts, and only the two exact findings are dropped.
    def test_base_gate_crash_fails(self):
        plan = cognito_plan()
        after(plan, "aws_vpc.main")["tags"] = ["not-a-map"]  # review_plan.py raises on .get()
        self.assert_fail(plan, expect="base gate did not run cleanly")

    def test_base_gate_findings_are_kept(self):
        plan = cognito_plan()
        plan["prior_state"]["values"]["root_module"]["resources"][1]["values"]["region"] = "us-east-1"
        self.assert_fail(plan, expect="base gate: provider region is 'us-east-1', expected eu-south-1")
        plan = cognito_plan()
        after(plan, POOL)["region"] = "eu-west-1"
        self.assert_fail(plan, expect=f"base gate: {POOL}: region 'eu-west-1'")

    def test_lambda_role_finding_is_dropped_only_for_the_exact_role(self):
        plan = cognito_plan()
        after(plan, FUNCTION)["role"] = f"arn:aws:iam::{ACCOUNT}:role/sb12-other"
        self.assert_fail(plan, expect=f"base gate: {FUNCTION}: name 'arn:aws:iam::{ACCOUNT}:role/sb12-other' lacks the sb12 prefix")

    def test_unnamed_resource_finding_is_dropped_only_for_the_permission(self):
        plan = cognito_plan()
        del after(plan, "aws_cloudwatch_log_group.cognito_triggers")["name"]
        del after(plan, "aws_cloudwatch_log_group.cognito_triggers")["tags"]
        self.assert_fail(plan, expect="base gate: aws_cloudwatch_log_group.cognito_triggers: no sb12 name")

    # Allowlist: exactly the Cognito addresses are created, everything else is a no-op.
    def test_missing_cognito_resource_fails(self):
        plan = cognito_plan()
        plan["resource_changes"] = [c for c in plan["resource_changes"] if c["address"] != ADMIN_POLICY]
        self.assert_fail(plan, expect=f"cognito resources absent from the plan: ['{ADMIN_POLICY}']")

    def test_update_or_replace_of_a_cognito_resource_fails(self):
        for actions in (["update"], ["delete", "create"], ["create", "delete"]):
            plan = cognito_plan()
            entry(plan, POOL)["change"]["actions"] = actions
            self.assert_fail(plan, expect=f"{POOL}: {actions} not allowed in create mode")

    def test_change_outside_the_allowlist_fails(self):
        for actions in (["update"], ["delete"], ["create"]):
            plan = cognito_plan()
            entry(plan, "aws_vpc.main")["change"]["actions"] = actions
            self.assert_fail(plan, expect=f"aws_vpc.main: {actions} on a resource outside the cognito allowlist")

    def test_domain_identity_provider_and_identity_pool_fail(self):
        for rtype in ("aws_cognito_user_pool_domain", "aws_cognito_identity_provider", "aws_cognito_identity_pool"):
            plan = cognito_plan()
            plan["resource_changes"].append(change(f"{rtype}.x", ["create"], {"region": REGION, "tags": {"Name": "sb12-x"}}))
            self.assert_fail(plan, expect=f"{rtype}.x: resource type {rtype} is not allowed")

    def test_outputs(self):
        plan = cognito_plan()
        del plan["output_changes"]["cognito"]
        self.assert_fail(plan, expect="output cognito is not added")
        plan = cognito_plan()
        plan["output_changes"]["vpc_id"]["actions"] = ["update"]
        self.assert_fail(plan, expect="output vpc_id: ['update'] not allowed in create mode")

    def test_drift(self):
        plan = cognito_plan("noop")
        plan["resource_drift"] = [{"address": POOL, "type": "aws_cognito_user_pool",
                                   "change": {"before": {"mfa_configuration": "OFF"}, "after": {"mfa_configuration": "ON"}}}]
        self.assert_fail(plan, mode="noop", expect=f"drift outside Terraform: {POOL}.mfa_configuration")
        plan = cognito_plan("noop")
        plan["resource_drift"] = [{"address": "aws_vpc.main", "type": "aws_vpc",
                                   "change": {"before": {"tags": None}, "after": {"tags": {}}}}]
        self.assert_pass(plan, mode="noop")

    def test_sb2_staging_reference_fails(self):
        for value in ("eu-south-1_nwYCnsNm4", "sb2-staging"):
            plan = cognito_plan()
            after(plan, "aws_vpc.main")["tags"]["Note"] = value
            self.assert_fail(plan, expect=f"plan references {value!r}")

    # Pool invariants (ADR 3.2).
    def test_pool_invariants(self):
        cases = [
            (lambda p: p["schema"][0].update(mutable=True), "custom:uid must be immutable (mutable = false)"),
            (lambda p: p["schema"][0]["string_attribute_constraints"][0].update(max_length="2048"), "custom:uid must be a String of exactly 36 characters"),
            (lambda p: p.update(schema=[]), "schema must define exactly one attribute, custom:uid"),
            (lambda p: p["schema"].append(dict(p["schema"][0], name="tenant", mutable=True)), "schema must define exactly one attribute, custom:uid"),
            (lambda p: p.update(user_pool_tier="LITE"), "user_pool_tier 'LITE', expected 'ESSENTIALS'"),
            (lambda p: p.update(user_pool_tier="PLUS"), "user_pool_tier 'PLUS', expected 'ESSENTIALS'"),
            (lambda p: p.update(deletion_protection="INACTIVE"), "deletion_protection 'INACTIVE', expected 'ACTIVE'"),
            (lambda p: p.update(mfa_configuration="OPTIONAL"), "mfa_configuration 'OPTIONAL', expected 'OFF'"),
            (lambda p: p.update(user_attribute_update_settings=[]), "a changed email must be verified before it takes effect"),
            (lambda p: p["user_attribute_update_settings"][0].update(attributes_require_verification_before_update=[]), "a changed email must be verified before it takes effect"),
            (lambda p: p.update(alias_attributes=["preferred_username"]), "username_attributes must be ['email'] with no alias_attributes"),
            (lambda p: p["username_configuration"][0].update(case_sensitive=True), "usernames must be case-insensitive"),
            (lambda p: p.update(auto_verified_attributes=[]), "auto_verified_attributes must be ['email']"),
            (lambda p: p["account_recovery_setting"][0]["recovery_mechanism"].append({"name": "verified_phone_number", "priority": 2}), "account recovery must be verified_email only"),
            (lambda p: p["verification_message_template"][0].update(default_email_option="CONFIRM_WITH_LINK"), "verification must use codes (CONFIRM_WITH_CODE)"),
            (lambda p: p["password_policy"][0].update(minimum_length=6), "password minimum_length must be at least 8"),
            (lambda p: p.update(user_pool_add_ons=[{"advanced_security_mode": "ENFORCED"}]), "threat protection (user_pool_add_ons) must be off"),
            (lambda p: p["lambda_config"][0]["pre_token_generation_config"][0].update(lambda_version="V1_0"), "pre_token_generation_config must be V2_0 on sb12-cognito-triggers"),
            (lambda p: p["lambda_config"][0].update(pre_token_generation_config=[]), "pre_token_generation_config must be V2_0 on sb12-cognito-triggers"),
            (lambda p: p["lambda_config"][0].update(user_migration=f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:sb12-other"), "lambda_config.user_migration is"),
            (lambda p: p["lambda_config"][0].update(custom_message=None), "lambda_config.custom_message is None"),
            (lambda p: p["lambda_config"][0].update(pre_authentication=FUNCTION_ARN), "lambda_config.pre_authentication must be unset"),
            (lambda p: p["lambda_config"][0].update(custom_email_sender=[{"lambda_arn": FUNCTION_ARN, "lambda_version": "V1_0"}]), "lambda_config.custom_email_sender must be unset"),
            (lambda p: p["email_configuration"][0].update(email_sending_account="DEVELOPER", source_arn=f"arn:aws:ses:{REGION}:{ACCOUNT}:identity/switchbord.ai", from_email_address="no-reply@switchbord.ai"), "email_sending_account 'DEVELOPER' needs --allow-developer-email"),
            (lambda p: p.update(lambda_config=[]), "lambda_config.user_migration is None"),
        ]
        for mutate, expect in cases:
            with self.subTest(expect=expect):
                plan = cognito_plan()
                mutate(after(plan, POOL))
                self.assert_fail(plan, expect=expect)

    def test_pool_invariants_hold_in_noop_mode(self):
        plan = cognito_plan("noop")
        after(plan, POOL)["schema"][0]["mutable"] = True
        self.assert_fail(plan, mode="noop", expect="custom:uid must be immutable (mutable = false)")
        plan = cognito_plan("noop")
        after(plan, POOL)["sign_in_policy"] = [{"allowed_first_auth_factors": ["PASSWORD", "EMAIL_OTP"]}]
        self.assert_fail(plan, mode="noop", expect="sign_in_policy first factors must be PASSWORD only")
        plan = cognito_plan("noop")
        after(plan, POOL)["lambda_config"][0]["pre_token_generation"] = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:sb12-other"
        self.assert_fail(plan, mode="noop", expect="lambda_config.pre_token_generation is")

    def test_developer_email(self):
        ses_arn = f"arn:aws:ses:{REGION}:{ACCOUNT}:identity/switchbord.ai"
        plan = cognito_plan()
        after(plan, POOL)["email_configuration"][0].update(email_sending_account="DEVELOPER", source_arn=ses_arn, from_email_address="Switchbord <no-reply@switchbord.ai>")
        plan["variables"]["cognito_ses_identity_arn"]["value"] = ses_arn
        plan["variables"]["cognito_email_from"]["value"] = "Switchbord <no-reply@switchbord.ai>"
        self.assert_pass(plan, "--allow-developer-email")
        after(plan, POOL)["email_configuration"][0]["source_arn"] = f"arn:aws:ses:us-east-1:{ACCOUNT}:identity/switchbord.ai"
        self.assert_fail(plan, "--allow-developer-email", expect="DEVELOPER email needs an SES identity ARN in eu-south-1")
        plan = cognito_plan()
        after(plan, POOL)["email_configuration"][0]["source_arn"] = ses_arn
        self.assert_fail(plan, expect="COGNITO_DEFAULT must not set source_arn or from_email_address")

    def test_ses_identity(self):
        plan = cognito_plan()
        plan["resource_changes"].append(change("aws_sesv2_email_identity.cognito[0]", ["create"], {
            "email_identity": "switchbord.ai", "region": REGION, "tags": {"Name": "sb12-cognito-email"}}))
        plan["variables"]["cognito_ses_identity_domain"]["value"] = "switchbord.ai"
        self.assert_fail(plan, expect="aws_sesv2_email_identity.cognito[0]: an SES identity needs --allow-ses-identity")
        self.assert_pass(plan, "--allow-ses-identity")
        after(plan, "aws_sesv2_email_identity.cognito[0]")["email_identity"] = "evil.test"
        self.assert_fail(plan, "--allow-ses-identity", expect="SES identity 'evil.test' is not cognito_ses_identity_domain")

    # App client invariants.
    def test_client_invariants(self):
        cases = [
            (lambda c: c.update(prevent_user_existence_errors="LEGACY"), "prevent_user_existence_errors 'LEGACY', expected 'ENABLED'"),
            (lambda c: c.update(enable_token_revocation=False), "token revocation must be enabled"),
            (lambda c: c.update(generate_secret=False), "the app client must be confidential (generate_secret = true)"),
            (lambda c: c.update(allowed_oauth_flows=["code"], allowed_oauth_flows_user_pool_client=True, allowed_oauth_scopes=["openid"]), "OAuth must be off: allowed_oauth_flows is ['code']"),
            (lambda c: c.update(allowed_oauth_flows_user_pool_client=True), "OAuth must be off: allowed_oauth_flows_user_pool_client is True"),
            (lambda c: c.update(callback_urls=["https://evil.test/callback"]), "OAuth must be off: callback_urls is ['https://evil.test/callback']"),
            (lambda c: c.update(logout_urls=["https://evil.test/"]), "OAuth must be off: logout_urls is ['https://evil.test/']"),
            (lambda c: c.update(supported_identity_providers=["COGNITO", "Google"]), "supported_identity_providers ['COGNITO', 'Google']: COGNITO only"),
            (lambda c: c.update(explicit_auth_flows=["ALLOW_REFRESH_TOKEN_AUTH", "ALLOW_USER_PASSWORD_AUTH", "ALLOW_USER_SRP_AUTH"]), "explicit_auth_flows ['ALLOW_REFRESH_TOKEN_AUTH', 'ALLOW_USER_PASSWORD_AUTH', 'ALLOW_USER_SRP_AUTH']"),
            (lambda c: c.update(explicit_auth_flows=["ALLOW_ADMIN_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH", "ALLOW_USER_PASSWORD_AUTH"]), "explicit_auth_flows ['ALLOW_ADMIN_USER_PASSWORD_AUTH'"),
            (lambda c: c.update(explicit_auth_flows=["ALLOW_REFRESH_TOKEN_AUTH", "ALLOW_USER_AUTH", "ALLOW_USER_PASSWORD_AUTH"]), "explicit_auth_flows ['ALLOW_REFRESH_TOKEN_AUTH', 'ALLOW_USER_AUTH'"),
            (lambda c: c.update(explicit_auth_flows=["ALLOW_USER_PASSWORD_AUTH"]), "explicit_auth_flows ['ALLOW_USER_PASSWORD_AUTH']"),
            (lambda c: c.update(write_attributes=c["write_attributes"] + ["email_verified"]), "write_attributes"),
            (lambda c: c.update(read_attributes=c["read_attributes"] + ["phone_number"]), "read_attributes"),
            (lambda c: c.update(access_token_validity=60), "token validity"),
            (lambda c: c["token_validity_units"][0].update(refresh_token="hours"), "token validity"),
        ]
        for mutate, expect in cases:
            with self.subTest(expect=expect):
                plan = cognito_plan()
                mutate(after(plan, CLIENT))
                self.assert_fail(plan, expect=expect)

    def test_unknown_oauth_settings_fail(self):
        plan = cognito_plan()
        del after(plan, CLIENT)["callback_urls"]
        entry(plan, CLIENT)["change"]["after_unknown"]["callback_urls"] = True
        self.assert_fail(plan, expect="OAuth must be off: callback_urls is not known at plan time")

    def test_client_must_belong_to_the_pool(self):
        plan = cognito_plan()
        config_resource(plan, CLIENT)["expressions"]["user_pool_id"]["references"] = ["var.other_pool"]
        self.assert_fail(plan, expect="user_pool_id does not reference aws_cognito_user_pool.users")
        plan = cognito_plan("noop")
        after(plan, CLIENT)["user_pool_id"] = "eu-south-1_nwYCnsNmX"
        self.assert_fail(plan, mode="noop", expect="user_pool_id 'eu-south-1_nwYCnsNmX' is not the sb12-users pool")

    def test_client_secret_is_never_printed(self):
        plan = cognito_plan("noop")
        after(plan, CLIENT)["prevent_user_existence_errors"] = "LEGACY"
        code, stdout, stderr, summary = self.run_review(plan, mode="noop")
        self.assertEqual(code, 1, stderr)
        for text in (stdout, stderr, summary):
            self.assertNotIn(FAKE_CLIENT_SECRET, text)

    # Lambda, permission, log group, secret.
    def test_function_invariants(self):
        cases = [
            (lambda f: f.update(reserved_concurrent_executions=2), "reserved concurrency must not be set"),
            (lambda f: f.update(runtime="nodejs20.x"), "function runtime 'nodejs20.x', expected 'nodejs22.x'"),
            (lambda f: f.update(architectures=["x86_64"]), "function architectures ['x86_64'], expected ['arm64']"),
            (lambda f: f.update(timeout=30), "function timeout 30, expected 5"),
            (lambda f: f.update(memory_size=1024), "function memory_size 1024, expected 256"),
            (lambda f: f.update(handler="other.handler"), "function handler 'other.handler', expected 'index.handler'"),
            (lambda f: f.update(layers=[f"arn:aws:lambda:{REGION}:123456789012:layer:x:1"]), "the function must not use layers, a VPC, a container image or a file system"),
            (lambda f: f.update(source_code_hash=b64_hash(hashlib.sha256(b"other").hexdigest())), "source_code_hash is sha256"),
            (lambda f: f.update(filename="/tmp/other.zip"), "filename '/tmp/other.zip' is not the apps/cognito-triggers build output"),
            (lambda f: f["logging_config"][0].update(log_group="/aws/lambda/sb12-cognito-triggers"), "logs must go to /sb12/lambda/cognito-triggers (Text)"),
        ]
        for mutate, expect in cases:
            with self.subTest(expect=expect):
                plan = cognito_plan()
                mutate(after(plan, FUNCTION))
                self.assert_fail(plan, expect=expect)

    def test_other_zip_path_needs_the_flag(self):
        plan = cognito_plan()
        after(plan, FUNCTION)["filename"] = "/scratch/placeholder.zip"
        plan["variables"]["cognito_triggers_zip_path"]["value"] = "/scratch/placeholder.zip"
        self.assert_pass(plan, "--allow-other-zip-path")

    def test_function_environment(self):
        plan = cognito_plan()
        config_resource(plan, FUNCTION)["expressions"]["environment"][0]["variables"]["references"].append("var.extra")
        self.assert_fail(plan, expect="function environment references")
        plan = cognito_plan()
        plan["variables"]["cognito_identity_endpoint"]["value"] = "http://app.switchbord.ai/api/internal/cognito/identity"
        self.assert_fail(plan, expect="cognito_identity_endpoint")
        plan = cognito_plan("noop")
        after(plan, FUNCTION)["environment"][0]["variables"]["EXTRA_TOKEN"] = "x"
        self.assert_fail(plan, mode="noop", expect="function environment names")
        plan = cognito_plan("noop")
        after(plan, FUNCTION)["environment"][0]["variables"]["SB_IDENTITY_SECRET_ARN"] = f"arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:sb12/worker/env-AbC123"
        self.assert_fail(plan, mode="noop", expect="SB_IDENTITY_SECRET_ARN is not the sb12/cognito/identity secret")

    def test_permission_invariants(self):
        cases = [
            (lambda p: p.update(principal="s3.amazonaws.com"), "invoke permission principal 's3.amazonaws.com', expected 'cognito-idp.amazonaws.com'"),
            (lambda p: p.update(source_account=None), "invoke permission source_account None"),
            (lambda p: p.update(action="lambda:*"), "invoke permission action 'lambda:*'"),
            (lambda p: p.update(qualifier="live"), "invoke permission must not set qualifier, event_source_token or principal_org_id"),
        ]
        for mutate, expect in cases:
            with self.subTest(expect=expect):
                plan = cognito_plan()
                mutate(after(plan, PERMISSION))
                self.assert_fail(plan, expect=expect)
        plan = cognito_plan()
        config_resource(plan, PERMISSION)["expressions"]["source_arn"]["references"] = ["var.any_pool"]
        self.assert_fail(plan, expect="invoke permission source_arn does not reference aws_cognito_user_pool.users.arn")
        plan = cognito_plan("noop")
        after(plan, PERMISSION)["source_arn"] = f"arn:aws:cognito-idp:{REGION}:{ACCOUNT}:userpool/eu-south-1_nwYCnsNmX"
        self.assert_fail(plan, mode="noop", expect="invoke permission source_arn")

    def test_log_group_and_secret(self):
        plan = cognito_plan()
        after(plan, "aws_cloudwatch_log_group.cognito_triggers")["retention_in_days"] = 0
        self.assert_fail(plan, expect="log group retention_in_days 0, expected 30")
        plan = cognito_plan()
        after(plan, "aws_secretsmanager_secret.cognito_identity")["name"] = "sb12/cognito/other"
        self.assert_fail(plan, expect="secret name 'sb12/cognito/other', expected 'sb12/cognito/identity'")

    # IAM.
    def test_trigger_role_trust(self):
        plan = cognito_plan()
        statement = dict(lambda_trust(), Principal={"Service": "ec2.amazonaws.com"})
        after(plan, TRIGGERS_ROLE)["assume_role_policy"] = policy(statement)
        self.assert_fail(plan, expect="trigger role trust must be exactly sts:AssumeRole by lambda.amazonaws.com")

    def test_trigger_policy(self):
        plan = cognito_plan()
        after(plan, TRIGGERS_DOC)["statement"][1]["actions"].append("secretsmanager:PutSecretValue")
        self.assert_fail(plan, expect="trigger role policy statements")
        plan = cognito_plan()
        after(plan, TRIGGERS_DOC)["statement"][0]["resources"] = ["*"]
        self.assert_fail(plan, expect="trigger role policy statements")
        plan = cognito_plan()
        config_resource(plan, TRIGGERS_DOC)["expressions"]["statement"][1]["resources"]["references"] = ["aws_secretsmanager_secret.worker_env.arn"]
        self.assert_fail(plan, expect="trigger role policy statements")
        plan = cognito_plan("noop")
        after(plan, TRIGGERS_POLICY)["policy"] = policy(
            {"Sid": "WriteTriggerLogs", "Effect": "Allow", "Action": ["logs:CreateLogStream", "logs:PutLogEvents"], "Resource": LOG_STREAMS},
            {"Sid": "ReadIdentitySecret", "Effect": "Allow", "Action": "secretsmanager:GetSecretValue",
             "Resource": f"arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:sb12/worker/env-AbC123"})
        self.assert_fail(plan, mode="noop", expect="trigger role policy statements")

    def test_admin_role_trust(self):
        plan = cognito_plan()
        after(plan, ADMIN_ROLE)["assume_role_policy"] = policy(admin_trust(sub=[APP_SUBJECT, API_SUBJECT]))
        self.assert_fail(plan, expect="admin role trust must allow only switchbord-app Production")
        plan = cognito_plan()
        after(plan, ADMIN_ROLE)["assume_role_policy"] = policy(admin_trust(sub="owner:switchbord:project:switchbord-app:environment:preview"))
        self.assert_fail(plan, expect="not an allowlisted Production subject")

    def test_admin_policy(self):
        plan = cognito_plan()
        after(plan, ADMIN_DOC)["statement"][0]["actions"].append("cognito-idp:AdminCreateUser")
        self.assert_fail(plan, expect="admin role policy statements")
        plan = cognito_plan("noop")
        after(plan, ADMIN_POLICY)["policy"] = policy({"Sid": "AdminOnSb12Users", "Effect": "Allow", "Action": list(ADMIN_ACTIONS), "Resource": "*"})
        self.assert_fail(plan, mode="noop", expect="admin role policy statements")

    # The contract lives in cognito.tf and in this gate: keep both in step.
    def test_cognito_tf_matches_the_gate(self):
        with open(COGNITO_TF) as handle:
            text = handle.read()
        self.assertEqual(sorted(tf_list(text, "explicit_auth_flows")), ["ALLOW_REFRESH_TOKEN_AUTH", "ALLOW_USER_PASSWORD_AUTH"])
        self.assertEqual(sorted(tf_list(text, "read_attributes")), sorted(client_after()["read_attributes"]))
        self.assertEqual(sorted(tf_list(text, "write_attributes")), sorted(client_after()["write_attributes"]))
        admin = [values for values in tf_lists(text, "actions") if any(v.startswith("cognito-idp:") for v in values)]
        self.assertEqual([sorted(values) for values in admin], [ADMIN_ACTIONS])
        self.assertIn(f'default     = "{ZIP_PATH}"', text)
        self.assertIn('lambda_version = "V2_0"', text)
        self.assertIn('user_pool_tier      = "ESSENTIALS"', text)
        self.assertIn("project:switchbord-app:environment:production", text)
        self.assertNotIn("reserved_concurrent_executions =", text)
        self.assertNotIn("aws_cognito_user_pool_domain", text)
        for name in ("sb12-users", "sb12-app", "/sb12/lambda/cognito-triggers", "sb12/cognito/identity", "sb12-vercel-cognito-admin"):
            self.assertIn(f'"{name}"', text)


if __name__ == "__main__":
    unittest.main(verbosity=2)
