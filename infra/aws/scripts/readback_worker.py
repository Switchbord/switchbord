#!/usr/bin/env python3
"""Read back the sb12-worker ECS service (BORD-1108 A3) with the AWS CLI and check it against the spec.

Read-only. Secrets are checked by ARN and metadata only: this script never calls
secretsmanager:GetSecretValue and never prints a secret value.

Usage: python3 readback_worker.py OUTPUTS.json OUT.json [--expect-desired N] [--wait-seconds S]
  OUTPUTS.json = `terraform -chdir=infra/aws/foundation output -json`
Exit 1 if any check fails. The service must run the ECS controller with the ROLLING strategy,
and never more than one live task. With --expect-desired 0 (default) no task may be live
(tasks stopped within the last hour are listed by ECS and ignored once STOPPED). After a
start, pass --expect-desired 1 and --wait-seconds 300 to wait for the task to run (that also
requires the image, a secret version and a container health check).
"""

import argparse
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from typing import Any

ACCOUNT = "311011099108"
REGION = "eu-south-1"
ENV = dict(os.environ, AWS_PROFILE=os.environ.get("AWS_PROFILE", "switchbord-lab"), AWS_REGION=REGION, AWS_PAGER="")
MEDIA_BUCKET = f"sb12-media-{ACCOUNT}-{REGION}"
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
STORAGE_ENV_NAMES = {
    "STORAGE_DRIVER",
    "STORAGE_REGION",
    "STORAGE_BUCKET",
    "STORAGE_PRIVATE_MEDIA",
    "STORAGE_LEGACY_PUBLIC_URLS",
    "STORAGE_MEDIA_URL_TTL_SECONDS",
    "STORAGE_PROVIDER_URL_TTL_SECONDS",
}
ERROR_PATTERN = '"level\\":\\"error"'

checks: list[dict] = []
facts: dict[str, Any] = {}


def aws(*args) -> Any:
    proc = subprocess.run(["aws", *args, "--output", "json"], env=ENV, capture_output=True, text=True)
    if proc.returncode:
        return {"__error__": proc.stderr.strip()[-400:]}
    return json.loads(proc.stdout) if proc.stdout.strip() else {}


def check(check_id, ok, expected=None, actual=None, severity="fail"):
    checks.append({"id": check_id, "ok": bool(ok), "severity": severity, "expected": expected, "actual": actual})


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("outputs_json")
    parser.add_argument("out_json")
    parser.add_argument("--expect-desired", type=int, choices=(0, 1), default=0)
    parser.add_argument("--wait-seconds", type=int, default=0, help="poll up to N s for runningCount == desired and a COMPLETED rollout")
    args = parser.parse_args()
    outputs = {k: v["value"] for k, v in json.load(open(args.outputs_json)).items()}
    ws = outputs["worker_service"]
    secret_arn = outputs["worker_env_secret_arn"]
    cluster = ws["cluster"]

    identity = aws("sts", "get-caller-identity")
    check("account", identity.get("Account") == ACCOUNT, ACCOUNT, identity.get("Account"))

    # --- Task definition.
    td = aws("ecs", "describe-task-definition", "--task-definition", ws["task_definition_arn"], "--include", "TAGS")
    tags = {t["key"]: t["value"] for t in td.get("tags", [])}
    td = td.get("taskDefinition", {})
    containers = td.get("containerDefinitions", [])
    c = containers[0] if len(containers) == 1 else {}
    env = {e["name"]: e["value"] for e in c.get("environment", [])}
    secrets = {s["name"]: s["valueFrom"] for s in c.get("secrets", [])}
    log = c.get("logConfiguration", {})
    facts["task_definition"] = {
        "arn": td.get("taskDefinitionArn"), "status": td.get("status"), "revision": td.get("revision"),
        "requiresCompatibilities": td.get("requiresCompatibilities"), "networkMode": td.get("networkMode"),
        "cpu": td.get("cpu"), "memory": td.get("memory"), "runtimePlatform": td.get("runtimePlatform"),
        "executionRoleArn": td.get("executionRoleArn"), "taskRoleArn": td.get("taskRoleArn"),
        "volumes": td.get("volumes"), "tags": tags,
        "container": {
            "name": c.get("name"), "image": c.get("image"), "essential": c.get("essential"),
            "readonlyRootFilesystem": c.get("readonlyRootFilesystem"), "stopTimeout": c.get("stopTimeout"),
            "portMappings": c.get("portMappings"), "mountPoints": c.get("mountPoints"),
            "linuxParameters": c.get("linuxParameters"), "healthCheck": c.get("healthCheck"),
            "logConfiguration": log,
            "environment": env,  # non-secret by construction (checked below)
            "secrets_by_arn": secrets,  # valueFrom references only
        },
    }
    check("td.status", td.get("status") == "ACTIVE", "ACTIVE", td.get("status"))
    check("td.family_revision", td.get("family") == "sb12-worker" and td.get("revision") == ws["task_definition_revision"], f"sb12-worker:{ws['task_definition_revision']}", f"{td.get('family')}:{td.get('revision')}")
    check("td.fargate_awsvpc", td.get("requiresCompatibilities") == ["FARGATE"] and td.get("networkMode") == "awsvpc", "FARGATE/awsvpc", [td.get("requiresCompatibilities"), td.get("networkMode")])
    check("td.size", (td.get("cpu"), td.get("memory")) == ("512", "1024"), "512/1024", f"{td.get('cpu')}/{td.get('memory')}")
    check("td.x86_64", td.get("runtimePlatform") == {"cpuArchitecture": "X86_64", "operatingSystemFamily": "LINUX"}, "X86_64/LINUX", td.get("runtimePlatform"))
    check("td.exec_role", td.get("executionRoleArn") == outputs["worker_exec_role_arn"], outputs["worker_exec_role_arn"], td.get("executionRoleArn"))
    check("td.task_role", td.get("taskRoleArn") == outputs["worker_task_role_arn"], outputs["worker_task_role_arn"], td.get("taskRoleArn"))
    check("td.single_container", len(containers) == 1 and c.get("name") == "worker" and c.get("essential") is True, "one essential 'worker'", [x.get("name") for x in containers])
    check("td.image", c.get("image") == ws["image"], ws["image"], c.get("image"))
    check("td.stop_timeout", c.get("stopTimeout") == 120, 120, c.get("stopTimeout"))
    check("td.no_ports", not c.get("portMappings"), [], c.get("portMappings"))
    check("td.logs", log.get("logDriver") == "awslogs" and log.get("options", {}).get("awslogs-group") == outputs["worker_log_group"]["name"] and log.get("options", {}).get("awslogs-region") == REGION, "awslogs /sb12/worker eu-south-1", log)
    check("td.readonly_root_explicit", isinstance(c.get("readonlyRootFilesystem"), bool), "bool", c.get("readonlyRootFilesystem"))
    check("td.secret_names", sorted(secrets) == sorted(ws["secret_keys"]), sorted(ws["secret_keys"]), sorted(secrets))
    check("td.secrets_by_arn", all(v == f"{secret_arn}:{k}::" for k, v in secrets.items()) and bool(secrets), f"{secret_arn}:<KEY>::", secrets)
    check("td.env_secret_overlap", not set(env) & set(secrets), [], sorted(set(env) & set(secrets)))
    check("td.env_names_not_secret", not [n for n in env if SECRET_NAME_RE.search(n)], [], [n for n in env if SECRET_NAME_RE.search(n)])
    check("td.env_values_not_secret", not [n for n, v in env.items() if SECRET_VALUE_RE.match(v)], [], [n for n, v in env.items() if SECRET_VALUE_RE.match(v)])
    check("td.env_required", all(env.get(k) == v for k, v in REQUIRED_ENV.items()), REQUIRED_ENV, {k: env.get(k) for k in REQUIRED_ENV})
    check("td.env_private_media_explicit", env.get("STORAGE_PRIVATE_MEDIA") in ("true", "false"), "'true' or 'false', same as app/api", env.get("STORAGE_PRIVATE_MEDIA"))
    outside = sorted(n for n in env if n.startswith("STORAGE_") and n not in STORAGE_ENV_NAMES)
    check("td.env_storage_contract", not outside, f"STORAGE_* only from {sorted(STORAGE_ENV_NAMES)}", outside)

    # --- Media bucket access through the task role (aws_s3 uses the default credential chain).
    # Read-only: bucket metadata plus IAM policy simulation; no object is read or written.
    media = outputs["media_bucket"]["name"]
    s3meta = lambda *a: aws("s3api", *a, "--bucket", media, "--expected-bucket-owner", ACCOUNT)  # noqa: E731
    sse_rules = s3meta("get-bucket-encryption").get("ServerSideEncryptionConfiguration", {}).get("Rules", [])
    sse = [r.get("ApplyServerSideEncryptionByDefault", {}) for r in sse_rules]
    pab = s3meta("get-public-access-block").get("PublicAccessBlockConfiguration", {})
    public = s3meta("get-bucket-policy-status").get("PolicyStatus", {}).get("IsPublic")

    def simulate(actions, resources):
        # The organisation SCP denies requests outside eu-south-1, so the simulation needs the
        # region context a real call from the task would carry; without it every action is an
        # explicit deny from Organizations.
        result = aws("iam", "simulate-principal-policy", "--policy-source-arn", outputs["worker_task_role_arn"],
                     "--action-names", *actions, "--resource-arns", *resources,
                     "--context-entries", f"ContextKeyName=aws:RequestedRegion,ContextKeyValues={REGION},ContextKeyType=string")
        return {f"{r.get('EvalActionName')} {r.get('EvalResourceName')}": r.get("EvalDecision") for r in result.get("EvaluationResults", [])}

    object_arn = f"arn:aws:s3:::{media}/message-media/readback-probe"
    granted = simulate(["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], [object_arn])
    granted.update(simulate(["s3:ListBucket"], [f"arn:aws:s3:::{media}"]))
    denied = simulate(["s3:GetObject", "s3:PutObject"], [f"arn:aws:s3:::sb12-backups-{ACCOUNT}-{REGION}/supabase/readback-probe"])
    kms_keys = sorted({x.get("KMSMasterKeyID") for x in sse if x.get("SSEAlgorithm") in ("aws:kms", "aws:kms:dsse") and x.get("KMSMasterKeyID")})
    kms = simulate(["kms:Decrypt", "kms:GenerateDataKey"], kms_keys) if kms_keys else {}
    facts["media_bucket"] = {"name": media, "sse": sse, "public_access_block": pab, "is_public": public,
                             "task_role_granted": granted, "task_role_denied_elsewhere": denied, "kms": kms}
    check("media.task_role_object_rw", len(granted) == 4 and all(v == "allowed" for v in granted.values()), "allowed", granted)
    check("media.task_role_no_other_bucket", bool(denied) and all(v != "allowed" for v in denied.values()), "denied", denied)
    check("media.sse_s3_or_kms_granted", bool(sse) and all(x.get("SSEAlgorithm") == "AES256" for x in sse) or (bool(kms) and all(v == "allowed" for v in kms.values())), "AES256, or KMS with kms:Decrypt/GenerateDataKey", sse)
    check("media.private", len(pab) == 4 and all(pab.values()) and public is False, "4x public access block, not public", [pab, public])

    # --- Secret wiring, by ARN and metadata only (no GetSecretValue).
    meta = aws("secretsmanager", "describe-secret", "--secret-id", secret_arn)
    versions = meta.get("VersionIdsToStages") or {}
    facts["secret"] = {"arn": meta.get("ARN"), "name": meta.get("Name"), "version_count": len(versions), "has_awscurrent": any("AWSCURRENT" in s for s in versions.values())}
    check("secret.arn", meta.get("ARN") == secret_arn and meta.get("Name") == "sb12/worker/env", secret_arn, meta.get("ARN"))
    policy = aws("iam", "get-role-policy", "--role-name", "sb12-worker-exec", "--policy-name", "sb12-worker-exec").get("PolicyDocument", {})
    statement = next((s for s in policy.get("Statement", []) if s.get("Sid") == "ReadWorkerEnvSecret"), {})
    resources = statement.get("Resource")
    resources = resources if isinstance(resources, list) else [resources]
    check("secret.exec_role_reads_only_it", statement.get("Action") in ("secretsmanager:GetSecretValue", ["secretsmanager:GetSecretValue"]) and resources == [secret_arn], [secret_arn], resources)
    if args.expect_desired:
        check("secret.filled_before_start", facts["secret"]["has_awscurrent"], True, facts["secret"]["has_awscurrent"])

    # --- Image in ECR (required before a task can start).
    tag = ws["image"].rsplit(":", 1)[1]
    image = aws("ecr", "describe-images", "--repository-name", "sb12-worker", "--image-ids", f"imageTag={tag}")
    detail = (image.get("imageDetails") or [{}])[0]
    facts["image"] = {"tag": tag, "present": bool(detail), "digest": detail.get("imageDigest"), "pushedAt": detail.get("imagePushedAt"), "sizeBytes": detail.get("imageSizeInBytes"), "scan": detail.get("imageScanFindingsSummary", {}).get("findingSeverityCounts")}
    check("image.present_in_ecr", bool(detail), True, bool(detail), severity="fail" if args.expect_desired else "warn")
    pushed = aws("ecr", "describe-images", "--repository-name", "sb12-worker", "--query", "imageDetails[].{tag:imageTags[0],digest:imageDigest,size:imageSizeInBytes,pushedAt:imagePushedAt}")
    facts["ecr_images"] = pushed if isinstance(pushed, list) else pushed

    # --- Service.
    def describe_service():
        found = aws("ecs", "describe-services", "--cluster", cluster, "--services", ws["service_name"], "--include", "TAGS").get("services", [])
        return found[0] if found else {}

    s = describe_service()
    deadline = time.monotonic() + args.wait_seconds
    while time.monotonic() < deadline and not (
        s.get("runningCount") == args.expect_desired and s.get("pendingCount") == 0
        and all(d.get("rolloutState") == "COMPLETED" for d in s.get("deployments", []))
    ):
        time.sleep(10)
        s = describe_service()
    dc = s.get("deploymentConfiguration", {})
    breaker = dc.get("deploymentCircuitBreaker", {})
    vpc = s.get("networkConfiguration", {}).get("awsvpcConfiguration", {})
    public_subnets = sorted(outputs["public_subnet_ids"].values())
    deployments = [{k: d.get(k) for k in ("status", "taskDefinition", "desiredCount", "runningCount", "pendingCount", "failedTasks", "rolloutState")} for d in s.get("deployments", [])]
    facts["service"] = {
        "arn": s.get("serviceArn"), "status": s.get("status"), "desiredCount": s.get("desiredCount"),
        "runningCount": s.get("runningCount"), "pendingCount": s.get("pendingCount"), "launchType": s.get("launchType"),
        "platformVersion": s.get("platformVersion"), "taskDefinition": s.get("taskDefinition"),
        "deploymentConfiguration": dc, "networkConfiguration": vpc, "enableExecuteCommand": s.get("enableExecuteCommand"),
        "propagateTags": s.get("propagateTags"), "enableECSManagedTags": s.get("enableECSManagedTags"),
        "deploymentController": s.get("deploymentController"), "schedulingStrategy": s.get("schedulingStrategy"),
        "availabilityZoneRebalancing": s.get("availabilityZoneRebalancing"), "loadBalancers": s.get("loadBalancers"),
        "deployments": deployments, "tags": {t["key"]: t["value"] for t in s.get("tags", [])},
        "recent_events": [e.get("message") for e in s.get("events", [])[:5]],
    }
    check("svc.active", s.get("status") == "ACTIVE", "ACTIVE", s.get("status"))
    check("svc.desired", s.get("desiredCount") == args.expect_desired, args.expect_desired, s.get("desiredCount"))
    check("svc.running_matches_desired", s.get("runningCount") == args.expect_desired and s.get("pendingCount") == 0, f"running {args.expect_desired}, pending 0", [s.get("runningCount"), s.get("pendingCount")], severity="fail" if args.expect_desired == 0 or args.wait_seconds else "warn")
    check("svc.task_definition", s.get("taskDefinition") == ws["task_definition_arn"], ws["task_definition_arn"], s.get("taskDefinition"))
    check("svc.fargate", s.get("launchType") == "FARGATE", "FARGATE", s.get("launchType"))
    check("svc.no_overlap", dc.get("minimumHealthyPercent") == 0 and dc.get("maximumPercent") == 100, "0/100", [dc.get("minimumHealthyPercent"), dc.get("maximumPercent")])
    check("svc.circuit_breaker", breaker.get("enable") is True and breaker.get("rollback") is True, {"enable": True, "rollback": True}, breaker)
    check("svc.no_exec", s.get("enableExecuteCommand") is False, False, s.get("enableExecuteCommand"))
    check("svc.propagate_tags", s.get("propagateTags") == "SERVICE", "SERVICE", s.get("propagateTags"))
    check("svc.public_subnets", sorted(vpc.get("subnets", [])) == public_subnets, public_subnets, vpc.get("subnets"))
    check("svc.worker_sg_only", vpc.get("securityGroups") == [outputs["security_group_ids"]["sb12-worker"]], [outputs["security_group_ids"]["sb12-worker"]], vpc.get("securityGroups"))
    check("svc.public_ip", vpc.get("assignPublicIp") == "ENABLED", "ENABLED", vpc.get("assignPublicIp"))
    check("svc.az_rebalancing_off", s.get("availabilityZoneRebalancing") == "DISABLED", "DISABLED", s.get("availabilityZoneRebalancing"))
    check("svc.no_load_balancer", not s.get("loadBalancers"), [], s.get("loadBalancers"))
    # min 0 % / max 100 % prevents overlap only with the ECS controller and ROLLING deploys.
    strategy = {k: dc.get(k) for k in ("strategy", "lifecycleHooks", "linearConfiguration", "canaryConfiguration")}
    check("svc.rolling_strategy", strategy["strategy"] == "ROLLING" and not any(strategy[k] for k in ("lifecycleHooks", "linearConfiguration", "canaryConfiguration")), "ROLLING, no hooks/linear/canary", strategy)
    check("svc.ecs_controller", (s.get("deploymentController") or {}).get("type") == "ECS", "ECS", s.get("deploymentController"))
    check("svc.replica", s.get("schedulingStrategy") == "REPLICA", "REPLICA", s.get("schedulingStrategy"))
    health = (c.get("healthCheck") or {}).get("command") or []
    check("td.health_check_when_running", args.expect_desired == 0 or (len(health) >= 2 and health[0] in ("CMD", "CMD-SHELL")), "a container health check at desired 1", c.get("healthCheck"))

    # --- Tasks. ECS keeps listing stopped tasks for about an hour; those are history. A task
    # counts as live until its lastStatus reaches DEPROVISIONING, STOPPED or DELETED.
    arns = sorted({
        arn
        for status in ("RUNNING", "STOPPED")
        for arn in aws("ecs", "list-tasks", "--cluster", cluster, "--service-name", ws["service_name"], "--desired-status", status).get("taskArns", [])
    })
    described = aws("ecs", "describe-tasks", "--cluster", cluster, "--tasks", *arns).get("tasks", []) if arns else []
    live = sorted(t["taskArn"] for t in described if t.get("lastStatus") not in ("DEPROVISIONING", "STOPPED", "DELETED"))
    facts["tasks"] = [
        {k: t.get(k) for k in ("taskArn", "lastStatus", "desiredStatus", "taskDefinitionArn", "startedAt", "stoppedAt", "stoppedReason")}
        for t in described
    ]
    check("tasks.described_all", len(described) == len(arns), len(arns), len(described))
    check("tasks.never_two", len(live) <= 1, "at most 1 live task", live)
    check("tasks.live_matches_desired", len(live) == args.expect_desired, args.expect_desired, live, severity="fail" if args.expect_desired == 0 or args.wait_seconds else "warn")

    # --- Alarms and metric filter.
    alarms = {a["AlarmName"]: a for a in aws("cloudwatch", "describe-alarms", "--alarm-names", *ws["alarms"]).get("MetricAlarms", [])}
    running = alarms.get("sb12-worker-running-tasks", {})
    errors = alarms.get("sb12-worker-error-logs", {})
    facts["alarms"] = {n: {k: a.get(k) for k in ("Namespace", "MetricName", "Statistic", "Dimensions", "Period", "EvaluationPeriods", "Threshold", "ComparisonOperator", "TreatMissingData", "StateValue", "AlarmActions")} for n, a in alarms.items()}
    check("alarm.running_tasks", running.get("Namespace") == "AWS/ECS" and running.get("Statistic") == "SampleCount" and running.get("Threshold") == float(args.expect_desired) and running.get("ComparisonOperator") == "LessThanThreshold", f"AWS/ECS SampleCount < {args.expect_desired}", facts["alarms"].get("sb12-worker-running-tasks"))
    check("alarm.running_tasks_dimensions", sorted((d["Name"], d["Value"]) for d in running.get("Dimensions", [])) == [("ClusterName", cluster), ("ServiceName", ws["service_name"])], "ClusterName/ServiceName", running.get("Dimensions"))
    check("alarm.error_logs", errors.get("Namespace") == "sb12/worker" and errors.get("MetricName") == "ErrorLogLines", "sb12/worker ErrorLogLines", facts["alarms"].get("sb12-worker-error-logs"))
    filters = aws("logs", "describe-metric-filters", "--log-group-name", outputs["worker_log_group"]["name"], "--filter-name-prefix", "sb12-worker-error-lines").get("metricFilters", [])
    facts["metric_filters"] = filters
    check("metric_filter.pattern", len(filters) == 1 and filters[0].get("filterPattern") == ERROR_PATTERN, ERROR_PATTERN, [f.get("filterPattern") for f in filters])

    failed = [x["id"] for x in checks if not x["ok"] and x["severity"] == "fail"]
    warnings = [x["id"] for x in checks if not x["ok"] and x["severity"] == "warn"]
    result = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "account": identity.get("Account"),
        "region": REGION,
        "expect_desired": args.expect_desired,
        "verdict": "PASS" if not failed else "FAIL",
        "failed": failed,
        "warnings": warnings,
        "checks": checks,
        "facts": facts,
    }
    with open(args.out_json, "w") as handle:
        json.dump(result, handle, indent=2, sort_keys=True, default=str)
    print(json.dumps({"verdict": result["verdict"], "checks": len(checks), "failed": failed, "warnings": warnings}))
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
