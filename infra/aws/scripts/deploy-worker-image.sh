#!/usr/bin/env bash
# Roll the sb12-worker ECS service to one image (lab account, eu-south-1).
#
# Clones the newest ACTIVE revision of the sb12-worker task definition family, changes
# only the worker container's image, registers that as a new revision, points the
# service at it and waits until ECS reports the rollout COMPLETED. If the deployment
# circuit breaker rolls back, the script exits non-zero.
# Used by .github/workflows/worker-image.yml on every relevant push to main, and by hand.
#
# Usage: infra/aws/scripts/deploy-worker-image.sh <image-uri>
#   <image-uri>  311011099108.dkr.ecr.eu-south-1.amazonaws.com/sb12-worker:<40-hex git sha>
#                (printed by build-and-push-worker.sh)
# Env: AWS_PROFILE (optional; CI uses OIDC credentials from the environment),
#      AWS_REGION (must be eu-south-1), DEPLOY_TIMEOUT_SECONDS (default 1200).
#
# Guarantees:
#   * Only the image changes. The new revision keeps roles, environment, secrets, health
#     check, logging, stopTimeout, cpu/memory and platform of the newest revision.
#     Container definitions that differ in anything but `image` are refused.
#     "Newest revision" means a Terraform `worker_env` change rolls out on the next deploy.
#   * No overlap. The script refuses to deploy unless the service still pins the ECS
#     controller, the ROLLING strategy and min 0 % / max 100 %, so the old task stops
#     before the new one starts. The worker drains in-flight jobs on SIGTERM.
#   * The tag must already exist in ECR before the service is touched.
#   * Idempotent. If the service already runs this image, with the rollout complete,
#     nothing changes.
set -euo pipefail

ACCOUNT_ID="311011099108"
EXPECTED_REGION="eu-south-1"
CLUSTER="sb12"
SERVICE="sb12-worker"
FAMILY="sb12-worker"
REPOSITORY="sb12-worker"

log() { printf '[deploy-worker-image] %s\n' "$*" >&2; }
die() {
	log "ERROR: $*"
	exit 1
}

[[ $# -eq 1 ]] || die "usage: $0 <image-uri>"
IMAGE="$1"
REGISTRY="${ACCOUNT_ID}.dkr.ecr.${EXPECTED_REGION}.amazonaws.com"
[[ "$IMAGE" =~ ^${REGISTRY//./\\.}/${REPOSITORY}:([0-9a-f]{40})$ ]] ||
	die "image must be ${REGISTRY}/${REPOSITORY}:<40-hex git sha>, got ${IMAGE}"
TAG="${BASH_REMATCH[1]}"

REGION="${AWS_REGION:-$EXPECTED_REGION}"
[[ "$REGION" == "$EXPECTED_REGION" ]] || die "region must be $EXPECTED_REGION (organisation SCP), got $REGION"
TIMEOUT="${DEPLOY_TIMEOUT_SECONDS:-1200}"
[[ "$TIMEOUT" =~ ^[0-9]+$ ]] || die "DEPLOY_TIMEOUT_SECONDS must be a whole number of seconds"
for tool in aws python3; do
	command -v "$tool" >/dev/null || die "$tool is not installed"
done
aws_cli() { aws --region "$REGION" "$@"; }

CALLER_ACCOUNT="$(aws_cli sts get-caller-identity --query Account --output text)"
[[ "$CALLER_ACCOUNT" == "$ACCOUNT_ID" ]] || die "credentials are for account $CALLER_ACCOUNT, expected $ACCOUNT_ID"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sb12-worker-deploy.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

# 1. The service must still be shaped so that two workers never overlap.
aws_cli ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" --output json >"$WORK_DIR/service.json"
python3 - "$WORK_DIR/service.json" "$IMAGE" >"$WORK_DIR/service.env" <<'PY'
import json, shlex, sys
doc = json.load(open(sys.argv[1]))
image = sys.argv[2]
services = [s for s in doc.get("services", []) if s.get("status") == "ACTIVE"]
if len(services) != 1:
    sys.exit("service sb12-worker not found or not ACTIVE")
svc = services[0]
dc = svc.get("deploymentConfiguration", {})
problems = []
if svc.get("deploymentController", {}).get("type", "ECS") != "ECS":
    problems.append(f"deployment controller is {svc['deploymentController']['type']}, expected ECS")
if dc.get("strategy", "ROLLING") != "ROLLING":
    problems.append(f"deployment strategy is {dc.get('strategy')}, expected ROLLING")
if dc.get("minimumHealthyPercent") != 0 or dc.get("maximumPercent") != 100:
    problems.append(
        f"min/max percent is {dc.get('minimumHealthyPercent')}/{dc.get('maximumPercent')}, expected 0/100"
    )
if not dc.get("deploymentCircuitBreaker", {}).get("rollback"):
    problems.append("deployment circuit breaker with rollback is off")
if svc.get("schedulingStrategy") != "REPLICA" or svc.get("desiredCount", 0) > 1:
    problems.append("expected REPLICA scheduling with at most 1 task")
if problems:
    sys.exit("refusing to deploy: " + "; ".join(problems))
primary = next((d for d in svc.get("deployments", []) if d.get("status") == "PRIMARY"), {})
print(f"CURRENT_TD={shlex.quote(svc['taskDefinition'])}")
print(f"PRIMARY_TD={shlex.quote(primary.get('taskDefinition', ''))}")
print(f"PRIMARY_ROLLOUT={shlex.quote(primary.get('rolloutState', ''))}")
print(f"DESIRED={int(svc.get('desiredCount', 0))}")
PY
# shellcheck source=/dev/null
source "$WORK_DIR/service.env"
log "service ${SERVICE}: ${CURRENT_TD##*/} (rollout ${PRIMARY_ROLLOUT:-unknown}), desired ${DESIRED}"

CURRENT_IMAGE="$(aws_cli ecs describe-task-definition --task-definition "$CURRENT_TD" \
	--query 'taskDefinition.containerDefinitions[0].image' --output text)"
if [[ "$CURRENT_IMAGE" == "$IMAGE" && "$PRIMARY_ROLLOUT" == "COMPLETED" ]]; then
	log "already running ${IMAGE} (${CURRENT_TD##*/}); nothing to do"
	printf '%s\n' "$CURRENT_TD"
	exit 0
fi

# 2. The image must exist (ECR tags are immutable).
DIGEST="$(aws_cli ecr describe-images --repository-name "$REPOSITORY" --image-ids "imageTag=${TAG}" \
	--query 'imageDetails[0].imageDigest' --output text 2>/dev/null || true)"
[[ "$DIGEST" == sha256:* ]] || die "tag ${TAG} is not in ECR ${REPOSITORY}; build and push it first"
log "image ${TAG} is in ECR (${DIGEST})"

# 3. Clone the newest revision of the family with only the image changed.
aws_cli ecs describe-task-definition --task-definition "$FAMILY" --include TAGS --output json >"$WORK_DIR/latest.json"
TEMPLATE_TD="$(python3 - "$WORK_DIR/latest.json" "$IMAGE" "$WORK_DIR/register.json" <<'PY'
import copy, json, sys
doc = json.load(open(sys.argv[1]))
image, out = sys.argv[2], sys.argv[3]
td = doc["taskDefinition"]
containers = td["containerDefinitions"]
if len(containers) != 1:
    sys.exit(f"expected one container in {td['taskDefinitionArn']}, found {len(containers)}")
new_containers = copy.deepcopy(containers)
new_containers[0]["image"] = image
for before, after in zip(containers, new_containers):
    changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k))
    if changed not in ([], ["image"]):
        sys.exit(f"refusing: container fields other than image would change: {changed}")
keep = (
    "family", "taskRoleArn", "executionRoleArn", "networkMode", "volumes", "placementConstraints",
    "requiresCompatibilities", "cpu", "memory", "pidMode", "ipcMode", "proxyConfiguration",
    "inferenceAccelerators", "ephemeralStorage", "runtimePlatform", "enableFaultInjection",
)
register = {k: td[k] for k in keep if k in td}
register["containerDefinitions"] = new_containers
tags = doc.get("tags") or []
if tags:
    register["tags"] = tags
json.dump(register, open(out, "w"))
print(td["taskDefinitionArn"])
PY
)"
log "template ${TEMPLATE_TD##*/}: registering a revision with image ${TAG}"
NEW_TD="$(aws_cli ecs register-task-definition --cli-input-json "file://${WORK_DIR}/register.json" \
	--query 'taskDefinition.taskDefinitionArn' --output text)"
log "registered ${NEW_TD##*/}"

# 4. Roll the service and wait for ECS to finish (or roll back).
aws_cli ecs update-service --cluster "$CLUSTER" --service "$SERVICE" --task-definition "$NEW_TD" \
	--query 'service.taskDefinition' --output text >/dev/null
log "service updated to ${NEW_TD##*/}; waiting up to ${TIMEOUT}s for the rollout"

deadline=$((SECONDS + TIMEOUT))
while ((SECONDS < deadline)); do
	sleep 15
	aws_cli ecs describe-services --cluster "$CLUSTER" --services "$SERVICE" --output json >"$WORK_DIR/poll.json"
	state="$(python3 - "$WORK_DIR/poll.json" "$NEW_TD" <<'PY'
import json, sys
svc = json.load(open(sys.argv[1]))["services"][0]
new_td = sys.argv[2]
mine = [d for d in svc["deployments"] if d["taskDefinition"] == new_td]
if not mine:
    # Our deployment is gone: a newer one replaced it (rollback or another deploy).
    print(f"GONE service now on {svc['taskDefinition'].rsplit('/', 1)[-1]}")
    sys.exit()
d = mine[0]
rollout = d.get("rolloutState", "")
print(f"{rollout} status={d['status']} running={d['runningCount']}/{d['desiredCount']} "
      f"failed={d.get('failedTasks', 0)} {d.get('rolloutStateReason', '')}".strip())
PY
)"
	log "$state"
	case "$state" in
	COMPLETED*)
		log "rollout complete: ${SERVICE} runs ${NEW_TD##*/} (${TAG})"
		printf '%s\n' "$NEW_TD"
		exit 0
		;;
	FAILED* | GONE*) die "rollout of ${NEW_TD##*/} did not complete (${state}); ECS rolled back. Check /sb12/worker logs." ;;
	esac
done
die "timed out after ${TIMEOUT}s waiting for ${NEW_TD##*/}; the deployment may still be in progress"
