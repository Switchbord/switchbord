#!/usr/bin/env bash
# Build Dockerfile.worker for linux/amd64 from a clean, detached `git worktree` of ONE
# commit, tag it with the full commit SHA and push it to ECR sb12-worker (lab account,
# eu-south-1). The last line on stdout is the image URI; progress goes to stderr.
#
# Usage: infra/aws/scripts/build-and-push-worker.sh <git-sha> [--no-push] [--allow-unpushed]
#   <git-sha>         7-40 hex chars; resolved to the full 40-char SHA (the image tag).
#   --no-push         build and verify only; prints the local image reference.
#   --allow-unpushed  accept a commit that no remote-tracking branch contains.
# Env: AWS_PROFILE (default switchbord-lab), AWS_REGION (must be eu-south-1).
#
# Guarantees:
#   * never builds from your working tree: the context is a fresh detached worktree of the
#     commit, checked to be clean (no modified or untracked files) and at exactly that SHA;
#   * ECR tags are immutable, so an existing <sha> tag is reported and not rebuilt;
#   * the ECR password goes from `aws ecr get-login-password` to `docker login
#     --password-stdin` through a pipe, into a throwaway DOCKER_CONFIG that is deleted on exit.
set -euo pipefail

ACCOUNT_ID="311011099108"
EXPECTED_REGION="eu-south-1"
REPOSITORY="sb12-worker"
DOCKERFILE="Dockerfile.worker"
PLATFORM="linux/amd64"

log() { printf '[build-and-push-worker] %s\n' "$*" >&2; }
die() {
	log "ERROR: $*"
	exit 1
}

SHA_INPUT=""
PUSH=1
ALLOW_UNPUSHED=0
for arg in "$@"; do
	case "$arg" in
	--no-push) PUSH=0 ;;
	--allow-unpushed) ALLOW_UNPUSHED=1 ;;
	-h | --help)
		sed -n '2,18p' "$0" >&2
		exit 0
		;;
	-*) die "unknown option $arg" ;;
	*)
		[[ -z "$SHA_INPUT" ]] || die "exactly one <git-sha> argument is expected"
		SHA_INPUT="$arg"
		;;
	esac
done
[[ "$SHA_INPUT" =~ ^[0-9a-f]{7,40}$ ]] || die "usage: $0 <git-sha> [--no-push] [--allow-unpushed] (7-40 lowercase hex chars)"

PROFILE="${AWS_PROFILE:-switchbord-lab}"
REGION="${AWS_REGION:-$EXPECTED_REGION}"
[[ "$REGION" == "$EXPECTED_REGION" ]] || die "region must be $EXPECTED_REGION (organisation SCP), got $REGION"
for tool in git docker aws; do
	command -v "$tool" >/dev/null || die "$tool is not installed"
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
FULL_SHA="$(git -C "$REPO_ROOT" rev-parse --verify --quiet "${SHA_INPUT}^{commit}")" ||
	die "commit $SHA_INPUT not found locally (git fetch first)"
[[ "$FULL_SHA" == "$SHA_INPUT"* ]] || die "$SHA_INPUT resolved to $FULL_SHA, which does not start with it"
if [[ "$ALLOW_UNPUSHED" -eq 0 && -z "$(git -C "$REPO_ROOT" branch -r --contains "$FULL_SHA")" ]]; then
	die "no remote-tracking branch contains $FULL_SHA; push it first or pass --allow-unpushed"
fi

REGISTRY="${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com"
IMAGE_URI="${REGISTRY}/${REPOSITORY}:${FULL_SHA}"
aws_cli() { aws --profile "$PROFILE" --region "$REGION" "$@"; }

CALLER_ACCOUNT="$(aws_cli sts get-caller-identity --query Account --output text)"
[[ "$CALLER_ACCOUNT" == "$ACCOUNT_ID" ]] || die "profile $PROFILE is account $CALLER_ACCOUNT, expected $ACCOUNT_ID"

if [[ "$PUSH" -eq 1 ]]; then
	EXISTING="$(aws_cli ecr describe-images --repository-name "$REPOSITORY" --image-ids "imageTag=${FULL_SHA}" \
		--query 'imageDetails[0].imageDigest' --output text 2>/dev/null || true)"
	if [[ "$EXISTING" == sha256:* ]]; then
		log "tag ${FULL_SHA} already in ECR (immutable tags): ${EXISTING}; nothing to build"
		printf '%s\n' "$IMAGE_URI"
		exit 0
	fi
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sb12-worker-build.XXXXXX")"
SRC_DIR="${WORK_DIR}/src"
LOCAL_TAG="sb12-worker-build:${FULL_SHA}"
cleanup() {
	git -C "$REPO_ROOT" worktree remove --force "$SRC_DIR" >/dev/null 2>&1 || true
	git -C "$REPO_ROOT" worktree prune >/dev/null 2>&1 || true
	rm -rf "$WORK_DIR"
}
trap cleanup EXIT

log "checking out ${FULL_SHA} into a detached worktree"
git -C "$REPO_ROOT" worktree add --detach --quiet "$SRC_DIR" "$FULL_SHA"
[[ "$(git -C "$SRC_DIR" rev-parse HEAD)" == "$FULL_SHA" ]] || die "worktree HEAD is not ${FULL_SHA}"
DIRTY="$(git -C "$SRC_DIR" status --porcelain --untracked-files=all --ignored=matching)"
[[ -z "$DIRTY" ]] || die "build worktree is not clean; refusing to build"
[[ -f "${SRC_DIR}/${DOCKERFILE}" ]] || die "${DOCKERFILE} does not exist at ${FULL_SHA}"

log "building ${DOCKERFILE} for ${PLATFORM}"
docker buildx build \
	--platform "$PLATFORM" \
	--provenance=false \
	--sbom=false \
	--file "${SRC_DIR}/${DOCKERFILE}" \
	--label "org.opencontainers.image.revision=${FULL_SHA}" \
	--label "org.opencontainers.image.source=https://github.com/Switchbord/switchbord" \
	--tag "$LOCAL_TAG" \
	--tag "$IMAGE_URI" \
	--load \
	"$SRC_DIR" >&2

ARCH="$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$LOCAL_TAG")"
[[ "$ARCH" == "$PLATFORM" ]] || die "built image is ${ARCH}, expected ${PLATFORM}"
SIZE_BYTES="$(docker image inspect --format '{{.Size}}' "$LOCAL_TAG")"
log "built ${LOCAL_TAG} (${ARCH}, docker image size $((SIZE_BYTES / 1024 / 1024)) MiB)"

if [[ "$PUSH" -eq 0 ]]; then
	printf '%s\n' "$LOCAL_TAG"
	exit 0
fi

export DOCKER_CONFIG="${WORK_DIR}/docker-config"
mkdir -m 0700 "$DOCKER_CONFIG"
aws_cli ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null
log "pushing ${IMAGE_URI}"
docker push --quiet "$IMAGE_URI" >&2
docker logout "$REGISTRY" >/dev/null 2>&1 || true

read -r DIGEST PUSHED_BYTES < <(aws_cli ecr describe-images --repository-name "$REPOSITORY" \
	--image-ids "imageTag=${FULL_SHA}" --query 'imageDetails[0].[imageDigest,imageSizeInBytes]' --output text)
[[ "$DIGEST" == sha256:* ]] || die "pushed tag not found in ECR"
log "pushed ${DIGEST} ($((PUSHED_BYTES / 1024 / 1024)) MiB in ECR)"
printf '%s\n' "$IMAGE_URI"
