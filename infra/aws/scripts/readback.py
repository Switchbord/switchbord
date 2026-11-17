#!/usr/bin/env python3
"""Read back every sb12 foundation resource with the AWS CLI and check it against the spec.

Read-only except one SSM RunShellScript on the sb12-restore host (psql/zstd version check).
Never calls secretsmanager:GetSecretValue; secrets are checked through metadata only.

Usage: python3 readback.py OUTPUTS.json OUT.json   (OUTPUTS.json = `terraform output -json`)
Exit 1 if any check fails.
"""

import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone
from typing import Any

ACCOUNT = "311011099108"
REGION = "eu-south-1"
ENV = dict(os.environ, AWS_PROFILE=os.environ.get("AWS_PROFILE", "switchbord-lab"), AWS_REGION=REGION, AWS_PAGER="")
STATE_BUCKET = f"sb12-tfstate-{ACCOUNT}-{REGION}"
ADMIN_ROLE = f"arn:aws:iam::{ACCOUNT}:role/SwitchbordLabBootstrap"

checks = []
facts = {}


def simulate(policy_doc, action, resource, principal_arn, principal_account, secure=True, caller_account=ACCOUNT):
    """IAM policy simulation of the bucket policy for a caller whose identity policy allows s3:*.

    Context keys are passed explicitly so the bucket policy's conditions are evaluated
    deterministically. Returns the EvalDecision (allowed / explicitDeny / implicitDeny).
    """
    request = {
        "PolicyInputList": [json.dumps({"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Action": "s3:*", "Resource": "*"}]})],
        "ResourcePolicy": json.dumps(policy_doc),
        "ResourceOwner": f"arn:aws:iam::{ACCOUNT}:root",
        "CallerArn": f"arn:aws:iam::{caller_account}:user/sb12-simulated-caller",
        "ActionNames": [action],
        "ResourceArns": [resource],
        "ContextEntries": [
            {"ContextKeyName": "aws:PrincipalArn", "ContextKeyValues": [principal_arn], "ContextKeyType": "string"},
            {"ContextKeyName": "aws:PrincipalAccount", "ContextKeyValues": [principal_account], "ContextKeyType": "string"},
            {"ContextKeyName": "aws:SecureTransport", "ContextKeyValues": ["true" if secure else "false"], "ContextKeyType": "boolean"},
            {"ContextKeyName": "aws:PrincipalIsAWSService", "ContextKeyValues": ["false"], "ContextKeyType": "boolean"},
        ],
    }
    result = aws("iam", "simulate-custom-policy", "--cli-input-json", json.dumps(request))
    evaluations = result.get("EvaluationResults", [])
    return evaluations[0].get("EvalDecision") if evaluations else result.get("__error__", "no result")


def aws(*args, ok_codes=(0,)) -> Any:
    proc = subprocess.run(["aws", *args, "--output", "json"], env=ENV, capture_output=True, text=True)
    if proc.returncode not in ok_codes:
        return {"__error__": proc.stderr.strip()[-400:]}
    return json.loads(proc.stdout) if proc.stdout.strip() else {}


def check(check_id, ok, expected=None, actual=None):
    checks.append({"id": check_id, "ok": bool(ok), "expected": expected, "actual": actual})


def tls_only(policy_doc, bucket):
    statements = policy_doc.get("Statement", [])
    arns = {f"arn:aws:s3:::{bucket}", f"arn:aws:s3:::{bucket}/*"}
    deny = any(
        s.get("Effect") == "Deny"
        and s.get("Principal") == "*"
        and s.get("Action") in ("s3:*", ["s3:*"])
        and set(s.get("Resource", [])) == arns
        and s.get("Condition", {}).get("Bool", {}).get("aws:SecureTransport") == "false"
        for s in statements
    )
    public_allow = any(s.get("Effect") == "Allow" and s.get("Principal") in ("*", {"AWS": "*"}) for s in statements)
    return deny and not public_allow


def bucket_baseline(key, bucket):
    s3 = lambda *a: aws("s3api", *a, "--bucket", bucket, "--expected-bucket-owner", ACCOUNT)  # noqa: E731
    location = s3("get-bucket-location").get("LocationConstraint")
    bpa = s3("get-public-access-block").get("PublicAccessBlockConfiguration", {})
    ownership = s3("get-bucket-ownership-controls").get("OwnershipControls", {}).get("Rules", [])
    sse = s3("get-bucket-encryption").get("ServerSideEncryptionConfiguration", {}).get("Rules", [])
    versioning = s3("get-bucket-versioning").get("Status")
    policy = json.loads(s3("get-bucket-policy").get("Policy", "{}"))
    status = s3("get-bucket-policy-status").get("PolicyStatus", {})
    algorithms = [r.get("ApplyServerSideEncryptionByDefault", {}).get("SSEAlgorithm") for r in sse]
    facts[f"bucket.{key}"] = {
        "name": bucket, "location": location, "public_access_block": bpa, "ownership": ownership,
        "sse": sse, "versioning": versioning, "policy": policy, "policy_status": status,
    }
    check(f"{key}.region", location == REGION, REGION, location)
    check(f"{key}.public_access_block_all", len(bpa) == 4 and all(bpa.values()), "4x true", bpa)
    check(f"{key}.bucket_owner_enforced", [r.get("ObjectOwnership") for r in ownership] == ["BucketOwnerEnforced"], "BucketOwnerEnforced", ownership)
    check(f"{key}.sse_s3", algorithms == ["AES256"], "AES256", algorithms)
    check(f"{key}.versioning", versioning == "Enabled", "Enabled", versioning)
    check(f"{key}.tls_only_policy", tls_only(policy, bucket), "Deny aws:SecureTransport=false on bucket and objects", policy)
    check(f"{key}.not_public", status.get("IsPublic") is False, False, status.get("IsPublic"))
    return s3


def main():
    outputs = {k: v["value"] for k, v in json.load(open(sys.argv[1])).items()}
    out_path = sys.argv[2]

    identity = aws("sts", "get-caller-identity")
    check("identity.account", identity.get("Account") == ACCOUNT, ACCOUNT, identity.get("Account"))

    # --- S3
    bucket_baseline("state_bucket", STATE_BUCKET)
    media = outputs["media_bucket"]["name"]
    backups = outputs["backups_bucket"]["name"]
    s3_media = bucket_baseline("media_bucket", media)
    s3_backups = bucket_baseline("backups_bucket", backups)
    cors = s3_media("get-bucket-cors").get("CORSRules", [])
    facts["bucket.media_bucket"]["cors"] = cors
    check("media_bucket.cors", len(cors) == 1
          and sorted(cors[0].get("AllowedMethods", [])) == ["GET", "HEAD", "PUT"]
          and sorted(cors[0].get("AllowedOrigins", [])) == ["http://localhost:3000", "https://app.switchbord.ai"],
          "GET/PUT/HEAD from app.switchbord.ai + localhost:3000", cors)
    media_lc = s3_media("get-bucket-lifecycle-configuration").get("Rules", [])
    facts["bucket.media_bucket"]["lifecycle"] = media_lc
    check("media_bucket.noncurrent_expiry_30d", any(
        r.get("Status") == "Enabled" and r.get("NoncurrentVersionExpiration", {}).get("NoncurrentDays") == 30 for r in media_lc
    ), 30, media_lc)
    backups_lc = s3_backups("get-bucket-lifecycle-configuration").get("Rules", [])
    facts["bucket.backups_bucket"]["lifecycle"] = backups_lc
    check("backups_bucket.supabase_glacier_ir_30d", any(
        r.get("Status") == "Enabled"
        and r.get("Filter", {}).get("Prefix") == "supabase/"
        and {"Days": 30, "StorageClass": "GLACIER_IR"} in r.get("Transitions", [])
        for r in backups_lc
    ), "supabase/ -> GLACIER_IR after 30d", backups_lc)
    check("backups_bucket.noncurrent_expiry_30d", any(
        r.get("Status") == "Enabled" and r.get("NoncurrentVersionExpiration", {}).get("NoncurrentDays") == 30 for r in backups_lc
    ), 30, backups_lc)
    backups_policy = facts["bucket.backups_bucket"]["policy"]
    by_sid = {s.get("Sid"): s for s in backups_policy.get("Statement", [])}
    outside = by_sid.get("DenyOutsideAccount", {})
    check("backups_bucket.deny_outside_account", outside.get("Effect") == "Deny" and outside.get("Principal") == "*"
          and outside.get("Action") == "s3:*"
          and outside.get("Condition") == {"StringNotEquals": {"aws:PrincipalAccount": ACCOUNT}, "BoolIfExists": {"aws:PrincipalIsAWSService": "false"}},
          "Deny s3:* unless aws:PrincipalAccount is this account (AWS services exempt)", outside)
    deletion = by_sid.get("DenyObjectDeletionExceptAdmin", {})
    exempt = deletion.get("Condition", {}).get("ArnNotEquals", {}).get("aws:PrincipalArn")
    check("backups_bucket.deny_delete_except_admin", deletion.get("Effect") == "Deny" and deletion.get("Action") == "s3:DeleteObject*"
          and deletion.get("Resource") == f"arn:aws:s3:::{backups}/*" and exempt in (ADMIN_ROLE, [ADMIN_ROLE]),
          f"Deny s3:DeleteObject* unless aws:PrincipalArn = {ADMIN_ROLE}", deletion)
    probe = f"arn:aws:s3:::{backups}/supabase/readback-probe"
    other_role = f"arn:aws:iam::{ACCOUNT}:role/sb12-worker-task"
    simulations = {
        "admin_delete_allowed": (simulate(backups_policy, "s3:DeleteObject", probe, ADMIN_ROLE, ACCOUNT), "allowed"),
        "admin_delete_version_allowed": (simulate(backups_policy, "s3:DeleteObjectVersion", probe, ADMIN_ROLE, ACCOUNT), "allowed"),
        "other_role_delete_denied": (simulate(backups_policy, "s3:DeleteObject", probe, other_role, ACCOUNT), "explicitDeny"),
        "other_role_delete_version_denied": (simulate(backups_policy, "s3:DeleteObjectVersion", probe, other_role, ACCOUNT), "explicitDeny"),
        "other_role_get_allowed": (simulate(backups_policy, "s3:GetObject", probe, other_role, ACCOUNT), "allowed"),
        "outside_account_get_denied": (simulate(backups_policy, "s3:GetObject", probe, "arn:aws:iam::123456789012:role/outsider", "123456789012", caller_account="123456789012"), "explicitDeny"),
        "insecure_transport_denied": (simulate(backups_policy, "s3:GetObject", probe, ADMIN_ROLE, ACCOUNT, secure=False), "explicitDeny"),
    }
    facts["bucket.backups_bucket"]["policy_simulation"] = {name: {"decision": got, "expected": want} for name, (got, want) in simulations.items()}
    check("backups_bucket.policy_simulation", all(got == want for got, want in simulations.values()),
          {name: want for name, (_, want) in simulations.items()}, {name: got for name, (got, _) in simulations.items()})

    # --- Network
    vpc_id = outputs["vpc_id"]
    vpc = aws("ec2", "describe-vpcs", "--vpc-ids", vpc_id).get("Vpcs", [{}])[0]
    dns_support = aws("ec2", "describe-vpc-attribute", "--vpc-id", vpc_id, "--attribute", "enableDnsSupport").get("EnableDnsSupport", {}).get("Value")
    dns_hostnames = aws("ec2", "describe-vpc-attribute", "--vpc-id", vpc_id, "--attribute", "enableDnsHostnames").get("EnableDnsHostnames", {}).get("Value")
    facts["vpc"] = {"id": vpc_id, "cidr": vpc.get("CidrBlock"), "dns_support": dns_support, "dns_hostnames": dns_hostnames}
    check("vpc.cidr", vpc.get("CidrBlock") == "10.42.0.0/16", "10.42.0.0/16", vpc.get("CidrBlock"))
    check("vpc.dns", dns_support is True and dns_hostnames is True, True, [dns_support, dns_hostnames])
    subnets = aws("ec2", "describe-subnets", "--filters", f"Name=vpc-id,Values={vpc_id}").get("Subnets", [])
    subnet_view = sorted(
        ({"id": s["SubnetId"], "az": s["AvailabilityZone"], "cidr": s["CidrBlock"], "map_public_ip": s["MapPublicIpOnLaunch"],
          "name": next((t["Value"] for t in s.get("Tags", []) if t["Key"] == "Name"), None)} for s in subnets),
        key=lambda s: s["cidr"],
    )
    facts["subnets"] = subnet_view
    expected_subnets = [("10.42.0.0/20", "eu-south-1a"), ("10.42.128.0/20", "eu-south-1a"), ("10.42.144.0/20", "eu-south-1b"), ("10.42.16.0/20", "eu-south-1b")]
    check("vpc.subnets", sorted((s["cidr"], s["az"]) for s in subnet_view) == sorted(expected_subnets) and not any(s["map_public_ip"] for s in subnet_view),
          expected_subnets, [(s["cidr"], s["az"], s["name"]) for s in subnet_view])
    igws = aws("ec2", "describe-internet-gateways", "--filters", f"Name=attachment.vpc-id,Values={vpc_id}").get("InternetGateways", [])
    igw_ids = [g["InternetGatewayId"] for g in igws]
    check("vpc.internet_gateway", igw_ids == [outputs["internet_gateway_id"]], outputs["internet_gateway_id"], igw_ids)
    nats = [n for n in aws("ec2", "describe-nat-gateways", "--filter", f"Name=vpc-id,Values={vpc_id}").get("NatGateways", []) if n.get("State") != "deleted"]
    check("vpc.no_nat_gateway", nats == [], [], [n.get("NatGatewayId") for n in nats])
    route_tables = aws("ec2", "describe-route-tables", "--filters", f"Name=vpc-id,Values={vpc_id}").get("RouteTables", [])
    public_ids = set(outputs["public_subnet_ids"].values())
    private_ids = set(outputs["private_subnet_ids"].values())
    rt_view = []
    for rt in route_tables:
        assoc = {a.get("SubnetId") for a in rt.get("Associations", []) if a.get("SubnetId")}
        routes = [(r.get("DestinationCidrBlock"), r.get("GatewayId") or r.get("NatGatewayId") or r.get("TransitGatewayId") or r.get("VpcPeeringConnectionId")) for r in rt.get("Routes", [])]
        rt_view.append({"id": rt["RouteTableId"], "subnets": sorted(assoc), "routes": routes})
    facts["route_tables"] = rt_view
    public_rt = [r for r in rt_view if set(r["subnets"]) == public_ids]
    private_rt = [r for r in rt_view if set(r["subnets"]) == private_ids]
    check("vpc.public_routes", len(public_rt) == 1 and sorted(public_rt[0]["routes"]) == sorted([("10.42.0.0/16", "local"), ("0.0.0.0/0", outputs["internet_gateway_id"])]),
          "local + 0.0.0.0/0 -> igw", public_rt)
    check("vpc.private_routes_local_only", len(private_rt) == 1 and private_rt[0]["routes"] == [("10.42.0.0/16", "local")], "local only", private_rt)

    # --- Security groups
    sg_ids = outputs["security_group_ids"]
    groups = {g["GroupName"]: g for g in aws("ec2", "describe-security-groups", "--filters", f"Name=vpc-id,Values={vpc_id}").get("SecurityGroups", [])}
    def perms(group, key):
        return [{"proto": p.get("IpProtocol"), "from": p.get("FromPort"), "to": p.get("ToPort"),
                 "cidrs": sorted(r["CidrIp"] for r in p.get("IpRanges", [])),
                 "sgs": sorted(u["GroupId"] for u in p.get("UserIdGroupPairs", []))} for p in group.get(key, [])]
    sg_view = {name: {"id": g["GroupId"], "ingress": perms(g, "IpPermissions"), "egress": perms(g, "IpPermissionsEgress")} for name, g in groups.items()}
    facts["security_groups"] = sg_view
    all_egress = [{"proto": "-1", "from": None, "to": None, "cidrs": ["0.0.0.0/0"], "sgs": []}]
    for name in ("sb12-worker", "sb12-restore"):
        g = sg_view.get(name, {})
        check(f"sg.{name}", g.get("id") == sg_ids[name] and g.get("ingress") == [] and g.get("egress") == all_egress, "no ingress, all egress", g)
    aurora_sg = sg_view.get("sb12-aurora", {})
    expected_ingress = [{"proto": "tcp", "from": 5432, "to": 5432, "cidrs": [], "sgs": sorted([sg_ids["sb12-worker"], sg_ids["sb12-restore"]])}]
    check("sg.sb12-aurora", aurora_sg.get("ingress") == expected_ingress and aurora_sg.get("egress") == [], "5432 from worker+restore only, no egress", aurora_sg)
    default_sg = sg_view.get("default", {})
    check("sg.default_has_no_rules", default_sg.get("ingress") == [] and default_sg.get("egress") == [], "no rules", default_sg)

    # --- ECR / ECS / logs
    repo = aws("ecr", "describe-repositories", "--repository-names", "sb12-worker").get("repositories", [{}])[0]
    lifecycle = json.loads(aws("ecr", "get-lifecycle-policy", "--repository-name", "sb12-worker").get("lifecyclePolicyText", "{}"))
    facts["ecr"] = {"repository": {k: repo.get(k) for k in ("repositoryArn", "repositoryUri", "imageTagMutability", "imageScanningConfiguration", "encryptionConfiguration")}, "lifecycle": lifecycle}
    rule = (lifecycle.get("rules") or [{}])[0].get("selection", {})
    check("ecr.immutable", repo.get("imageTagMutability") == "IMMUTABLE", "IMMUTABLE", repo.get("imageTagMutability"))
    check("ecr.scan_on_push", repo.get("imageScanningConfiguration", {}).get("scanOnPush") is True, True, repo.get("imageScanningConfiguration"))
    check("ecr.keep_last_20", rule.get("countType") == "imageCountMoreThan" and rule.get("countNumber") == 20 and rule.get("tagStatus") == "any", 20, rule)
    cluster = aws("ecs", "describe-clusters", "--clusters", "sb12", "--include", "SETTINGS").get("clusters", [{}])[0]
    facts["ecs"] = {k: cluster.get(k) for k in ("clusterArn", "clusterName", "status", "settings")}
    check("ecs.cluster_active", cluster.get("status") == "ACTIVE", "ACTIVE", cluster.get("status"))
    check("ecs.container_insights_off", {"name": "containerInsights", "value": "disabled"} in cluster.get("settings", []), "disabled", cluster.get("settings"))
    log_groups = [g for g in aws("logs", "describe-log-groups", "--log-group-name-prefix", "/sb12/worker").get("logGroups", []) if g["logGroupName"] == "/sb12/worker"]
    retention = log_groups[0].get("retentionInDays") if log_groups else None
    facts["log_group"] = {"name": "/sb12/worker", "retention_days": retention}
    check("logs.retention_30d", retention == 30, 30, retention)

    # --- Secrets (metadata only; never GetSecretValue)
    env_secret = aws("secretsmanager", "describe-secret", "--secret-id", outputs["worker_env_secret_arn"])
    versions = aws("secretsmanager", "list-secret-version-ids", "--secret-id", outputs["worker_env_secret_arn"], "--include-deprecated").get("Versions", [])
    facts["secret.worker_env"] = {"name": env_secret.get("Name"), "arn": env_secret.get("ARN"), "version_count": len(versions), "kms_key_id": env_secret.get("KmsKeyId")}
    check("secret.worker_env_exists", env_secret.get("Name") == "sb12/worker/env",
          "exists (values are set out of band; version count reported)", facts["secret.worker_env"])

    # --- Aurora
    db = aws("rds", "describe-db-clusters", "--db-cluster-identifier", "sb12-aurora").get("DBClusters", [{}])[0]
    master_secret = db.get("MasterUserSecret", {})
    facts["aurora.cluster"] = {k: db.get(k) for k in (
        "DBClusterIdentifier", "DBClusterArn", "Status", "Engine", "EngineVersion", "EngineMode", "ServerlessV2ScalingConfiguration",
        "StorageEncrypted", "KmsKeyId", "DeletionProtection", "BackupRetentionPeriod", "CopyTagsToSnapshot", "Endpoint", "ReaderEndpoint",
        "Port", "DBSubnetGroup", "VpcSecurityGroups", "HttpEndpointEnabled", "IAMDatabaseAuthenticationEnabled", "StorageType",
        "PreferredBackupWindow", "PreferredMaintenanceWindow", "DBClusterMembers")}
    facts["aurora.cluster"]["MasterUserSecret"] = {k: master_secret.get(k) for k in ("SecretArn", "SecretStatus")}
    scaling = db.get("ServerlessV2ScalingConfiguration", {})
    check("aurora.available", db.get("Status") == "available", "available", db.get("Status"))
    check("aurora.engine", db.get("Engine") == "aurora-postgresql" and db.get("EngineVersion") == "17.11", "aurora-postgresql 17.11", [db.get("Engine"), db.get("EngineVersion")])
    check("aurora.scaling", scaling.get("MinCapacity") == 0.0 and scaling.get("MaxCapacity") == 4.0 and scaling.get("SecondsUntilAutoPause") == 600, "0-4 ACU, pause 600s", scaling)
    check("aurora.encrypted", db.get("StorageEncrypted") is True, True, db.get("StorageEncrypted"))
    check("aurora.deletion_protection", db.get("DeletionProtection") is True, True, db.get("DeletionProtection"))
    check("aurora.backup_retention_7", db.get("BackupRetentionPeriod") == 7, 7, db.get("BackupRetentionPeriod"))
    check("aurora.copy_tags_to_snapshot", db.get("CopyTagsToSnapshot") is True, True, db.get("CopyTagsToSnapshot"))
    check("aurora.managed_master_secret", bool(master_secret.get("SecretArn")) and master_secret.get("SecretStatus") == "active", "RDS-managed secret active", facts["aurora.cluster"]["MasterUserSecret"])
    check("aurora.security_group", [g["VpcSecurityGroupId"] for g in db.get("VpcSecurityGroups", [])] == [sg_ids["sb12-aurora"]], sg_ids["sb12-aurora"], db.get("VpcSecurityGroups"))
    check("aurora.data_api_off", db.get("HttpEndpointEnabled") is False, False, db.get("HttpEndpointEnabled"))
    subnet_group = aws("rds", "describe-db-subnet-groups", "--db-subnet-group-name", "sb12-aurora").get("DBSubnetGroups", [{}])[0]
    sg_subnets = sorted(s["SubnetIdentifier"] for s in subnet_group.get("Subnets", []))
    facts["aurora.subnet_group"] = {"name": subnet_group.get("DBSubnetGroupName"), "subnets": sg_subnets}
    check("aurora.private_subnets", sg_subnets == sorted(private_ids), sorted(private_ids), sg_subnets)
    writer = aws("rds", "describe-db-instances", "--db-instance-identifier", "sb12-aurora-writer").get("DBInstances", [{}])[0]
    facts["aurora.writer"] = {k: writer.get(k) for k in (
        "DBInstanceIdentifier", "DBInstanceClass", "DBInstanceStatus", "PubliclyAccessible", "PerformanceInsightsEnabled",
        "MonitoringInterval", "AutoMinorVersionUpgrade", "AvailabilityZone", "EngineVersion")}
    check("aurora.writer", writer.get("DBInstanceClass") == "db.serverless" and writer.get("PubliclyAccessible") is False
          and writer.get("PerformanceInsightsEnabled") is False and writer.get("DBInstanceStatus") == "available",
          "db.serverless, private, PI off, available", facts["aurora.writer"])
    members = db.get("DBClusterMembers", [])
    check("aurora.single_writer", len(members) == 1 and members[0].get("IsClusterWriter") is True, "1 writer", members)
    rds_secret = aws("secretsmanager", "describe-secret", "--secret-id", master_secret.get("SecretArn", "missing"))
    facts["secret.aurora_master"] = {"arn": rds_secret.get("ARN"), "owning_service": rds_secret.get("OwningService"), "rotation_enabled": rds_secret.get("RotationEnabled")}
    check("secret.aurora_master_owned_by_rds", rds_secret.get("OwningService") == "rds", "rds", rds_secret.get("OwningService"))

    # --- IAM
    def role_view(name):
        role = aws("iam", "get-role", "--role-name", name).get("Role", {})
        inline = aws("iam", "list-role-policies", "--role-name", name).get("PolicyNames", [])
        docs = {p: aws("iam", "get-role-policy", "--role-name", name, "--policy-name", p).get("PolicyDocument") for p in inline}
        attached = [p["PolicyArn"] for p in aws("iam", "list-attached-role-policies", "--role-name", name).get("AttachedPolicies", [])]
        return {"arn": role.get("Arn"), "trust": role.get("AssumeRolePolicyDocument"), "inline": docs, "attached": attached}

    def statements(view):
        result = {}
        for doc in view["inline"].values():
            for s in doc.get("Statement", []):
                actions = s["Action"] if isinstance(s["Action"], list) else [s["Action"]]
                resources = s["Resource"] if isinstance(s["Resource"], list) else [s["Resource"]]
                result[s.get("Sid")] = (s.get("Effect"), sorted(actions), sorted(resources))
        return result

    exec_view = role_view("sb12-worker-exec")
    task_view = role_view("sb12-worker-task")
    facts["iam.sb12-worker-exec"] = exec_view
    facts["iam.sb12-worker-task"] = task_view
    repo_arn = outputs["ecr_worker_repository"]["arn"]
    log_arn = outputs["worker_log_group"]["arn"]
    media_arn = f"arn:aws:s3:::{media}"
    backups_arn = f"arn:aws:s3:::{backups}"
    check("iam.worker_exec_policy", statements(exec_view) == {
        "EcrAuthorizationToken": ("Allow", ["ecr:GetAuthorizationToken"], ["*"]),
        "EcrPullWorkerImage": ("Allow", ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"], [repo_arn]),
        "WriteWorkerLogs": ("Allow", ["logs:CreateLogStream", "logs:PutLogEvents"], [f"{log_arn}:log-stream:*"]),
        "ReadWorkerEnvSecret": ("Allow", ["secretsmanager:GetSecretValue"], [outputs["worker_env_secret_arn"]]),
    } and exec_view["attached"] == [], "ECR pull sb12-worker, /sb12/worker logs, sb12/worker/env only", statements(exec_view))
    check("iam.worker_task_policy", statements(task_view) == {
        "MediaObjects": ("Allow", ["s3:DeleteObject", "s3:GetObject", "s3:PutObject"], [f"{media_arn}/*"]),
        "MediaList": ("Allow", ["s3:ListBucket"], [media_arn]),
    } and task_view["attached"] == [], "media bucket only", statements(task_view))
    for name, view in (("sb12-worker-exec", exec_view), ("sb12-worker-task", task_view)):
        trust = view["trust"].get("Statement", [{}])[0]
        check(f"iam.{name}_trust", trust.get("Principal") == {"Service": "ecs-tasks.amazonaws.com"}
              and trust.get("Condition", {}).get("StringEquals", {}).get("aws:SourceAccount") == ACCOUNT,
              "ecs-tasks.amazonaws.com, SourceAccount pinned", trust)

    restore = outputs.get("restore_host")
    if restore:
        restore_view = role_view("sb12-restore")
        facts["iam.sb12-restore"] = restore_view
        check("iam.restore_policy", statements(restore_view) == {
            "BackupsReadObjects": ("Allow", ["s3:GetObject"], [f"{backups_arn}/*"]),
            "BackupsList": ("Allow", ["s3:ListBucket"], [backups_arn]),
            "AuroraMasterSecret": ("Allow", ["secretsmanager:GetSecretValue"], [master_secret.get("SecretArn")]),
        } and restore_view["attached"] == ["arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"],
            "backups read, Aurora master secret only, + AmazonSSMManagedInstanceCore", statements(restore_view))
        profile = aws("iam", "get-instance-profile", "--instance-profile-name", "sb12-restore").get("InstanceProfile", {})
        check("iam.restore_instance_profile", [r["RoleName"] for r in profile.get("Roles", [])] == ["sb12-restore"], ["sb12-restore"], [r["RoleName"] for r in profile.get("Roles", [])])

        # --- Restore host
        instance = aws("ec2", "describe-instances", "--instance-ids", restore["instance_id"]).get("Reservations", [{}])[0].get("Instances", [{}])[0]
        image = aws("ec2", "describe-images", "--image-ids", instance.get("ImageId", "missing")).get("Images", [{}])[0]
        volumes = aws("ec2", "describe-volumes", "--filters", f"Name=attachment.instance-id,Values={restore['instance_id']}").get("Volumes", [])
        facts["restore_host"] = {
            "instance_id": instance.get("InstanceId"), "state": instance.get("State", {}).get("Name"), "type": instance.get("InstanceType"),
            "architecture": instance.get("Architecture"), "image_name": image.get("Name"), "subnet_id": instance.get("SubnetId"),
            "has_public_ip": bool(instance.get("PublicIpAddress")), "metadata_options": instance.get("MetadataOptions"),
            "iam_instance_profile": instance.get("IamInstanceProfile", {}).get("Arn"),
            "security_groups": [g["GroupId"] for g in instance.get("SecurityGroups", [])],
            "volumes": [{"size": v["Size"], "type": v["VolumeType"], "encrypted": v["Encrypted"], "iops": v.get("Iops"), "throughput": v.get("Throughput")} for v in volumes],
        }
        rh = facts["restore_host"]
        check("restore.running_t4g_small_arm64", rh["state"] == "running" and rh["type"] == "t4g.small" and rh["architecture"] == "arm64"
              and (rh["image_name"] or "").startswith("al2023-ami-"), "running t4g.small AL2023 arm64", [rh["state"], rh["type"], rh["architecture"], rh["image_name"]])
        check("restore.public_subnet_public_ip", rh["subnet_id"] == outputs["public_subnet_ids"]["eu-south-1a"] and rh["has_public_ip"], "public subnet a + public IP", [rh["subnet_id"], rh["has_public_ip"]])
        check("restore.imdsv2_required", (rh["metadata_options"] or {}).get("HttpTokens") == "required", "required", rh["metadata_options"])
        check("restore.security_group", rh["security_groups"] == [sg_ids["sb12-restore"]], [sg_ids["sb12-restore"]], rh["security_groups"])
        check("restore.root_volume", rh["volumes"] == [{"size": 150, "type": "gp3", "encrypted": True, "iops": 3000, "throughput": 125}], "150 GB gp3 encrypted", rh["volumes"])

        # SSM registration and bootstrap proof (version strings only).
        ping = None
        for _ in range(30):
            info = aws("ssm", "describe-instance-information", "--filters", f"Key=InstanceIds,Values={restore['instance_id']}").get("InstanceInformationList", [])
            ping = info[0].get("PingStatus") if info else None
            if ping == "Online":
                break
            time.sleep(10)
        check("restore.ssm_online", ping == "Online", "Online", ping)
        if ping == "Online":
            command = aws("ssm", "send-command", "--instance-ids", restore["instance_id"], "--document-name", "AWS-RunShellScript",
                          "--comment", "sb12 readback: client versions",
                          "--parameters", json.dumps({"commands": ["cloud-init status --wait >/dev/null; cloud-init status", "psql --version", "pg_restore --version", "zstd --version", "test -f /var/lib/sb12-restore-bootstrap.done && echo bootstrap-done"]}))
            command_id = command.get("Command", {}).get("CommandId")
            invocation = {}
            for _ in range(30):
                time.sleep(5)
                invocation = aws("ssm", "get-command-invocation", "--command-id", command_id, "--instance-id", restore["instance_id"], ok_codes=(0, 254, 255))
                if invocation.get("Status") in ("Success", "Failed", "Cancelled", "TimedOut"):
                    break
            stdout = invocation.get("StandardOutputContent", "")
            facts["restore_host"]["bootstrap_check"] = {"status": invocation.get("Status"), "stdout": stdout.strip().splitlines()}
            check("restore.pg17_client_and_zstd", invocation.get("Status") == "Success" and "psql (PostgreSQL) 17" in stdout
                  and "zstandard cli" in stdout.lower() and "bootstrap-done" in stdout, "psql 17 + zstd installed", stdout.strip().splitlines())
    else:
        # restore_host_enabled = false: the host, its root volume, role and profile must be gone.
        reservations = aws("ec2", "describe-instances", "--filters", "Name=tag:Name,Values=sb12-restore",
                           "Name=instance-state-name,Values=pending,running,shutting-down,stopping,stopped").get("Reservations", [])
        live = sorted(i["InstanceId"] for r in reservations for i in r.get("Instances", []))
        volumes = [v["VolumeId"] for v in aws("ec2", "describe-volumes", "--filters", "Name=tag:Name,Values=sb12-restore-root").get("Volumes", [])]
        role = aws("iam", "get-role", "--role-name", "sb12-restore")
        profile = aws("iam", "get-instance-profile", "--instance-profile-name", "sb12-restore")
        facts["restore_host"] = {
            "enabled": False,
            "live_instances": live,
            "root_volumes": volumes,
            "role": role.get("__error__", role.get("Role", {}).get("Arn")),
            "instance_profile": profile.get("__error__", profile.get("InstanceProfile", {}).get("Arn")),
        }
        check("restore.instance_gone", live == [], [], live)
        check("restore.root_volume_gone", volumes == [], [], volumes)
        check("restore.role_gone", "NoSuchEntity" in role.get("__error__", ""), "NoSuchEntity", facts["restore_host"]["role"])
        check("restore.instance_profile_gone", "NoSuchEntity" in profile.get("__error__", ""), "NoSuchEntity", facts["restore_host"]["instance_profile"])

    # --- Pre-existing stack is untouched (read-only presence check).
    sb2 = aws("rds", "describe-db-clusters", "--db-cluster-identifier", "sb2-staging").get("DBClusters", [{}])[0]
    facts["untouched.sb2-staging"] = {"aurora_status": sb2.get("Status"), "aurora_engine_version": sb2.get("EngineVersion")}
    check("untouched.sb2_staging_present", sb2.get("Status") == "available", "available", sb2.get("Status"))

    failed = [c["id"] for c in checks if not c["ok"]]
    result = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "account": ACCOUNT,
        "region": REGION,
        "verdict": "PASS" if not failed else "FAIL",
        "checks_total": len(checks),
        "checks_failed": failed,
        "checks": checks,
        "facts": facts,
    }
    with open(out_path, "w") as handle:
        json.dump(result, handle, indent=2, sort_keys=True, default=str)
    os.chmod(out_path, 0o600)
    print(f"verdict {result['verdict']}: {len(checks) - len(failed)}/{len(checks)} checks passed")
    for check_id in failed:
        print("FAILED:", check_id)
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
