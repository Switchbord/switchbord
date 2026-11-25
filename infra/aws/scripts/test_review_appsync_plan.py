#!/usr/bin/env python3
"""Fixture tests for review_appsync_plan.py (stdlib only; runs review_plan.py as its base gate).

Run: python3 infra/aws/scripts/test_review_appsync_plan.py
The fixtures mirror `terraform show -json` shapes of the BORD-1111 AppSync slice with AWS provider
6.21.0 (taken from the real RT-5b plans): an off plan (committed defaults), a create plan (the
apply) and a no-op plan (any re-plan after apply). Every unsafe variant must FAIL with a specific
finding. REVIEW_PLAN_BASE=<another review_plan.py> runs the suite against that base gate, e.g. the
end state with #1630 merged (a merge of this branch and origin/infra/bord-1110-queue-ingress). A
base gate without CONTRACT_NAMES (main's, or #1630's alone) fails the ws tests by design: there the
wrapper no longer drops "name 'ws' lacks the sb12 prefix" (review pr-1651 B1).
BaseGateContractNameTest runs review_plan.py itself on the namespace shapes.
Fixture keys are built at run time from parts, so no PEM block appears in this file.
"""

import atexit
import copy
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
# REVIEW_APPSYNC_PLAN_SCRIPT=<a stub or mutant> proves the suite RED against a weaker gate.
SCRIPT = os.environ.get("REVIEW_APPSYNC_PLAN_SCRIPT") or os.path.join(HERE, "review_appsync_plan.py")
TMP = tempfile.mkdtemp(prefix="review-appsync-")
atexit.register(shutil.rmtree, TMP, True)
if os.environ.get("REVIEW_PLAN_BASE"):
    shutil.copy(SCRIPT, os.path.join(TMP, "review_appsync_plan.py"))
    shutil.copy(os.environ["REVIEW_PLAN_BASE"], os.path.join(TMP, "review_plan.py"))
    SCRIPT = os.path.join(TMP, "review_appsync_plan.py")

ACCOUNT = "311011099108"
REGION = "eu-south-1"
API_ID = "abcdefghijklmnopqrstuvwxyz"
API_ARN = f"arn:aws:appsync:{REGION}:{ACCOUNT}:apis/{API_ID}"
NS_ARN = f"{API_ARN}/channelNamespace/ws"
FUNCTION_ARN = f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:sb12-realtime-authorizer"
ROLE_ARN = f"arn:aws:iam::{ACCOUNT}:role/sb12-realtime-authorizer"
OIDC = "oidc.vercel.com/switchbord"
SUBJECTS = [f"owner:switchbord:project:switchbord-{p}:environment:production" for p in ("api", "app")]
TICKET_PATTERN = "^(Bearer )?[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$"
ZIP_B64 = "kWyHnZGxmp2UmNrJZv4dwcUe0aQcOXdlJ/W713OouJw="
HANDLERS = ('import { util } from "@aws-appsync/utils";\n\nexport function onSubscribe(ctx) {\n'
            '\tconst ch = ctx.identity?.handlerContext?.ch;\n\tif (ch !== ctx.info?.channel?.path) {\n'
            '\t\tutil.unauthorized();\n\t}\n}\n')


def pem(kind="PUBLIC", body="FIXTURE0" * 8):
    dashes = "-" * 5
    return f"{dashes}BEGIN {kind} KEY{dashes}\n{body}\n{dashes}END {kind} KEY{dashes}\n"


def policy(statement):
    return json.dumps({"Version": "2012-10-17", "Statement": [statement]})


LAMBDA_TRUST = policy({"Sid": "LambdaAssumeRole", "Effect": "Allow", "Action": "sts:AssumeRole",
                       "Principal": {"Service": "lambda.amazonaws.com"},
                       "Condition": {"StringEquals": {"aws:SourceAccount": ACCOUNT}}})


def vercel_trust(operator="StringEquals", subjects=SUBJECTS):
    return policy({"Sid": "VercelProductionWebIdentity", "Effect": "Allow", "Action": "sts:AssumeRoleWithWebIdentity",
                   "Principal": {"Federated": f"arn:aws:iam::{ACCOUNT}:oidc-provider/{OIDC}"},
                   "Condition": {"StringEquals": {f"{OIDC}:aud": "https://vercel.com/switchbord"},
                                 operator: {f"{OIDC}:sub": subjects}} if operator != "StringEquals" else
                   {"StringEquals": {f"{OIDC}:aud": "https://vercel.com/switchbord", f"{OIDC}:sub": subjects}}})


LOGS_POLICY = policy({"Sid": "WriteAuthorizerLogs", "Effect": "Allow", "Action": ["logs:PutLogEvents", "logs:CreateLogStream"],
                      "Resource": f"arn:aws:logs:{REGION}:{ACCOUNT}:log-group:/sb12/realtime-authorizer:log-stream:*"})
PUBLISH_POLICY = policy({"Sid": "PublishWsNamespace", "Effect": "Allow", "Action": "appsync:EventPublish", "Resource": NS_ARN})
ECS_TRUST = policy({"Sid": "EcsTasksAssumeRole", "Effect": "Allow", "Action": "sts:AssumeRole",
                    "Principal": {"Service": "ecs-tasks.amazonaws.com"}})
REFS = {
    ("aws_lambda_permission.realtime_authorizer_appsync", "source_arn"): "aws_appsync_api.events[0].api_arn",
    ("aws_appsync_channel_namespace.ws", "api_id"): "aws_appsync_api.events[0].api_id",
    ("aws_lambda_function.realtime_authorizer", "role"): "aws_iam_role.realtime_authorizer[0].arn",
    ("aws_iam_role_policy.vercel_realtime", "policy"): "data.aws_iam_policy_document.realtime_publish[0].json",
    ("aws_iam_role_policy.worker_task_realtime", "policy"): "data.aws_iam_policy_document.realtime_publish[0].json",
}
OUTPUTS = ["realtime_appsync_api_arn", "realtime_appsync_api_id", "realtime_appsync_http_domain",
           "realtime_appsync_realtime_domain", "vercel_realtime_role_arn"]


def refs(target):
    """Terraform's reference list for `<resource>[0].<attribute>`: the attribute, the instance, the resource."""
    instance = target.rsplit(".", 1)[0]
    return [target, instance, instance.rsplit("[", 1)[0]]


def tags(name):
    return {"Issue": "BORD-1111", "Name": name}


def slice_values():
    """Full after values of the ten addresses as a re-plan after apply shows them."""
    return {
        "aws_appsync_api.events[0]": {
            "name": "sb12-events", "region": REGION, "tags": tags("sb12-events"), "owner_contact": None,
            "api_arn": API_ARN, "api_id": API_ID,
            "dns": {"HTTP": f"zyxwvutsrqponmlkjihgfedcba.appsync-api.{REGION}.amazonaws.com",
                    "REALTIME": f"zyxwvutsrqponmlkjihgfedcba.appsync-realtime-api.{REGION}.amazonaws.com"},
            "event_config": [{
                "auth_provider": [
                    {"auth_type": "AWS_IAM", "cognito_config": [], "lambda_authorizer_config": [], "openid_connect_config": []},
                    {"auth_type": "AWS_LAMBDA", "cognito_config": [], "openid_connect_config": [],
                     "lambda_authorizer_config": [{"authorizer_uri": FUNCTION_ARN, "authorizer_result_ttl_in_seconds": 300,
                                                   "identity_validation_expression": TICKET_PATTERN}]}],
                "connection_auth_mode": [{"auth_type": "AWS_LAMBDA"}],
                "default_publish_auth_mode": [{"auth_type": "AWS_IAM"}],
                "default_subscribe_auth_mode": [{"auth_type": "AWS_LAMBDA"}],
                "log_config": []}]},
        "aws_appsync_channel_namespace.ws[0]": {
            "name": "ws", "region": REGION, "tags": tags("sb12-events-ws"), "api_id": API_ID, "channel_namespace_arn": NS_ARN,
            "code_handlers": HANDLERS, "handler_configs": [],
            "publish_auth_mode": [{"auth_type": "AWS_IAM"}], "subscribe_auth_mode": [{"auth_type": "AWS_LAMBDA"}]},
        "aws_cloudwatch_log_group.realtime_authorizer[0]": {
            "name": "/sb12/realtime-authorizer", "region": REGION, "retention_in_days": 14, "tags": tags("/sb12/realtime-authorizer")},
        "aws_iam_role.realtime_authorizer[0]": {
            "name": "sb12-realtime-authorizer", "path": "/", "permissions_boundary": None, "max_session_duration": 3600,
            "assume_role_policy": LAMBDA_TRUST, "tags": tags("sb12-realtime-authorizer"), "arn": ROLE_ARN},
        "aws_iam_role_policy.realtime_authorizer[0]": {"name": "sb12-realtime-authorizer", "role": "sb12-realtime-authorizer", "policy": LOGS_POLICY},
        "aws_lambda_function.realtime_authorizer[0]": {
            "function_name": "sb12-realtime-authorizer", "region": REGION, "runtime": "nodejs22.x", "architectures": ["arm64"],
            "handler": "index.handler", "memory_size": 128, "timeout": 3, "package_type": "Zip", "reserved_concurrent_executions": -1,
            "layers": None, "vpc_config": [], "file_system_config": [], "image_uri": None, "dead_letter_config": [],
            "role": ROLE_ARN, "filename": "/tmp/sb12-realtime-authorizer.zip", "source_code_hash": ZIP_B64,
            "environment": [{"variables": {"TICKET_PUBLIC_KEYS": json.dumps({"plan-k1": pem()})}}],
            "logging_config": [{"log_format": "Text", "log_group": "/sb12/realtime-authorizer", "application_log_level": None,
                                "system_log_level": None}],
            "tags": tags("sb12-realtime-authorizer")},
        "aws_lambda_permission.realtime_authorizer_appsync[0]": {
            "action": "lambda:InvokeFunction", "function_name": "sb12-realtime-authorizer", "principal": "appsync.amazonaws.com",
            "source_arn": API_ARN, "source_account": ACCOUNT, "statement_id": "sb12-events-authorizer", "region": REGION,
            "qualifier": None, "event_source_token": None, "principal_org_id": None, "function_url_auth_type": None},
        "aws_iam_role.vercel_realtime[0]": {
            "name": "sb12-vercel-realtime", "path": "/", "permissions_boundary": None, "max_session_duration": 3600,
            "assume_role_policy": vercel_trust(), "tags": tags("sb12-vercel-realtime")},
        "aws_iam_role_policy.vercel_realtime[0]": {"name": "sb12-vercel-realtime", "role": "sb12-vercel-realtime", "policy": PUBLISH_POLICY},
        "aws_iam_role_policy.worker_task_realtime[0]": {"name": "sb12-worker-task-realtime", "role": "sb12-worker-task", "policy": PUBLISH_POLICY},
    }


# Values only known after apply: the create plan shows them in after_unknown instead.
UNKNOWN_ON_CREATE = {
    "aws_appsync_api.events[0]": ["api_arn", "api_id", "dns"],
    "aws_appsync_channel_namespace.ws[0]": ["api_id", "channel_namespace_arn"],
    "aws_iam_role.realtime_authorizer[0]": ["arn"],
    "aws_lambda_function.realtime_authorizer[0]": ["role"],
    "aws_lambda_permission.realtime_authorizer_appsync[0]": ["source_arn"],
    "aws_iam_role_policy.vercel_realtime[0]": ["policy"],
    "aws_iam_role_policy.worker_task_realtime[0]": ["policy"],
}


def managed(address, rtype, actions, after, unknown=None):
    return {"address": address, "mode": "managed", "type": rtype, "name": address.split(".")[1].split("[")[0],
            "change": {"actions": actions, "before": None if actions == ["create"] else after, "after": after,
                       "after_unknown": unknown or {}}}


def rtype(address):
    return address.split(".")[0]


def base_plan(enabled, changes, outputs):
    return {
        "format_version": "1.2", "terraform_version": "1.11.4", "complete": True, "errored": False,
        "applyable": any(c["change"]["actions"] != ["no-op"] for c in changes) or any(o["actions"] != ["no-op"] for o in outputs.values()),
        "variables": {"realtime_appsync_enabled": {"value": enabled}},
        "prior_state": {"values": {"root_module": {"resources": [
            {"address": "data.aws_caller_identity.current", "mode": "data", "values": {"account_id": ACCOUNT}},
            {"address": "data.aws_region.current", "mode": "data", "values": {"region": REGION}},
        ]}}},
        "resource_changes": [
            managed("aws_vpc.main", "aws_vpc", ["no-op"], {"region": REGION, "tags": {"Name": "sb12-vpc"}}),
            managed("aws_iam_role.worker_task", "aws_iam_role", ["no-op"],
                    {"name": "sb12-worker-task", "assume_role_policy": ECS_TRUST, "tags": {"Name": "sb12-worker-task"}}),
        ] + changes,
        "output_changes": dict({"vpc_id": {"actions": ["no-op"], "before": "vpc-1", "after": "vpc-1"}}, **outputs),
        "configuration": {"root_module": {"resources": [
            {"address": address, "mode": "managed", "expressions": {key: {"references": refs(target)}}}
            for (address, key), target in REFS.items()] + [
            {"address": "data.aws_iam_policy_document.realtime_publish", "mode": "data", "expressions": {"statement": [
                {"actions": {"constant_value": ["appsync:EventPublish"]},
                 "resources": {"references": refs("aws_appsync_channel_namespace.ws[0].channel_namespace_arn")}}]}}]}},
    }


def off_plan():
    return base_plan(False, [], {})


def noop_plan():
    changes = [managed(a, rtype(a), ["no-op"], v) for a, v in sorted(slice_values().items())]
    return base_plan("true", changes, {name: {"actions": ["no-op"], "before": "x", "after": "x"} for name in OUTPUTS})


def create_plan():
    changes = []
    for address, values in sorted(slice_values().items()):
        hidden = UNKNOWN_ON_CREATE.get(address, [])
        changes.append(managed(address, rtype(address), ["create"], {k: v for k, v in values.items() if k not in hidden},
                               {k: True for k in hidden}))
    changes.append({"address": "data.aws_iam_policy_document.realtime_publish[0]", "mode": "data", "type": "aws_iam_policy_document",
                    "change": {"actions": ["read"], "after": {"statement": [
                        {"sid": "PublishWsNamespace", "effect": "Allow", "actions": ["appsync:EventPublish"], "resources": [None],
                         "condition": [], "not_actions": None, "not_principals": [], "not_resources": None, "principals": []}]},
                        "after_unknown": {"json": True, "statement": [{"resources": [True]}]}}})
    return base_plan("true", changes, {name: {"actions": ["create"], "before": None, "after_unknown": True} for name in OUTPUTS})


def remove_plan():
    changes = [managed(a, rtype(a), ["delete"], None) for a in sorted(slice_values())]
    for c in changes:
        c["change"]["before"] = slice_values()[c["address"]]
    return base_plan(False, changes, {name: {"actions": ["delete"], "before": "x", "after": None} for name in OUTPUTS})


def change_of(plan, address):
    return next(c for c in plan["resource_changes"] if c["address"] == address)["change"]


def run(plan, mode, *extra, script=None):
    path = os.path.join(TMP, "plan.json")
    with open(path, "w") as handle:
        json.dump(plan, handle)
    result = subprocess.run([sys.executable, script or SCRIPT, path, "--mode", mode, *extra], capture_output=True, text=True)
    return result.returncode, result.stdout, result.stderr


# The base gate itself (review pr-1651 B1): the same file the wrapper runs.
BASE_GATE = os.environ.get("REVIEW_PLAN_BASE") or os.path.join(HERE, "review_plan.py")
NS = "aws_appsync_channel_namespace.ws[0]"
WS_FINDING = f"{NS}: name 'ws' lacks the sb12 prefix"
# The two findings the wrapper may drop: main's base gate reports them, #1630's reports neither.
ORDER_DEPENDENT_FINDINGS = [
    f"aws_lambda_function.realtime_authorizer[0]: name '{ROLE_ARN}' lacks the sb12 prefix",
    "aws_lambda_permission.realtime_authorizer_appsync[0]: no sb12 name, bucket, identifier or Name tag known at plan time",
]


def base_gate(changes):
    """Exit code and PROBLEM findings of `review_plan.py --allow-noop` on base_plan + changes."""
    path = os.path.join(TMP, "base-plan.json")
    with open(path, "w") as handle:
        json.dump(base_plan("true", changes, {}), handle)
    result = subprocess.run([sys.executable, BASE_GATE, path, "--allow-noop"], capture_output=True, text=True)
    return result.returncode, [line[len("PROBLEM: "):] for line in result.stderr.splitlines() if line.startswith("PROBLEM: ")]


class ReviewAppsyncPlanTest(unittest.TestCase):
    def passes(self, plan, mode, *extra):
        code, out, err = run(plan, mode, *extra)
        self.assertEqual(code, 0, err)
        return out

    def fails(self, plan, mode, finding, *extra):
        code, out, err = run(plan, mode, *extra)
        self.assertEqual(code, 1, out)
        self.assertIn(finding, err)
        return err

    def mutate(self, plan_fn, address, **values):
        plan = plan_fn()
        change_of(plan, address)["after"].update(values)
        return plan

    # --- the three good shapes
    def test_off_plan_passes(self):
        self.passes(off_plan(), "off")

    def test_create_plan_passes_and_drops_only_expected_findings(self):
        out = self.passes(create_plan(), "create", "--expect-zip-sha256-base64", ZIP_B64)
        self.assertIn("aws_lambda_permission.realtime_authorizer_appsync[0].source_arn (the API ARN", out)

    def test_noop_plan_passes_with_the_role_arn_finding_dropped(self):
        out = self.passes(noop_plan(), "noop", "--expect-zip-sha256-base64", ZIP_B64)
        self.assertIn("deferred to read-back: []", out)

    # --- modes
    def test_remove_plan_passes_and_only_slice_deletes_are_dropped(self):
        out = self.passes(remove_plan(), "remove")
        self.assertIn("action ['delete'] is not allowed", out)
        plan = remove_plan()
        plan["resource_changes"][1]["change"]["actions"] = ["delete"]
        err = self.fails(plan, "remove", "base gate: aws_iam_role.worker_task: action ['delete'] is not allowed")
        self.assertIn("aws_iam_role.worker_task: ['delete'] not allowed in remove mode", err)
        self.fails(create_plan(), "remove", "aws_appsync_api.events[0]: ['create'], expected delete")
        self.fails(remove_plan(), "noop", "base gate: aws_appsync_api.events[0]: action ['delete'] is not allowed")

    def test_off_mode_rejects_a_planned_slice(self):
        self.fails(create_plan(), "off", "aws_appsync_api.events[0]: ['create'] planned with the slice off")

    def test_off_mode_rejects_any_other_change(self):
        plan = off_plan()
        plan["resource_changes"][0]["change"]["actions"] = ["update"]
        self.fails(plan, "off", "aws_vpc.main: ['update'] not allowed in off mode")

    def test_create_mode_rejects_unrelated_changes_and_missing_addresses(self):
        plan = create_plan()
        plan["resource_changes"][1]["change"]["actions"] = ["delete", "create"]
        plan["resource_changes"] = [c for c in plan["resource_changes"] if c["address"] != "aws_appsync_channel_namespace.ws[0]"]
        err = self.fails(plan, "create", "aws_iam_role.worker_task: ['delete', 'create'] not allowed in create mode")
        self.assertIn("realtime resources absent from the plan: ['aws_appsync_channel_namespace.ws[0]']", err)

    def test_create_mode_needs_the_slice_enabled(self):
        plan = create_plan()
        plan["variables"]["realtime_appsync_enabled"]["value"] = False
        self.fails(plan, "create", "realtime_appsync_enabled is False in create mode")

    def test_other_appsync_resources_fail(self):
        plan = noop_plan()
        plan["resource_changes"].append(managed("aws_appsync_api_key.events", "aws_appsync_api_key", ["create"],
                                                {"region": REGION, "tags": {"Name": "sb12-events-key"}}))
        self.fails(plan, "noop", "no AppSync resource other than sb12-events")

    # --- publish policies
    def test_wildcard_publish_policies_fail(self):
        for resource, action in ((f"arn:aws:appsync:{REGION}:{ACCOUNT}:apis/*/channelNamespace/ws", "appsync:EventPublish"),
                                 (f"{API_ARN}/*", "appsync:EventPublish"),
                                 (NS_ARN, ["appsync:EventPublish", "appsync:EventSubscribe"]),
                                 (NS_ARN, "appsync:*")):
            with self.subTest(resource=resource, action=action):
                bad = policy({"Effect": "Allow", "Action": action, "Resource": resource})
                self.fails(self.mutate(noop_plan, "aws_iam_role_policy.vercel_realtime[0]", policy=bad), "noop",
                           "aws_iam_role_policy.vercel_realtime[0]: policy is not exactly appsync:EventPublish")
                self.fails(self.mutate(noop_plan, "aws_iam_role_policy.worker_task_realtime[0]", policy=bad), "noop",
                           "aws_iam_role_policy.worker_task_realtime[0]: policy is not exactly appsync:EventPublish")

    def test_known_publish_policy_in_create_mode_fails(self):
        bad = policy({"Effect": "Allow", "Action": "appsync:EventPublish", "Resource": f"arn:aws:appsync:{REGION}:{ACCOUNT}:apis/*"})
        plan = self.mutate(create_plan, "aws_iam_role_policy.vercel_realtime[0]", policy=bad)
        del change_of(plan, "aws_iam_role_policy.vercel_realtime[0]")["after_unknown"]["policy"]
        self.fails(plan, "create", "aws_iam_role_policy.vercel_realtime[0]: policy is not exactly appsync:EventPublish on the planned ws namespace")

    def test_deferred_publish_document_with_extra_action_fails(self):
        plan = create_plan()
        change_of(plan, "data.aws_iam_policy_document.realtime_publish[0]")["after"]["statement"][0]["actions"] = ["appsync:EventPublish", "appsync:EventConnect"]
        self.fails(plan, "create", "expected one Allow appsync:EventPublish statement on one (deferred) resource")

    def test_deferred_publish_document_on_another_resource_fails(self):
        plan = create_plan()
        resources = plan["configuration"]["root_module"]["resources"]
        resources[-1]["expressions"]["statement"][0]["resources"]["references"] = refs("aws_appsync_api.events[0].api_arn")
        self.fails(plan, "create", "the resource is not the ws namespace's channel_namespace_arn")

    # --- trust policies
    def test_vercel_trust_with_string_like_fails(self):
        plan = self.mutate(noop_plan, "aws_iam_role.vercel_realtime[0]", assume_role_policy=vercel_trust("StringLike"))
        err = self.fails(plan, "noop", "aws_iam_role.vercel_realtime[0]: trust policy is not exactly StringEquals aud")
        self.assertIn("base gate:", err)

    def test_vercel_trust_with_a_preview_subject_fails(self):
        subjects = SUBJECTS + ["owner:switchbord:project:switchbord-app:environment:preview"]
        plan = self.mutate(create_plan, "aws_iam_role.vercel_realtime[0]", assume_role_policy=vercel_trust(subjects=subjects))
        err = self.fails(plan, "create", "aws_iam_role.vercel_realtime[0]: trust policy is not exactly")
        self.assertIn("not an allowlisted Production subject", err)

    def test_authorizer_trust_without_source_account_fails(self):
        bad = policy({"Effect": "Allow", "Action": "sts:AssumeRole", "Principal": {"Service": "lambda.amazonaws.com"}})
        self.fails(self.mutate(noop_plan, "aws_iam_role.realtime_authorizer[0]", assume_role_policy=bad), "noop",
                   "aws_iam_role.realtime_authorizer[0]: trust policy is not exactly lambda.amazonaws.com")

    def test_authorizer_policy_beyond_its_logs_fails(self):
        bad = policy({"Effect": "Allow", "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
                      "Resource": f"arn:aws:logs:{REGION}:{ACCOUNT}:log-group:*"})
        self.fails(self.mutate(noop_plan, "aws_iam_role_policy.realtime_authorizer[0]", policy=bad), "noop",
                   "authorizer policy is not exactly CreateLogStream/PutLogEvents")

    def test_managed_policy_on_a_slice_role_fails(self):
        plan = noop_plan()
        plan["resource_changes"].append(managed("aws_iam_role_policy_attachment.x", "aws_iam_role_policy_attachment", ["create"],
                                                {"role": "sb12-vercel-realtime", "policy_arn": "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"}))
        self.fails(plan, "noop", "aws_iam_role_policy_attachment.x: managed policy on sb12-vercel-realtime")

    # --- Lambda permission
    def test_permission_without_source_arn_fails(self):
        plan = create_plan()
        del change_of(plan, "aws_lambda_permission.realtime_authorizer_appsync[0]")["after_unknown"]["source_arn"]
        self.fails(plan, "create", "aws_lambda_permission.realtime_authorizer_appsync[0]: source_arn is missing")
        self.fails(self.mutate(noop_plan, "aws_lambda_permission.realtime_authorizer_appsync[0]", source_arn=None), "noop",
                   "source_arn is missing")

    def test_permission_source_arn_must_be_this_api(self):
        for value in (f"arn:aws:appsync:{REGION}:{ACCOUNT}:apis/*", f"arn:aws:appsync:{REGION}:{ACCOUNT}:apis/otherapi",
                      f"{API_ARN}/*", f"arn:aws:appsync:us-east-1:{ACCOUNT}:apis/{API_ID}"):
            with self.subTest(value=value):
                self.fails(self.mutate(noop_plan, "aws_lambda_permission.realtime_authorizer_appsync[0]", source_arn=value), "noop",
                           "is not the sb12-events API ARN")
        plan = create_plan()
        plan["configuration"]["root_module"]["resources"][0]["expressions"]["source_arn"]["references"] = refs("aws_appsync_api.other[0].api_arn")
        self.fails(plan, "create", "source_arn is not configured as aws_appsync_api.events[0].api_arn")

    def test_permission_for_another_principal_fails(self):
        for principal in ("apigateway.amazonaws.com", "*", f"arn:aws:iam::{ACCOUNT}:root"):
            with self.subTest(principal=principal):
                self.fails(self.mutate(create_plan, "aws_lambda_permission.realtime_authorizer_appsync[0]", principal=principal), "create",
                           "expected lambda:InvokeFunction for appsync.amazonaws.com")
        self.fails(self.mutate(noop_plan, "aws_lambda_permission.realtime_authorizer_appsync[0]", source_account=None), "noop",
                   "permission source_account is not this account")

    def test_second_permission_or_function_url_fails(self):
        plan = noop_plan()
        plan["resource_changes"].append(managed("aws_lambda_function_url.x", "aws_lambda_function_url", ["create"],
                                                {"function_name": "sb12-realtime-authorizer", "authorization_type": "AWS_IAM",
                                                 "region": REGION, "tags": {"Name": "sb12-x"}}))
        self.fails(plan, "noop", "aws_lambda_function_url.x: another aws_lambda_function_url on sb12-realtime-authorizer")

    # --- namespace and API auth
    def test_namespace_subscribe_auth_must_be_lambda_only(self):
        for modes in ([{"auth_type": "API_KEY"}], [{"auth_type": "AWS_IAM"}], [{"auth_type": "AWS_LAMBDA"}, {"auth_type": "AWS_IAM"}], []):
            with self.subTest(modes=modes):
                self.fails(self.mutate(create_plan, "aws_appsync_channel_namespace.ws[0]", subscribe_auth_mode=modes), "create",
                           "namespace ws subscribe auth")

    def test_namespace_publish_auth_must_be_iam_only(self):
        for modes in ([{"auth_type": "AWS_LAMBDA"}], [{"auth_type": "AWS_IAM"}, {"auth_type": "API_KEY"}], []):
            with self.subTest(modes=modes):
                self.fails(self.mutate(noop_plan, "aws_appsync_channel_namespace.ws[0]", publish_auth_mode=modes), "noop",
                           "namespace ws publish auth")

    def test_namespace_handler_code_is_checked(self):
        for code, finding in ((HANDLERS.replace("util.unauthorized()", "return"), "does not reject on handlerContext"),
                              (HANDLERS + "export function onPublish(ctx) { return ctx.events; }\n", "must not export onPublish"),
                              (None, "code_handlers is not known at plan time")):
            with self.subTest(finding=finding):
                self.fails(self.mutate(create_plan, "aws_appsync_channel_namespace.ws[0]", code_handlers=code), "create", finding)
        self.fails(create_plan(), "create", "code_handlers sha256", "--expect-handlers-sha256", "0" * 64)
        plan = self.mutate(noop_plan, "aws_appsync_channel_namespace.ws[0]",
                           handler_configs=[{"on_subscribe": [{"behavior": "DIRECT", "integration": [{"data_source_name": "x"}]}]}])
        self.fails(plan, "noop", "must not use data-source")

    def test_api_auth_configuration_is_pinned(self):
        cases = [
            (lambda c: c["auth_provider"].append({"auth_type": "API_KEY", "cognito_config": [], "lambda_authorizer_config": [],
                                                  "openid_connect_config": []}), "expected exactly AWS_IAM + AWS_LAMBDA"),
            (lambda c: c.update(connection_auth_mode=[{"auth_type": "AWS_IAM"}]), "API connection_auth_mode"),
            (lambda c: c.update(default_publish_auth_mode=[{"auth_type": "AWS_LAMBDA"}]), "API default_publish_auth_mode"),
            (lambda c: c.update(default_subscribe_auth_mode=[{"auth_type": "AWS_IAM"}]), "API default_subscribe_auth_mode"),
            (lambda c: c.update(log_config=[{"cloudwatch_logs_role_arn": ROLE_ARN, "log_level": "ALL"}]), "API logging must stay off"),
            (lambda c: c["auth_provider"][1]["lambda_authorizer_config"][0].update(authorizer_result_ttl_in_seconds=3600), "authorizer cache TTL 3600"),
            (lambda c: c["auth_provider"][1]["lambda_authorizer_config"][0].update(identity_validation_expression=".*"), "identity_validation_expression"),
            (lambda c: c["auth_provider"][1]["lambda_authorizer_config"][0].update(
                authorizer_uri=FUNCTION_ARN.replace("realtime-authorizer", "other")), "Lambda authorizer is"),
        ]
        for edit, finding in cases:
            with self.subTest(finding=finding):
                plan = create_plan()
                edit(change_of(plan, "aws_appsync_api.events[0]")["after"]["event_config"][0])
                self.fails(plan, "create", finding)

    # --- regions
    def test_any_region_other_than_eu_south_1_fails(self):
        self.fails(self.mutate(create_plan, "aws_appsync_api.events[0]", region="us-east-1"), "create", "aws_appsync_api.events[0]: region 'us-east-1'")
        self.fails(self.mutate(noop_plan, "aws_lambda_function.realtime_authorizer[0]", region="eu-west-1"), "noop", "region 'eu-west-1'")
        plan = create_plan()
        change_of(plan, "aws_appsync_api.events[0]")["after"]["event_config"][0]["auth_provider"][1]["lambda_authorizer_config"][0][
            "authorizer_uri"] = FUNCTION_ARN.replace(REGION, "eu-west-1")
        self.fails(plan, "create", "Lambda authorizer is")
        plan = noop_plan()
        change_of(plan, "aws_appsync_api.events[0]")["after"]["dns"]["HTTP"] = "x.appsync-api.us-east-1.amazonaws.com"
        self.fails(plan, "noop", "API dns has no single http host in eu-south-1")
        plan = noop_plan()
        plan["prior_state"]["values"]["root_module"]["resources"][1]["values"]["region"] = "us-east-1"
        self.fails(plan, "noop", "expected 311011099108/eu-south-1")

    # --- function
    def test_function_spec_is_pinned(self):
        for values, finding in (({"reserved_concurrent_executions": 5}, "must not reserve concurrency"),
                                ({"architectures": ["x86_64"]}, "function architectures"),
                                ({"timeout": 30}, "function timeout"),
                                ({"logging_config": [{"log_format": "JSON", "log_group": "/aws/lambda/x"}]}, "function logs"),
                                ({"role": f"arn:aws:iam::{ACCOUNT}:role/sb12-worker-task"}, "function role")):
            with self.subTest(finding=finding):
                self.fails(self.mutate(noop_plan, "aws_lambda_function.realtime_authorizer[0]", **values), "noop", finding)
        self.fails(create_plan(), "create", "!= --expect-zip-sha256-base64", "--expect-zip-sha256-base64", "A" * 43 + "=")

    def test_ticket_keys_must_be_public_keys(self):
        for keys, finding in (({"plan-k1": pem("PRIVATE")}, "private key material is never allowed"),
                              ({"plan-k1": pem("EC PRIVATE")}, "private key material is never allowed"),
                              ({"bad kid!": pem()}, "is not kid => SPKI PEM public key"),
                              ({"plan-k1": "not a pem"}, "is not kid => SPKI PEM public key"),
                              ({f"k{i}": pem() for i in range(11)}, "more than 10 keys")):
            with self.subTest(finding=finding):
                env = [{"variables": {"TICKET_PUBLIC_KEYS": json.dumps(keys)}}]
                self.fails(self.mutate(create_plan, "aws_lambda_function.realtime_authorizer[0]", environment=env), "create", finding)
        env = [{"variables": {"TICKET_PUBLIC_KEYS": "{}", "DEBUG": "1"}}]
        self.fails(self.mutate(noop_plan, "aws_lambda_function.realtime_authorizer[0]", environment=env), "noop", "expected only TICKET_PUBLIC_KEYS")

    # --- base gate interplay
    def test_unexpected_base_finding_fails(self):
        plan = self.mutate(noop_plan, "aws_cloudwatch_log_group.realtime_authorizer[0]", name="/x/realtime-authorizer")
        err = self.fails(plan, "noop", "base gate: aws_cloudwatch_log_group.realtime_authorizer[0]: name '/x/realtime-authorizer' lacks the sb12 prefix")
        self.assertIn("authorizer log group is not /sb12/realtime-authorizer", err)

    def test_near_miss_of_an_expected_finding_is_not_dropped(self):
        plan = self.mutate(create_plan, "aws_appsync_channel_namespace.ws[0]", name="wss")
        err = self.fails(plan, "create", "namespace name 'wss', expected ws")
        self.assertIn("base gate: aws_appsync_channel_namespace.ws[0]: name 'wss' lacks the sb12 prefix", err)

    def test_broken_base_gate_fails(self):
        fake_dir = tempfile.mkdtemp(dir=TMP)
        shutil.copy(SCRIPT, os.path.join(fake_dir, "review_appsync_plan.py"))
        for body in ("raise SystemExit('boom')\n",
                     "import json, sys\nprint(json.dumps({'verdict': 'PASS'}))\nprint('warning', file=sys.stderr)\n"):
            with self.subTest(body=body), open(os.path.join(fake_dir, "review_plan.py"), "w") as handle:
                handle.write(body)
            code, out, err = run(create_plan(), "create", script=os.path.join(fake_dir, "review_appsync_plan.py"))
            self.assertEqual(code, 1, out)
            self.assertIn("base gate did not run cleanly", err)

    def test_drift_on_slice_outside_benign_mirrors_fails(self):
        plan = noop_plan()
        before = copy.deepcopy(change_of(plan, "aws_iam_role.vercel_realtime[0]")["after"])
        drifted = dict(before, max_session_duration=43200)
        plan["resource_drift"] = [{"address": "aws_iam_role.vercel_realtime[0]", "type": "aws_iam_role",
                                   "change": {"actions": ["update"], "before": before, "after": drifted}}]
        self.fails(plan, "noop", "drift outside Terraform: aws_iam_role.vercel_realtime[0].max_session_duration")
        plan["resource_drift"][0]["change"]["after"] = dict(before, inline_policy=[{"name": "sb12-vercel-realtime"}])
        self.passes(plan, "noop")

    # --- review pr-1651 B1: the base gate accepts ws, so the wrapper no longer drops it
    def test_good_plans_drop_only_the_two_order_dependent_findings(self):
        summary_path = os.path.join(TMP, "summary.json")
        for plan_fn, mode in ((create_plan, "create"), (noop_plan, "noop")):
            with self.subTest(mode=mode):
                out = self.passes(plan_fn(), mode, "--summary-out", summary_path)
                self.assertNotIn("name 'ws'", out)
                with open(summary_path) as handle:
                    summary = json.load(handle)
                # Present (main's base gate) or not reported (#1630's): never required, never a third one.
                self.assertEqual(sorted(summary["base_findings_dropped"] + summary["base_findings_not_reported"]), ORDER_DEPENDENT_FINDINGS)

    def test_namespace_without_its_sb12_name_tag_fails(self):
        for plan_fn, mode in ((noop_plan, "noop"), (create_plan, "create")):
            with self.subTest(mode=mode):
                err = self.fails(self.mutate(plan_fn, NS, tags={"Issue": "BORD-1111"}), mode, f"base gate: {WS_FINDING}")
                self.assertIn("namespace ws Name tag None, expected sb12-events-ws", err)
        err = self.fails(self.mutate(noop_plan, NS, tags=tags("sb12-other")), "noop", "namespace ws Name tag 'sb12-other', expected sb12-events-ws")
        self.assertNotIn("base gate:", err)


class BaseGateContractNameTest(unittest.TestCase):
    """review_plan.py CONTRACT_NAMES: exactly the name "ws", only on aws_appsync_channel_namespace, only
    under its `name` key and only with a Name tag "sb12-..." (tags, else tags_all). All else unchanged."""

    def gate(self, after, rtype="aws_appsync_channel_namespace", address=NS, actions=("create",)):
        return base_gate([managed(address, rtype, list(actions), dict({"region": REGION}, **after))])

    def test_ws_with_an_sb12_name_tag_passes(self):
        for label, after in (("tags", {"name": "ws", "tags": tags("sb12-events-ws")}),
                             ("tags + tags_all (re-plan after apply)", {"name": "ws", "tags": tags("sb12-events-ws"),
                                                                        "tags_all": dict(tags("sb12-events-ws"), Project="sb12")}),
                             ("tags without Name, tags_all Name", {"name": "ws", "tags": {"Issue": "BORD-1111"}, "tags_all": tags("sb12-events-ws")})):
            for actions in (("create",), ("no-op",)):
                with self.subTest(label=label, actions=actions):
                    self.assertEqual(self.gate(after, actions=actions), (0, []))

    def test_ws_without_an_sb12_name_tag_still_fails(self):
        for label, extra in (("no tags", {"tags": None}), ("empty tags", {"tags": {}}), ("no Name tag", {"tags": {"Issue": "BORD-1111"}}),
                             ("Name not sb12", {"tags": tags("events-ws")}), ("Name 'sb12' (no dash)", {"tags": tags("sb12")}),
                             ("Name sb12/ws", {"tags": tags("sb12/ws")}), ("Name /sb12/ws", {"tags": tags("/sb12/ws")}),
                             ("Name null, tags_all sb12", {"tags": {"Name": None}, "tags_all": tags("sb12-events-ws")}),
                             ("tags Name wins over tags_all", {"tags": tags("events-ws"), "tags_all": tags("sb12-events-ws")}),
                             ("tags_all Name not sb12", {"tags": {}, "tags_all": tags("events-ws")})):
            with self.subTest(label=label):
                code, findings = self.gate(dict({"name": "ws"}, **extra))
                self.assertEqual(code, 1)
                self.assertIn(WS_FINDING, findings)

    def test_only_the_exact_name_type_and_key_are_accepted(self):
        for name in ("wss", "WS", "ws ", " ws", "w", "ws2", "default"):
            with self.subTest(name=name):
                self.assertEqual(self.gate({"name": name, "tags": tags("sb12-events-ws")}), (1, [f"{NS}: name {name!r} lacks the sb12 prefix"]))
        for rtype in ("aws_appsync_api", "aws_iam_role", "aws_cloudwatch_log_group", "aws_sqs_queue", "aws_apigatewayv2_stage", "aws_ecs_cluster"):
            with self.subTest(rtype=rtype):
                address = f"{rtype}.ws[0]"
                self.assertEqual(self.gate({"name": "ws", "tags": tags("sb12-events-ws")}, rtype, address), (1, [f"{address}: name 'ws' lacks the sb12 prefix"]))
        # "ws" under another name key is no contract name, and then even the `name` "ws" is not accepted.
        self.assertEqual(self.gate({"name": "ws", "family": "ws", "tags": tags("sb12-events-ws")}), (1, [WS_FINDING, WS_FINDING]))
        self.assertEqual(self.gate({"name": "sb12-x", "log_group_name": "ws", "tags": tags("sb12-events-ws")}), (1, [WS_FINDING]))
        # Accepting "ws" accepts nothing else on the namespace.
        self.assertEqual(self.gate({"name": "ws", "family": "other", "tags": tags("sb12-events-ws")}), (1, [f"{NS}: name 'other' lacks the sb12 prefix"]))
        # A deleted namespace is not name-checked at all (unchanged).
        self.assertEqual(base_gate([managed(NS, "aws_appsync_channel_namespace", ["delete"], None)])[1], [f"{NS}: action ['delete'] is not allowed"])


if __name__ == "__main__":
    unittest.main(verbosity=1)
