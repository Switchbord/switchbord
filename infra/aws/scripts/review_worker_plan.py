#!/usr/bin/env python3
"""Fail-closed review of a saved foundation plan that touches the sb12-worker service (BORD-1108 A3).

Reads `terraform show -json PLAN` and exits 1 unless:
  * the base gate (review_plan.py --allow-noop, plus --allow-update in update mode) ran
    cleanly and reports nothing beyond the one expected task-definition replacement in update
    mode: account/region, sb12 names, policies, forbidden types, secret-bearing attributes.
    A crashed or otherwise unrecognised base-gate run fails this review;
  * the plan reports no drift and every change is inside the worker allowlist:
      --mode create  the first apply: exactly the five worker resources are created, the
                     worker_service output is added, everything else is a no-op;
      --mode update  later starts, stops and image deploys: in-place updates of the service,
                     the alarms and the metric filter, and a new task-definition revision
                     (skip_destroy keeps the old one registered); everything else is a no-op;
  * the planned task definition and service match the spec: Fargate X86_64 0.5 vCPU / 1 GB,
    foundation roles, awslogs to /sb12/worker, stopTimeout 120, secrets only as
    "<sb12/worker/env ARN>:<KEY>::", non-secret env on the BORD-1109 storage contract
    (aws_s3, eu-south-1, STORAGE_BUCKET = the media bucket, explicit STORAGE_PRIVATE_MEDIA, no
    other STORAGE_* names such as STORAGE_BUCKET_* or an endpoint), public subnets
    with a public IP and SG sb12-worker, min 0 % / max 100 % with the ECS controller, the
    ROLLING strategy and REPLICA scheduling (no lifecycle hooks, linear or canary settings),
    circuit breaker with rollback, no ECS exec, the expected desired count (0 in create
    mode), and a container health check whenever desired_count is 1.

Usage: python3 review_worker_plan.py PLAN.json [--mode create|update] [--expect-desired N]
                                     [--summary-out FILE]
Tests: python3 infra/aws/scripts/test_review_worker_plan.py
For the opt-in R1 image transition modes, see infra/aws/R1-WORKER-RELEASE.md.
"""

import argparse
import json
import os
import re
import subprocess
import sys

from review_worker_r1 import MODES as R1_MODES, review as review_r1

ACCOUNT = "311011099108"
REGION = "eu-south-1"
MEDIA_BUCKET = f"sb12-media-{ACCOUNT}-{REGION}"
IMAGE_RE = re.compile(rf"^{ACCOUNT}\.dkr\.ecr\.{REGION}\.amazonaws\.com/sb12-worker:[0-9a-f]{{40}}$")
SECRET_ARN_RE = re.compile(rf"^arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:sb12/worker/env-[A-Za-z0-9]{{6}}$")
SECRET_NAME_RE = re.compile(r"(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|CREDENTIAL|ACCESS_KEY|API_KEY|_KEY$|_DSN$|DB_URL$|DATABASE_URL$)")
SECRET_VALUE_RE = re.compile(
    r"^(eyJ|sk-|sk_|sb_secret_|AKIA|ASIA|EAA|ghp_|github_pat_|glpat-|whsec_|xox[abpr]-|postgres(ql)?://)"
    r"|^[A-Za-z][A-Za-z0-9+.-]*://[^/@\s:]+:[^/@\s]*@"  # credentials embedded in a URL
)
REQUIRED_ENV = {
    "NODE_ENV": "production",
    "STORAGE_DRIVER": "aws_s3",
    "STORAGE_REGION": REGION,
    "STORAGE_BUCKET": MEDIA_BUCKET,
    "GB_AGENT_PROACTIVE_AUTO_SEND_ENABLED": "false",
}
# BORD-1109 storage contract (PR #1605): the only STORAGE_* names the worker may set.
# Endpoint, public URL, path style and static keys do not apply to aws_s3, and the logical
# STORAGE_BUCKET_* names stay at the code defaults that app and api use.
STORAGE_ENV_NAMES = {
    "STORAGE_DRIVER",
    "STORAGE_REGION",
    "STORAGE_BUCKET",
    "STORAGE_PRIVATE_MEDIA",
    "STORAGE_LEGACY_PUBLIC_URLS",
    "STORAGE_MEDIA_URL_TTL_SECONDS",
    "STORAGE_PROVIDER_URL_TTL_SECONDS",
}
TASK_DEF = "aws_ecs_task_definition.worker"
SERVICE = "aws_ecs_service.worker"
IN_PLACE = {
    "aws_ecs_service.worker",
    "aws_cloudwatch_metric_alarm.worker_running_tasks",
    "aws_cloudwatch_log_metric_filter.worker_errors",
    "aws_cloudwatch_metric_alarm.worker_error_logs",
}
WORKER_ADDRESSES = {TASK_DEF} | IN_PLACE
NEW_OUTPUTS = {"worker_service"}
ERROR_PATTERN = '"level\\":\\"error"'
BENIGN_DRIFT = {
    "aws_iam_role": {"inline_policy", "managed_policy_arns"},
    "aws_rds_cluster": {"cluster_members", "enabled_cloudwatch_logs_exports"},
    "aws_route_table": {"route"},
    "aws_s3_bucket": {"cors_rule", "lifecycle_rule", "policy", "server_side_encryption_configuration", "versioning"},
    "aws_s3_bucket_server_side_encryption_configuration": {"rule"},
    "aws_security_group": {"egress", "ingress"},
}


def same_modulo_empty(left, right) -> bool:
    """Equal, treating None, [], {} and "" as the same empty value at any depth."""
    empty = (None, [], {}, "")
    if left in empty and right in empty:
        return True
    if isinstance(left, dict) and isinstance(right, dict):
        return all(same_modulo_empty(left.get(k), right.get(k)) for k in set(left) | set(right))
    if isinstance(left, list) and isinstance(right, list) and len(left) == len(right):
        return all(same_modulo_empty(a, b) for a, b in zip(left, right))
    return left == right


def main() -> int:
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("plan_json")
    parser.add_argument("--mode", choices=("create", "update", *R1_MODES), default="create")
    parser.add_argument("--expect-desired", type=int, choices=(0, 1))
    parser.add_argument("--summary-out")
    parser.add_argument("--r1-reference", help="Independently reviewed forward plan JSON, not the fresh candidate")
    parser.add_argument("--r1-reference-sha256", help="Trusted SHA-256 of the reviewed forward evidence")
    parser.add_argument("--r1-candidate-revision", type=int, help="Observed Terraform-tracked revision for rollback or reconciliation")
    args = parser.parse_args()
    if args.mode in R1_MODES:
        if not args.r1_reference or not re.fullmatch(r"[0-9a-f]{64}", args.r1_reference_sha256 or ""):
            parser.error("R1 modes require --r1-reference and its trusted --r1-reference-sha256")
        if (args.r1_candidate_revision is None) != (args.mode == "r1-forward"):
            parser.error("--r1-candidate-revision is required for rollback/reconcile only")
        if args.summary_out is not None or args.expect_desired not in (None, 1):
            parser.error("R1 modes pin desired count to one and report only to stdout/stderr")
        return review_r1(args, review_standard, TASK_DEF, SERVICE, WORKER_ADDRESSES, IMAGE_RE.fullmatch)
    if any(x is not None for x in (args.r1_reference, args.r1_reference_sha256, args.r1_candidate_revision)):
        parser.error("R1 evidence options require an R1 mode")

    with open(args.plan_json) as handle:
        plan = json.load(handle)
    return review_standard(args, plan)


def review_standard(args, plan, *, r1=False) -> int:
    expect_desired = 0 if args.expect_desired is None and args.mode == "create" else args.expect_desired
    problems: list[str] = []
    actions: dict[str, list[str]] = {}

    # 1. Base gate (same account/region/name/policy rules as the foundation). Only a clean run
    # counts: exit 0 with verdict PASS and an empty stderr, or exit 1 with verdict FAIL and only
    # PROBLEM lines on stderr. Anything else (a traceback, a missing script, a warning) fails
    # this review, because the base findings cannot be trusted then.
    base_cmd = [sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "review_plan.py"), args.plan_json, "--allow-noop"]
    if args.mode == "update":
        base_cmd.append("--allow-update")
    base = subprocess.run(base_cmd, capture_output=True, text=True)
    managed = [c for c in plan.get("resource_changes", []) if c.get("mode") == "managed"]
    noop = {c["address"] for c in managed if c["change"]["actions"] == ["no-op"]}
    stderr_lines = [line for line in base.stderr.splitlines() if line.strip()]
    try:
        base_verdict = json.loads(base.stdout.splitlines()[0]).get("verdict")
    except (IndexError, ValueError, AttributeError):
        base_verdict = None
    ran_cleanly = (base.returncode == 0 and base_verdict == "PASS" and not stderr_lines) or (
        base.returncode == 1
        and base_verdict == "FAIL"
        and bool(stderr_lines)
        and all(line.startswith("PROBLEM: ") for line in stderr_lines)
    )
    if not ran_cleanly:
        problems.append(f"base gate did not run cleanly (exit {base.returncode}, verdict {base_verdict!r})")
    base_problems = [line[len("PROBLEM: "):] for line in stderr_lines if line.startswith("PROBLEM: ")]
    if args.mode == "update":
        # A new task-definition revision is the one replacement update mode expects; it is
        # reviewed below. Drop exactly those findings: any other finding on the task
        # definition (region, name, forbidden attribute) still fails the review.
        expected = {f"{TASK_DEF}: action {a} is not allowed" for a in (["delete", "create"], ["create", "delete"])}
        expected.add(f"{TASK_DEF}: replacement (replace_because_cannot_update)")
        base_problems = [p for p in base_problems if p not in expected]
    problems += [f"base gate: {p}" for p in base_problems]

    # 2. Plan-level facts. Terraform marks a plan without changes as not applyable, which is
    # fine for a no-op review. Only an already matched R1 graph can be incomplete.
    has_changes = any(c["change"]["actions"] != ["no-op"] for c in managed) or any(
        o.get("actions") != ["no-op"] for o in plan.get("output_changes", {}).values()
    )
    if plan.get("errored") or (not r1 and plan.get("complete") is False) or (has_changes and plan.get("applyable") is False):
        problems.append("plan errored, is incomplete, or is not applyable")
    if plan.get("terraform_version") != "1.11.4":
        problems.append(f"terraform_version {plan.get('terraform_version')!r}, expected 1.11.4")
    # Refresh fills computed mirrors of separately managed children (role inline policies,
    # SG rules, bucket sub-resources, route-table routes, cluster members). That drift is
    # benign only on unchanged resources, only in these attributes, and only if Terraform
    # does not mark the attribute as relevant to the plan.
    relevant = {(r["resource"], r["attribute"][0]) for r in plan.get("relevant_attributes", []) if r.get("attribute")}
    drift_summary = {}
    # R1 has already checked the entire drift list, including both sides of any
    # reconciled service revision. It does not inherit these normalization waivers.
    for drift in ([] if r1 else plan.get("resource_drift", [])):
        address, change = drift["address"], drift["change"]
        before, after_state = change.get("before") or {}, change.get("after") or {}
        # null <-> [] / {} / "" is provider normalization on refresh, not a change.
        changed = sorted(k for k in set(before) | set(after_state) if not same_modulo_empty(before.get(k), after_state.get(k)))
        if not changed:
            continue
        drift_summary[address] = changed
        benign = BENIGN_DRIFT.get(drift["type"], set())
        if address not in noop:
            problems.append(f"drift on {address}, which this plan also changes")
        for attribute in changed:
            if attribute not in benign or (address, attribute) in relevant:
                problems.append(f"drift outside Terraform: {address}.{attribute}")

    prior = {r["address"]: r.get("values", {}) for r in plan.get("prior_state", {}).get("values", {}).get("root_module", {}).get("resources", [])}
    secret_arn = prior.get("aws_secretsmanager_secret.worker_env", {}).get("arn", "")
    worker_sg = prior.get("aws_security_group.worker", {}).get("id")
    public_subnets = sorted(v.get("id") for a, v in prior.items() if a.startswith("aws_subnet.public["))
    if not SECRET_ARN_RE.match(secret_arn):
        problems.append(f"sb12/worker/env secret ARN not found in prior state ({secret_arn!r})")
    if not worker_sg or len(public_subnets) != 2:
        problems.append("worker SG or the two public subnets are missing from prior state")

    # 3. Allowlist of actions.
    after: dict[str, dict] = {}
    for change in plan.get("resource_changes", []):
        if change.get("mode") != "managed":
            continue
        address = change["address"]
        act = change["change"]["actions"]
        actions[address] = act
        after[address] = change["change"].get("after") or {}
        if address not in WORKER_ADDRESSES:
            if act != ["no-op"]:
                problems.append(f"{address}: {act} on a resource outside the worker allowlist")
            continue
        if args.mode == "create":
            allowed = [["create"]]
        elif address == TASK_DEF:
            allowed = [["no-op"], ["create", "delete"], ["delete", "create"]]
        else:
            allowed = [["no-op"], ["update"]]
        if act not in allowed:
            problems.append(f"{address}: {act} not allowed in {args.mode} mode (allowed {allowed})")
    missing = WORKER_ADDRESSES - set(actions)
    if missing:
        problems.append(f"worker resources absent from the plan: {sorted(missing)}")

    for name, change in plan.get("output_changes", {}).items():
        act = change.get("actions")
        if name in NEW_OUTPUTS:
            allowed = [["create"]] if args.mode == "create" else [["no-op"], ["update"]]
        else:
            allowed = [["no-op"]]
        if act not in allowed:
            problems.append(f"output {name}: {act} not allowed in {args.mode} mode")
    if args.mode == "create" and not NEW_OUTPUTS <= set(plan.get("output_changes", {})):
        problems.append("worker_service output is not added")

    # 4. Spec of the planned task definition.
    td = after.get(TASK_DEF, {})
    facts: dict = {"secret_arn": secret_arn}
    expect = lambda ok, message: ok or problems.append(message)  # noqa: E731
    expect(td.get("family") == "sb12-worker", f"task family {td.get('family')!r}")
    expect(td.get("requires_compatibilities") == ["FARGATE"] and td.get("network_mode") == "awsvpc", "task is not FARGATE/awsvpc")
    expect((td.get("cpu"), td.get("memory")) == ("512", "1024"), f"task size {td.get('cpu')}/{td.get('memory')}, expected 512/1024")
    expect(td.get("runtime_platform") == [{"cpu_architecture": "X86_64", "operating_system_family": "LINUX"}], f"runtime_platform {td.get('runtime_platform')}")
    expect(td.get("execution_role_arn") == f"arn:aws:iam::{ACCOUNT}:role/sb12-worker-exec", "execution role is not sb12-worker-exec")
    expect(td.get("task_role_arn") == f"arn:aws:iam::{ACCOUNT}:role/sb12-worker-task", "task role is not sb12-worker-task")
    expect(td.get("skip_destroy") is True, "skip_destroy must be true (keep old revisions for rollback)")
    try:
        containers = json.loads(td.get("container_definitions") or "null")
    except json.JSONDecodeError:
        containers = None
    if not isinstance(containers, list) or len(containers) != 1:
        problems.append("container_definitions is not known at plan time or is not exactly one container")
        containers = [{}]
    c = containers[0]
    env = {e["name"]: e["value"] for e in c.get("environment", [])}
    secrets = {s["name"]: s["valueFrom"] for s in c.get("secrets", [])}
    log = c.get("logConfiguration") or {}
    opts = log.get("options") or {}
    expect(c.get("name") == "worker" and c.get("essential") is True, "container is not the essential 'worker'")
    expect(bool(IMAGE_RE.match(c.get("image", ""))), f"image {c.get('image')!r} is not sb12-worker:<40-hex sha>")
    expect(c.get("stopTimeout") == 120, f"stopTimeout {c.get('stopTimeout')}")
    expect(isinstance(c.get("readonlyRootFilesystem"), bool), "readonlyRootFilesystem is not set explicitly")
    expect(not c.get("portMappings"), "container must not expose ports")
    expect(log.get("logDriver") == "awslogs" and opts.get("awslogs-group") == "/sb12/worker" and opts.get("awslogs-region") == REGION, "logs are not awslogs to /sb12/worker in eu-south-1")
    expect(bool(secrets), "no secrets are injected")
    for name, value_from in secrets.items():
        expect(value_from == f"{secret_arn}:{name}::", f"secret {name} valueFrom is not <sb12/worker/env ARN>:{name}::")
    expect(not set(env) & set(secrets), f"names in both environment and secrets: {sorted(set(env) & set(secrets))}")
    for name, value in env.items():
        expect(not SECRET_NAME_RE.search(name), f"environment {name} looks secret; use sb12/worker/env")
        expect(not SECRET_VALUE_RE.match(value), f"environment {name} has a secret-looking value")
        if name.startswith("STORAGE_"):
            expect(name in STORAGE_ENV_NAMES, f"environment {name} is outside the aws_s3 storage contract")
    for name, value in REQUIRED_ENV.items():
        expect(env.get(name) == value, f"environment {name} should be {value!r}, got {env.get(name)!r}")
    expect(
        env.get("STORAGE_PRIVATE_MEDIA") in ("true", "false"),
        f"environment STORAGE_PRIVATE_MEDIA must be explicit 'true' or 'false' (same as app/api), got {env.get('STORAGE_PRIVATE_MEDIA')!r}",
    )
    volumes = {v.get("name") for v in td.get("volume") or []}
    for mount in c.get("mountPoints", []):
        expect(mount.get("sourceVolume") in volumes, f"mount {mount} has no task volume")
    facts["container"] = {
        "image": c.get("image"),
        "readonlyRootFilesystem": c.get("readonlyRootFilesystem"),
        "healthCheck": c.get("healthCheck"),
        "environment_names": sorted(env),
        "secret_names": sorted(secrets),
        "secret_value_from_prefix_ok": all(v == f"{secret_arn}:{k}::" for k, v in secrets.items()),
    }

    # 5. Spec of the planned service.
    svc = after.get(SERVICE, {})
    net = (svc.get("network_configuration") or [{}])[0]
    breaker = (svc.get("deployment_circuit_breaker") or [{}])[0]
    expect(svc.get("name") == "sb12-worker", f"service name {svc.get('name')!r}")
    expect(svc.get("cluster") == f"arn:aws:ecs:{REGION}:{ACCOUNT}:cluster/sb12", "service is not in cluster sb12")
    expect(svc.get("launch_type") == "FARGATE", "service launch_type is not FARGATE")
    expect(svc.get("deployment_minimum_healthy_percent") == 0 and svc.get("deployment_maximum_percent") == 100, "deployment percents are not 0/100")
    expect(breaker.get("enable") is True and breaker.get("rollback") is True, "circuit breaker with rollback is not enabled")
    expect(svc.get("enable_execute_command") is False, "ECS exec must be disabled")
    expect(svc.get("propagate_tags") == "SERVICE", "propagate_tags is not SERVICE")
    expect(svc.get("availability_zone_rebalancing") == "DISABLED", "AZ rebalancing must be DISABLED")
    expect(not svc.get("load_balancer"), "service must not have a load balancer")
    # min 0 % / max 100 % prevents overlap only with the ECS controller and ROLLING deploys.
    dcfg = (svc.get("deployment_configuration") or [{}])[0]
    expect(dcfg.get("strategy") == "ROLLING", f"deployment strategy {dcfg.get('strategy')!r}: only ROLLING keeps a single task")
    expect(
        not any(dcfg.get(k) for k in ("lifecycle_hook", "linear_configuration", "canary_configuration")),
        "deployment lifecycle hooks and linear/canary settings are not allowed",
    )
    expect(svc.get("deployment_controller") == [{"type": "ECS"}], f"deployment controller {svc.get('deployment_controller')!r} must be ECS")
    expect(svc.get("scheduling_strategy") == "REPLICA", f"scheduling strategy {svc.get('scheduling_strategy')!r} must be REPLICA")
    expect(net.get("assign_public_ip") is True, "assign_public_ip must be true (no NAT)")
    expect(sorted(net.get("subnets") or []) == public_subnets, "service subnets are not the two public subnets")
    expect(net.get("security_groups") == [worker_sg], "service SG is not sb12-worker only")
    desired = svc.get("desired_count")
    expect(desired in (0, 1), f"desired_count {desired} is not 0 or 1")
    if expect_desired is not None:
        expect(desired == expect_desired, f"desired_count {desired}, expected {expect_desired}")
    if desired:
        command = (c.get("healthCheck") or {}).get("command") or []
        expect(
            len(command) >= 2 and command[0] in ("CMD", "CMD-SHELL"),
            "desired_count 1 needs a container health check (worker_health_check)",
        )
    facts["service"] = {"desired_count": desired, "subnets": net.get("subnets"), "security_groups": net.get("security_groups")}

    # 6. Alarms and metric filter.
    running = after.get("aws_cloudwatch_metric_alarm.worker_running_tasks", {})
    expect(running.get("threshold") == desired, "running-task alarm threshold differs from desired_count")
    expect(running.get("statistic") == "SampleCount" and running.get("namespace") == "AWS/ECS", "running-task alarm is not SampleCount of AWS/ECS")
    expect(running.get("treat_missing_data") == ("breaching" if desired else "notBreaching"), "running-task alarm missing-data handling is wrong")
    flt = after.get("aws_cloudwatch_log_metric_filter.worker_errors", {})
    expect(flt.get("pattern") == ERROR_PATTERN and flt.get("log_group_name") == "/sb12/worker", "error metric filter pattern or log group is wrong")

    summary = {
        "mode": args.mode,
        "terraform_version": plan.get("terraform_version"),
        "variables": {k: v.get("value") for k, v in plan.get("variables", {}).items() if k.startswith("worker_") or k == "restore_host_enabled"},
        "worker_actions": {a: actions.get(a) for a in sorted(WORKER_ADDRESSES)},
        "other_actions": sorted({"+".join(v) for a, v in actions.items() if a not in WORKER_ADDRESSES}),
        "output_actions": {k: v.get("actions") for k, v in sorted(plan.get("output_changes", {}).items())},
        "drift": drift_summary,
        "base_gate_exit": base.returncode,
        "base_gate_stdout": base.stdout.strip().splitlines(),
        "facts": facts,
        "problems": problems,
        "verdict": "PASS" if not problems else "FAIL",
    }
    if args.summary_out:
        with open(args.summary_out, "w") as handle:
            json.dump(summary, handle, indent=2, sort_keys=True)
    print(json.dumps({k: summary[k] for k in ("mode", "worker_actions", "other_actions", "drift", "verdict")}, sort_keys=True))
    for problem in problems:
        print(f"PROBLEM: {problem}", file=sys.stderr)
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
