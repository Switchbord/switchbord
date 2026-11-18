#!/usr/bin/env bash
# Bundle the AppSync Events Lambda authorizer (packages/realtime/src/authorizer/handler.ts,
# BORD-1111 RT-5a, impl/adr/rt.md §4.5) into ONE ESM file, index.mjs, and pack it into a
# deterministic zip for the Terraform PR (RT-5b): runtime nodejs22.x, arm64, handler
# `index.handler`. Progress goes to stderr; the result lines go to stdout.
#
# Usage: infra/aws/scripts/build_realtime_authorizer.sh [<output.zip>]
#   <output.zip>  default: ${TMPDIR:-/tmp}/sb12-realtime-authorizer/realtime-authorizer.zip.
#                 Must end in .zip and lie outside the repository: build output never goes
#                 into the repo tree.
# Env: ESBUILD_BIN  esbuild binary to use (default: the one pnpm installed for the repo).
# Needs: bash, python3, an installed workspace (`pnpm install`). No network, no AWS calls.
#
# Guarantees:
#   * bundle: esbuild --bundle --platform=node --target=node22 --format=esm, run from the
#     repo root (so the path comments esbuild writes are repo-relative); the metafile must
#     show inputs only under packages/realtime/src, no imports except node:* built-ins and
#     a `handler` export;
#   * zip: one entry, index.mjs, stored (no compression, so zlib builds cannot change the
#     bytes), timestamp 1980-01-01 00:00:00, mode 0644, no extra fields, entries sorted.
#     The same source and esbuild version give the same sha256 on any machine;
#   * stdout: `sha256=<hex>`, `base64sha256=<b64>` (Terraform `source_code_hash`),
#     `size=<bytes>`, `zip=<path>`.
set -euo pipefail

log() { printf '[build_realtime_authorizer] %s\n' "$*" >&2; }
die() {
	log "ERROR: $*"
	exit 1
}

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)"
ENTRY="packages/realtime/src/authorizer/handler.ts"
[[ -f "$ROOT/$ENTRY" ]] || die "entry point $ENTRY not found under $ROOT"
command -v python3 >/dev/null 2>&1 || die "python3 is required"

case "${1:-}" in
-h | --help)
	sed -n '2,24p' "$0" >&2
	exit 0
	;;
esac
[[ $# -le 1 ]] || die "usage: $0 [<output.zip>]"
OUT="${1:-${TMPDIR:-/tmp}/sb12-realtime-authorizer/realtime-authorizer.zip}"
[[ "$OUT" == *.zip ]] || die "the output path must end in .zip"
OUT="$(python3 -c 'import os, sys; print(os.path.realpath(sys.argv[1]))' "$OUT")"
case "$OUT/" in
"$ROOT"/*) die "refusing to write build output inside the repository ($OUT)" ;;
esac

ESBUILD="${ESBUILD_BIN:-}"
if [[ -z "$ESBUILD" ]]; then
	for candidate in \
		"$ROOT/node_modules/.bin/esbuild" \
		"$ROOT/node_modules/.pnpm/node_modules/.bin/esbuild" \
		"$ROOT/node_modules/.pnpm/node_modules/esbuild/bin/esbuild"; do
		if [[ -x "$candidate" ]]; then
			ESBUILD="$candidate"
			break
		fi
	done
fi
[[ -n "$ESBUILD" && -x "$ESBUILD" ]] || die "no esbuild found: run pnpm install, or set ESBUILD_BIN"
ESBUILD_VERSION="$("$ESBUILD" --version)"
log "esbuild $ESBUILD_VERSION (${ESBUILD#"$ROOT"/})"
log "source commit $(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)$(
	[[ -z "$(git -C "$ROOT" status --porcelain -- packages/realtime 2>/dev/null)" ]] || echo ' (packages/realtime has local changes)'
)"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/sb12-realtime-authorizer-build.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

(
	cd "$ROOT"
	"$ESBUILD" "$ENTRY" \
		--bundle \
		--platform=node \
		--target=node22 \
		--format=esm \
		--tsconfig=packages/realtime/tsconfig.json \
		--legal-comments=none \
		--charset=utf8 \
		--log-level=warning \
		--outfile="$WORK/index.mjs" \
		--metafile="$WORK/meta.json"
)

mkdir -p "$(dirname "$OUT")"
python3 - "$WORK" "$OUT" <<'PY'
import base64
import hashlib
import json
import os
import sys
import zipfile

work, out = sys.argv[1], sys.argv[2]
with open(os.path.join(work, "meta.json"), encoding="utf-8") as handle:
    meta = json.load(handle)

problems = []
bad_inputs = sorted(p for p in meta["inputs"] if not p.startswith("packages/realtime/src/"))
if bad_inputs:
    problems.append(f"inputs outside packages/realtime/src: {bad_inputs}")
outputs = meta["outputs"]
if len(outputs) != 1:
    problems.append(f"expected one output, got {sorted(outputs)}")
for name, output in outputs.items():
    imports = sorted(
        i["path"] for i in output.get("imports", []) if not (i.get("external") and i["path"].startswith("node:"))
    )
    if imports:
        problems.append(f"{name}: non-built-in imports {imports}")
    if "handler" not in output.get("exports", []):
        problems.append(f"{name}: no `handler` export")
if problems:
    sys.exit("[build_realtime_authorizer] ERROR: " + "; ".join(problems))

files = {"index.mjs": open(os.path.join(work, "index.mjs"), "rb").read()}
tmp = out + ".tmp"
with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_STORED, allowZip64=False) as archive:
    for name in sorted(files):
        info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_STORED
        info.create_system = 3  # Unix, so external_attr carries the mode
        info.external_attr = (0o100644 & 0xFFFF) << 16
        archive.writestr(info, files[name])
os.replace(tmp, out)

data = open(out, "rb").read()
digest = hashlib.sha256(data)
print(f"[build_realtime_authorizer] index.mjs {len(files['index.mjs'])} bytes", file=sys.stderr)
print(f"sha256={digest.hexdigest()}")
print(f"base64sha256={base64.b64encode(digest.digest()).decode()}")
print(f"size={len(data)}")
print(f"zip={out}")
PY
