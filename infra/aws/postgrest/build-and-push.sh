#!/usr/bin/env bash
# Build the PostgREST bridge images from a clean, detached `git worktree` of ONE commit, tag them
# with the full commit SHA and push them to ECR (lab account, eu-south-1) (BORD-1108):
#   infra/aws/postgrest/Dockerfile        -> sb12-postgrest
#   infra/aws/postgrest/Dockerfile.proxy  -> sb12-postgrest-proxy
# The last two lines on stdout are the image URIs (postgrest, then proxy); progress goes to stderr.
#
# Usage: infra/aws/postgrest/build-and-push.sh <git-sha> [--no-push] [--allow-unpushed]
#                                               [--platform linux/arm64|linux/amd64]
#   <git-sha>         7-40 hex chars; resolved to the full 40-char SHA (the image tag).
#   --no-push         build and verify only, no AWS call; prints the local image references.
#   --allow-unpushed  accept a commit that no remote-tracking branch contains.
#   --platform        default linux/arm64 (the task definition runs ARM64). linux/amd64 is for
#                     local builds only: pushing it is refused.
# Env: AWS_PROFILE (default switchbord-lab), AWS_REGION (must be eu-south-1).
#
# Guarantees:
#   * never builds from your working tree: the context is a fresh detached worktree of the
#     commit, checked to be clean (no modified or untracked files) and at exactly that SHA;
#   * both Dockerfiles are COPY/ADD only (no RUN), so linux/arm64 builds without emulation;
#   * ECR tags are immutable, so an existing <sha> tag is reported and not rebuilt;
#   * the ECR password goes from `aws ecr get-login-password` to `docker login
#     --password-stdin` through a pipe, into a throwaway DOCKER_CONFIG that is deleted on exit.
set -euo pipefail

ACCOUNT_ID="311011099108"
EXPECTED_REGION="eu-south-1"
PUSH_PLATFORM="linux/arm64"
# repository:dockerfile (paths relative to infra/aws/postgrest)
IMAGES=("sb12-postgrest:Dockerfile" "sb12-postgrest-proxy:Dockerfile.proxy")

log() { printf '[build-and-push-postgrest] %s\n' "$*" >&2; }
die() {
	log "ERROR: $*"
	exit 1
}

SHA_INPUT=""
PUSH=1
ALLOW_UNPUSHED=0
PLATFORM="$PUSH_PLATFORM"
while [ $# -gt 0 ]; do
	case "$1" in
	--no-push) PUSH=0 ;;
	--allow-unpushed) ALLOW_UNPUSHED=1 ;;
	--platform)
		[ $# -ge 2 ] || die "--platform needs a value"
		PLATFORM="$2"
		shift
		;;
	-h | --help)
		sed -n '2,24p' "$0" >&2
		exit 0
		;;
	-*) die "unknown option $1" ;;
	*)
		[[ -z "$SHA_INPUT" ]] || die "exactly one <git-sha> argument is expected"
		SHA_INPUT="$1"
		;;
	esac
	shift
done
[[ "$SHA_INPUT" =~ ^[0-9a-f]{7,40}$ ]] || die "usage: $0 <git-sha> [--no-push] [--allow-unpushed] [--platform P]"
[[ "$PLATFORM" == "linux/arm64" || "$PLATFORM" == "linux/amd64" ]] || die "platform must be linux/arm64 or linux/amd64"
[[ "$PUSH" -eq 0 || "$PLATFORM" == "$PUSH_PLATFORM" ]] || die "only ${PUSH_PLATFORM} images are pushed (the task definition is ARM64)"

PROFILE="${AWS_PROFILE:-switchbord-lab}"
REGION="${AWS_REGION:-$EXPECTED_REGION}"
[[ "$REGION" == "$EXPECTED_REGION" ]] || die "region must be $EXPECTED_REGION (organisation SCP), got $REGION"
for tool in git docker; do
	command -v "$tool" >/dev/null || die "$tool is not installed"
done
[[ "$PUSH" -eq 0 ]] || command -v aws >/dev/null || die "aws is not installed"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
FULL_SHA="$(git -C "$REPO_ROOT" rev-parse --verify --quiet "${SHA_INPUT}^{commit}")" ||
	die "commit $SHA_INPUT not found locally (git fetch first)"
[[ "$FULL_SHA" == "$SHA_INPUT"* ]] || die "$SHA_INPUT resolved to $FULL_SHA, which does not start with it"
if [[ "$ALLOW_UNPUSHED" -eq 0 && -z "$(git -C "$REPO_ROOT" branch -r --contains "$FULL_SHA")" ]]; then
	die "no remote-tracking branch contains $FULL_SHA; push it first or pass --allow-unpushed"
fi

REGISTRY="${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com"
aws_cli() { aws --profile "$PROFILE" --region "$REGION" "$@"; }

if [[ "$PUSH" -eq 1 ]]; then
	CALLER_ACCOUNT="$(aws_cli sts get-caller-identity --query Account --output text)"
	[[ "$CALLER_ACCOUNT" == "$ACCOUNT_ID" ]] || die "profile $PROFILE is account $CALLER_ACCOUNT, expected $ACCOUNT_ID"
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sb12-postgrest-build.XXXXXX")"
SRC_DIR="${WORK_DIR}/src"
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
CONTEXT="${SRC_DIR}/infra/aws/postgrest"
ARCH_SUFFIX="${PLATFORM#linux/}"

RESULTS=()
for entry in "${IMAGES[@]}"; do
	REPOSITORY="${entry%%:*}"
	DOCKERFILE="${entry#*:}"
	IMAGE_URI="${REGISTRY}/${REPOSITORY}:${FULL_SHA}"
	LOCAL_TAG="${REPOSITORY}-build:${FULL_SHA}-${ARCH_SUFFIX}"
	[[ -f "${CONTEXT}/${DOCKERFILE}" ]] || die "infra/aws/postgrest/${DOCKERFILE} does not exist at ${FULL_SHA}"

	if [[ "$PUSH" -eq 1 ]]; then
		EXISTING="$(aws_cli ecr describe-images --repository-name "$REPOSITORY" --image-ids "imageTag=${FULL_SHA}" \
			--query 'imageDetails[0].imageDigest' --output text 2>/dev/null || true)"
		if [[ "$EXISTING" == sha256:* ]]; then
			log "${REPOSITORY}:${FULL_SHA} already in ECR (immutable tags): ${EXISTING}; not rebuilt"
			RESULTS+=("$IMAGE_URI")
			continue
		fi
	fi

	log "building ${DOCKERFILE} for ${PLATFORM}"
	TAGS=(--tag "$LOCAL_TAG")
	[[ "$PUSH" -eq 1 ]] && TAGS+=(--tag "$IMAGE_URI")
	docker buildx build \
		--platform "$PLATFORM" \
		--provenance=false \
		--sbom=false \
		--file "${CONTEXT}/${DOCKERFILE}" \
		--label "org.opencontainers.image.revision=${FULL_SHA}" \
		--label "org.opencontainers.image.source=https://github.com/Switchbord/switchbord" \
		"${TAGS[@]}" \
		--load \
		"$CONTEXT" >&2

	ARCH="$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$LOCAL_TAG")"
	[[ "$ARCH" == "$PLATFORM" ]] || die "built image is ${ARCH}, expected ${PLATFORM}"
	SIZE_BYTES="$(docker image inspect --format '{{.Size}}' "$LOCAL_TAG")"
	log "built ${LOCAL_TAG} (${ARCH}, docker image size $((SIZE_BYTES / 1024 / 1024)) MiB, ${SIZE_BYTES} bytes)"

	if [[ "$PUSH" -eq 0 ]]; then
		RESULTS+=("$LOCAL_TAG")
		continue
	fi

	if [[ -z "${DOCKER_CONFIG:-}" || "$DOCKER_CONFIG" != "${WORK_DIR}/docker-config" ]]; then
		export DOCKER_CONFIG="${WORK_DIR}/docker-config"
		mkdir -m 0700 "$DOCKER_CONFIG"
		aws_cli ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null
	fi
	log "pushing ${IMAGE_URI}"
	docker push --quiet "$IMAGE_URI" >&2
	read -r DIGEST PUSHED_BYTES < <(aws_cli ecr describe-images --repository-name "$REPOSITORY" \
		--image-ids "imageTag=${FULL_SHA}" --query 'imageDetails[0].[imageDigest,imageSizeInBytes]' --output text)
	[[ "$DIGEST" == sha256:* ]] || die "pushed tag ${REPOSITORY}:${FULL_SHA} not found in ECR"
	log "pushed ${DIGEST} ($((PUSHED_BYTES / 1024 / 1024)) MiB in ECR)"
	RESULTS+=("$IMAGE_URI")
done

if [[ -n "${DOCKER_CONFIG:-}" && "$DOCKER_CONFIG" == "${WORK_DIR}/docker-config" ]]; then
	docker logout "$REGISTRY" >/dev/null 2>&1 || true
fi
printf '%s\n' "${RESULTS[@]}"
