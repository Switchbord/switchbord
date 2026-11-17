#!/usr/bin/env python3
"""Fixture tests for review_worker_plan.py (stdlib only; runs review_plan.py as its base gate).

Run: python3 infra/aws/scripts/test_review_worker_plan.py
The fixtures mirror `terraform show -json` shapes of the applied sb12-worker service: a
create plan (first apply, desired 0) and an update plan (new task-definition revision,
desired 1, health check). Every unsafe variant must FAIL with a specific finding.
"""

import copy
import json
import os
import subprocess
import sys
import tempfile
import unittest

SCRIPT = os.environ.get("REVIEW_WORKER_PLAN_SCRIPT") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "review_worker_plan.py")
ACCOUNT = "311011099108"
REGION = "eu-south-1"
SECRET_ARN = f"arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:sb12/worker/env-AbC123"
MEDIA = f"sb12-media-{ACCOUNT}-{REGION}"
IMAGE = f"{ACCOUNT}.dkr.ecr.{REGION}.amazonaws.com/sb12-worker:" + "0" * 40
SECRET_KEYS = ["INTERNAL_API_KEY", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY"]
ENV = {
    "GB_AGENT_PROACTIVE_AUTO_SEND_ENABLED": "false",
    "NEXT_PUBLIC_APP_URL": "https://app.switchbord.ai",
    "NODE_ENV": "production",
    "STORAGE_BUCKET_ASSETS": MEDIA,
    "STORAGE_BUCKET_ATTACHMENTS": MEDIA,
    "STORAGE_BUCKET_MEDIA": MEDIA,
    "STORAGE_DRIVER": "s3_compatible",
    "STORAGE_FORCE_PATH_STYLE": "false",
    "STORAGE_REGION": REGION,
}
HEALTH = {"command": ["CMD", "node", "/app/apps/worker/healthcheck.mjs"], "interval": 30, "retries": 3, "startPeriod": 60, "timeout": 5}
TD = "aws_ecs_task_definition.worker"
SERVICE = "aws_ecs_service.worker"
RUNNING_ALARM = "aws_cloudwatch_metric_alarm.worker_running_tasks"


def container(health=None, env=None):
    definition = {
        "name": "worker",
        "image": IMAGE,
        "essential": True,
        "readonlyRootFilesystem": False,
        "stopTimeout": 120,
        "environment": [{"name": k, "value": v} for k, v in sorted((env or ENV).items())],
        "secrets": [{"name": k, "valueFrom": f"{SECRET_ARN}:{k}::"} for k in SECRET_KEYS],
        "portMappings": [],
        "mountPoints": [],
        "linuxParameters": {"initProcessEnabled": True},
        "logConfiguration": {"logDriver": "awslogs", "options": {
            "awslogs-group": "/sb12/worker", "awslogs-region": REGION, "awslogs-stream-prefix": "worker"}},
    }
    if health:
        definition["healthCheck"] = health
    return [definition]


def change(address, actions, after, reason=None):
    rtype, name = address.split(".")[0], address.split(".")[1].split("[")[0]
    entry = {"address": address, "mode": "managed", "type": rtype, "name": name,
             "change": {"actions": actions, "after": after, "after_unknown": {}}}
    if reason:
        entry["action_reason"] = reason
    return entry


def worker_plan(mode="create"):
    update = mode == "update"
    desired = 1 if update else 0
    td_after = {
        "region": REGION, "family": "sb12-worker", "requires_compatibilities": ["FARGATE"], "network_mode": "awsvpc",
        "cpu": "512", "memory": "1024", "runtime_platform": [{"cpu_architecture": "X86_64", "operating_system_family": "LINUX"}],
        "execution_role_arn": f"arn:aws:iam::{ACCOUNT}:role/sb12-worker-exec",
        "task_role_arn": f"arn:aws:iam::{ACCOUNT}:role/sb12-worker-task",
        "skip_destroy": True, "volume": [], "tags": {"Name": "sb12-worker"},
        "container_definitions": json.dumps(container(HEALTH if update else None)),
    }
    service_after = {
        "region": REGION, "name": "sb12-worker", "cluster": f"arn:aws:ecs:{REGION}:{ACCOUNT}:cluster/sb12",
        "launch_type": "FARGATE", "desired_count": desired, "scheduling_strategy": "REPLICA",
        "deployment_minimum_healthy_percent": 0, "deployment_maximum_percent": 100,
        "deployment_circuit_breaker": [{"enable": True, "rollback": True}],
        "deployment_controller": [{"type": "ECS"}],
        "deployment_configuration": [{"strategy": "ROLLING", "bake_time_in_minutes": "0", "lifecycle_hook": [],
                                      "linear_configuration": [], "canary_configuration": []}],
        "enable_execute_command": False, "propagate_tags": "SERVICE", "availability_zone_rebalancing": "DISABLED",
        "load_balancer": [], "tags": {"Name": "sb12-worker"},
        "network_configuration": [{"assign_public_ip": True, "subnets": ["subnet-a", "subnet-b"], "security_groups": ["sg-worker"]}],
    }
    running_after = {"region": REGION, "alarm_name": "sb12-worker-running-tasks", "namespace": "AWS/ECS",
                     "statistic": "SampleCount", "threshold": desired,
                     "treat_missing_data": "breaching" if desired else "notBreaching", "tags": {"Name": "sb12-worker-running-tasks"}}
    errors_after = {"region": REGION, "alarm_name": "sb12-worker-error-logs", "tags": {"Name": "sb12-worker-error-logs"}}
    filter_after = {"region": REGION, "name": "sb12-worker-error-lines", "log_group_name": "/sb12/worker",
                    "pattern": '"level\\":\\"error"'}
    if update:
        changes = [
            change(TD, ["delete", "create"], td_after, "replace_because_cannot_update"),
            change(SERVICE, ["update"], service_after),
            change(RUNNING_ALARM, ["update"], running_after),
            change("aws_cloudwatch_metric_alarm.worker_error_logs", ["no-op"], errors_after),
            change("aws_cloudwatch_log_metric_filter.worker_errors", ["no-op"], filter_after),
        ]
        outputs = {"worker_service": {"actions": ["update"]}, "vpc_id": {"actions": ["no-op"]}}
    else:
        changes = [
            change(TD, ["create"], td_after),
            change(SERVICE, ["create"], service_after),
            change(RUNNING_ALARM, ["create"], running_after),
            change("aws_cloudwatch_metric_alarm.worker_error_logs", ["create"], errors_after),
            change("aws_cloudwatch_log_metric_filter.worker_errors", ["create"], filter_after),
        ]
        outputs = {"worker_service": {"actions": ["create"]}, "vpc_id": {"actions": ["no-op"]}}
    changes.append(change("aws_vpc.main", ["no-op"], {"region": REGION, "tags": {"Name": "sb12-vpc"}}))
    resources = [
        {"address": "data.aws_caller_identity.current", "mode": "data", "values": {"account_id": ACCOUNT}},
        {"address": "data.aws_region.current", "mode": "data", "values": {"region": REGION}},
        {"address": "aws_secretsmanager_secret.worker_env", "mode": "managed", "values": {"arn": SECRET_ARN}},
        {"address": "aws_security_group.worker", "mode": "managed", "values": {"id": "sg-worker"}},
        {"address": 'aws_subnet.public["a"]', "mode": "managed", "values": {"id": "subnet-a"}},
        {"address": 'aws_subnet.public["b"]', "mode": "managed", "values": {"id": "subnet-b"}},
    ]
    return {"format_version": "1.2", "terraform_version": "1.11.4", "applyable": True, "resource_changes": changes,
            "output_changes": outputs, "resource_drift": [], "prior_state": {"values": {"root_module": {"resources": resources}}}}


def after(plan, address):
    return next(c for c in plan["resource_changes"] if c["address"] == address)["change"]["after"]


class ReviewWorkerPlanTest(unittest.TestCase):
    def run_review(self, plan, *flags):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as handle:
            json.dump(plan, handle)
            path = handle.name
        try:
            result = subprocess.run([sys.executable, SCRIPT, path, *flags], capture_output=True, text=True)
        finally:
            os.unlink(path)
        return result.returncode, result.stderr

    def assert_pass(self, plan, *flags):
        code, stderr = self.run_review(plan, *flags)
        self.assertEqual(code, 0, stderr)

    def assert_fail(self, plan, *flags, expect):
        code, stderr = self.run_review(plan, *flags)
        self.assertEqual(code, 1, stderr)
        self.assertIn(expect, stderr)

    def update_flags(self):
        return ("--mode", "update", "--expect-desired", "1")

    # Baselines.
    def test_create_baseline_passes(self):
        self.assert_pass(worker_plan("create"), "--mode", "create")

    def test_update_baseline_passes(self):
        self.assert_pass(worker_plan("update"), *self.update_flags())

    def test_no_change_plan_passes(self):
        # Terraform marks a plan without changes "applyable": false.
        plan = worker_plan("update")
        for entry in plan["resource_changes"]:
            entry["change"]["actions"] = ["no-op"]
            entry.pop("action_reason", None)
        plan["output_changes"]["worker_service"]["actions"] = ["no-op"]
        plan["applyable"] = False
        self.assert_pass(plan, *self.update_flags())

    def test_errored_or_incomplete_plan_fails(self):
        for key, value in (("errored", True), ("complete", False)):
            plan = worker_plan("update")
            plan[key] = value
            self.assert_fail(plan, *self.update_flags(), expect="plan errored, is incomplete, or is not applyable")

    def test_unapplyable_plan_with_changes_fails(self):
        plan = worker_plan("update")
        plan["applyable"] = False
        self.assert_fail(plan, *self.update_flags(), expect="plan errored, is incomplete, or is not applyable")

    # B1: the base gate must have run cleanly, and update mode keeps its task-definition findings.
    def test_base_gate_crash_fails(self):
        plan = worker_plan("update")
        after(plan, "aws_vpc.main")["tags"] = ["not-a-map"]  # review_plan.py raises on .get()
        self.assert_fail(plan, *self.update_flags(), expect="base gate did not run cleanly")

    def test_base_gate_crash_fails_in_create_mode(self):
        plan = worker_plan("create")
        after(plan, "aws_vpc.main")["tags"] = ["not-a-map"]
        self.assert_fail(plan, "--mode", "create", expect="base gate did not run cleanly")

    def test_update_task_definition_in_other_region_fails(self):
        plan = worker_plan("update")
        after(plan, TD)["region"] = "us-east-1"
        self.assert_fail(plan, *self.update_flags(), expect="base gate: aws_ecs_task_definition.worker: region 'us-east-1'")

    def test_update_task_definition_without_sb12_name_fails(self):
        plan = worker_plan("update")
        after(plan, TD)["tags"] = {"Name": "other-worker"}
        self.assert_fail(plan, *self.update_flags(), expect="base gate: aws_ecs_task_definition.worker: name 'other-worker'")

    def test_noop_resource_finding_is_not_dropped(self):
        plan = worker_plan("update")
        after(plan, "aws_vpc.main")["region"] = "us-east-1"
        self.assert_fail(plan, *self.update_flags(), expect="base gate: aws_vpc.main: region 'us-east-1'")

    # B2: only the ECS controller with the ROLLING strategy keeps one task at a time.
    def test_blue_green_strategy_fails(self):
        for mode, flags in (("update", self.update_flags()), ("create", ("--mode", "create"))):
            plan = worker_plan(mode)
            after(plan, SERVICE)["deployment_configuration"][0]["strategy"] = "BLUE_GREEN"
            self.assert_fail(plan, *flags, expect="deployment strategy 'BLUE_GREEN'")

    def test_linear_and_canary_strategies_fail(self):
        for strategy in ("LINEAR", "CANARY"):
            plan = worker_plan("update")
            after(plan, SERVICE)["deployment_configuration"][0]["strategy"] = strategy
            self.assert_fail(plan, *self.update_flags(), expect=f"deployment strategy '{strategy}'")

    def test_unpinned_strategy_fails(self):
        plan = worker_plan("update")
        after(plan, SERVICE)["deployment_configuration"] = []
        self.assert_fail(plan, *self.update_flags(), expect="deployment strategy None")

    def test_lifecycle_hook_fails(self):
        plan = worker_plan("update")
        after(plan, SERVICE)["deployment_configuration"][0]["lifecycle_hook"] = [{
            "hook_target_arn": f"arn:aws:lambda:{REGION}:{ACCOUNT}:function:sb12-hook",
            "role_arn": f"arn:aws:iam::{ACCOUNT}:role/sb12-hook", "lifecycle_stages": ["POST_SCALE_UP"]}]
        self.assert_fail(plan, *self.update_flags(), expect="lifecycle hooks and linear/canary settings are not allowed")

    def test_external_controller_fails(self):
        for controller in ("EXTERNAL", "CODE_DEPLOY"):
            plan = worker_plan("update")
            after(plan, SERVICE)["deployment_controller"] = [{"type": controller}]
            self.assert_fail(plan, *self.update_flags(), expect="must be ECS")

    def test_daemon_scheduling_fails(self):
        plan = worker_plan("update")
        after(plan, SERVICE)["scheduling_strategy"] = "DAEMON"
        self.assert_fail(plan, *self.update_flags(), expect="scheduling strategy 'DAEMON' must be REPLICA")

    def test_max_percent_above_100_fails(self):
        plan = worker_plan("update")
        after(plan, SERVICE)["deployment_maximum_percent"] = 200
        self.assert_fail(plan, *self.update_flags(), expect="deployment percents are not 0/100")

    # Nice-to-have: a running worker needs a container health check.
    def test_desired_one_without_health_check_fails(self):
        plan = worker_plan("update")
        after(plan, TD)["container_definitions"] = json.dumps(container(None))
        self.assert_fail(plan, *self.update_flags(), expect="desired_count 1 needs a container health check")

    def test_desired_one_in_create_mode_fails(self):
        plan = worker_plan("create")
        after(plan, SERVICE)["desired_count"] = 1
        self.assert_fail(plan, "--mode", "create", expect="desired_count 1, expected 0")

    # Secret-looking environment values.
    def test_secret_like_environment_values_fail(self):
        for value in ("sb_secret_abcdefghijklmnop", "https://user:hunter2@example.com/x", "whsec_abcdef", "xoxb-123-456"):
            plan = worker_plan("update")
            after(plan, TD)["container_definitions"] = json.dumps(container(HEALTH, dict(ENV, SOME_SETTING=value)))
            self.assert_fail(plan, *self.update_flags(), expect="environment SOME_SETTING has a secret-looking value")

    def test_plain_url_environment_value_passes(self):
        plan = worker_plan("update")
        after(plan, TD)["container_definitions"] = json.dumps(container(HEALTH, dict(ENV, DOCS_URL="https://docs.switchbord.ai/x")))
        self.assert_pass(plan, *self.update_flags())

    # Allowlist.
    def test_change_outside_worker_allowlist_fails(self):
        plan = worker_plan("update")
        plan["resource_changes"][-1]["change"]["actions"] = ["update"]
        self.assert_fail(plan, *self.update_flags(), expect="aws_vpc.main: ['update'] on a resource outside the worker allowlist")

    def test_service_replacement_fails(self):
        plan = worker_plan("update")
        entry = next(c for c in plan["resource_changes"] if c["address"] == SERVICE)
        entry["change"]["actions"] = ["delete", "create"]
        self.assert_fail(plan, *self.update_flags(), expect="aws_ecs_service.worker: ['delete', 'create'] not allowed in update mode")


if __name__ == "__main__":
    unittest.main(verbosity=2)
