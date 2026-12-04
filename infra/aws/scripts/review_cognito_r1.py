"""Exact local saved-plan scope checks for the Cognito R1 create gate.

`show -json` does not expose target addresses. Decode only this envelope's
metadata; Terraform itself decodes all resource, state and output values.
Schema: hashicorp/terraform @ v1.11.4, internal/plans/planproto/planfile.proto
and internal/plans/planfile/tfplan.go (binary format 3).
"""

import copy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import zipfile

from review_cognito_plan import (
    ACCOUNT, ADMIN_DOC, ADMIN_ROLE, CLIENT, COGNITO_ADDRESSES, DEFAULT_ZIP_PATH, FUNCTION,
    LOG_GROUP_NAME, ORIGIN_RE, PIN_VARIABLE, POOL, SES_ARN_RE, SES_TARGET, TERRAFORM_VERSION,
    TRIGGERS_DOC, VERCEL_OIDC_HOST,
)

TARGETS = COGNITO_ADDRESSES | {SES_TARGET}
BOUNDARY = "terraform_data.boundary_guard"
NOOPS = {BOUNDARY, "aws_iam_openid_connect_provider.vercel[0]"}
READS = {TRIGGERS_DOC, ADMIN_DOC}
OIDC_ARN = f"arn:aws:iam::{ACCOUNT}:oidc-provider/{VERCEL_OIDC_HOST}"
OUTPUTS = {
    "cognito": {
        "actions": ["create"], "before": None,
        "after": {"ses_dkim_tokens": None, "triggers_log_group": LOG_GROUP_NAME},
        "after_unknown": dict.fromkeys(("admin_role_arn", "app_client_id", "identity_secret_arn", "issuer",
                                         "triggers_function_arn", "user_pool_arn", "user_pool_id"), True),
        "before_sensitive": False, "after_sensitive": False,
    },
    "vercel_oidc_provider_arn": {
        "actions": ["no-op"], "before": OIDC_ARN, "after": OIDC_ARN,
        "after_unknown": False, "before_sensitive": False, "after_sensitive": False,
    },
}


class R1PlanError(ValueError):
    """Fixed diagnostic safe to print without any artifact values."""


def varint(data, offset):
    value = 0
    for shift in range(0, 64, 7):
        if offset == len(data):
            break
        byte = data[offset]
        offset += 1
        value |= (byte & 127) << shift
        if byte < 128 and value < 2**64:
            return value, offset
    raise ValueError("invalid varint")


def fields(data):
    offset = 0
    while offset < len(data):
        tag, offset = varint(data, offset)
        field, wire = divmod(tag, 8)
        # The pinned Plan message uses only varints and length-delimited fields.
        if not field or wire not in (0, 2):
            raise ValueError("invalid wire type")
        value, offset = varint(data, offset)
        if wire == 2:
            end = offset + value
            if end > len(data):
                raise ValueError("truncated field")
            value, offset = data[offset:end], end
        yield field, value


def validate_archive(path, foundation, version, targets):
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)):
            raise R1PlanError("duplicate entries in saved plan archive")
        try:
            metadata = {}
            for field, value in fields(archive.read("tfplan")):
                if field in (1, 5, 14, 16, 17, 27, 28):
                    metadata.setdefault(field, []).append(value)
        except (KeyError, ValueError) as error:
            raise R1PlanError("invalid saved plan metadata") from error
        if (metadata.get(1) != [3] or metadata.get(14) != [version.encode()]
                or metadata.get(17, [0]) != [0] or set(metadata) & {16, 27, 28}):
            raise R1PlanError("unsupported saved plan metadata (version, mode, replace, deferred or apply-time inputs)")
        got = metadata.get(5, [])
        if len(got) != len(targets) or set(got) != {target.encode() for target in targets}:
            raise R1PlanError("saved plan does not have the exact Cognito R1 targets")

        # Match the reviewed root byte-for-byte: show JSON contains references but
        # not the actual HCL expressions. R1 foundation has no child modules.
        source = {f"tfconfig/m-/{p.name}": p for p in foundation.iterdir()
                  if p.is_file() and p.name.endswith((".tf", ".tf.json"))}
        source[".terraform.lock.hcl"] = foundation / ".terraform.lock.hcl"
        config_names = {n for n in names if n.startswith("tfconfig/") or n == ".terraform.lock.hcl"}
        manifest = "tfconfig/modules.json"
        if (config_names != set(source) | {manifest}
                or json.loads(archive.read(manifest)) != [{"Key": "", "Dir": "."}]
                or any(archive.read(n) != p.read_bytes() for n, p in source.items())):
            raise R1PlanError("embedded foundation configuration or provider lock differs from this tree")


def decode_saved_plan(path, scratch, foundation, version, targets):
    # Inspect and show the same private snapshot, not an independently supplied JSON
    # or a path that can be switched between checks. Return its handoff digest.
    snapshot = scratch / "review.tfplan"
    contents = Path(path).read_bytes()
    snapshot.write_bytes(contents)
    validate_archive(snapshot, foundation, version, targets)
    env = {k: v for k, v in os.environ.items() if not k.startswith("TF_")}
    env.update(TF_CLI_CONFIG_FILE=os.devnull, CHECKPOINT_DISABLE="1")
    result = subprocess.run(["terraform", "show", "-json", str(snapshot)], cwd=foundation,
                            env=env, capture_output=True, check=False, timeout=60)
    if result.returncode or result.stderr.strip():
        raise R1PlanError("offline terraform show failed; check the pinned local toolchain and providers")
    return result.stdout.decode(), hashlib.sha256(contents).hexdigest()


def require(ok, problem):
    if not ok:
        raise R1PlanError(problem)


def same_json(left, right):
    # Python equality conflates true/false and 1/0; Terraform JSON doesn't.
    return json.dumps(left, sort_keys=True) == json.dumps(right, sort_keys=True)


def resource_changes_match(entries):
    expected = {**dict.fromkeys(COGNITO_ADDRESSES, ("managed", ["create"])),
                **dict.fromkeys(NOOPS, ("managed", ["no-op"])),
                **dict.fromkeys(READS, ("data", ["read"]))}
    for entry in entries:
        address = entry["address"]
        change = entry["change"]
        if expected.pop(address, None) != (entry.get("mode"), change.get("actions")):
            return False
        if (set(entry) - {"address", "mode", "type", "name", "provider_name", "index", "change", "action_reason"}
                or set(change) != {"actions", "before", "after", "after_unknown", "before_sensitive", "after_sensitive"}):
            return False  # including move, deposed, import, generated config and replacement paths
        if address in NOOPS:
            if (not isinstance(change["after"], dict) or change["after_unknown"] != {}
                    or not same_json(change["before"], change["after"])
                    or not same_json(change["before_sensitive"], change["after_sensitive"])):
                return False
        elif change["before"] is not None or change["before_sensitive"] is not False:
            return False
        reason = "read_because_config_unknown" if address in READS else None
        if entry.get("action_reason") != reason:
            return False
    return not expected


def checks_match(checks):
    required = {POOL, ADMIN_ROLE, BOUNDARY} | {
        f"var.{name}" for name in (PIN_VARIABLE, "cognito_triggers_zip_path", "cognito_identity_endpoint",
                                  "cognito_site_url", "cognito_ses_identity_domain", "cognito_ses_identity_arn",
                                  "cognito_email_from")
    }
    seen = set()
    for check in checks:
        name = check["address"]["to_display"]
        if name in seen or check["status"] not in ("pass", "unknown"):
            return False
        seen.add(name)
        if name in required:
            if (check["status"] != "pass" or len(check["instances"]) != 1
                    or check["instances"][0]["status"] != "pass"
                    or check["instances"][0]["address"]["to_display"] != name):
                return False
    return required <= seen


def validate_json(plan, args, foundation):
    require(plan.get("terraform_version") == TERRAFORM_VERSION and plan.get("format_version") == "1.2"
            and plan.get("complete") is False and plan.get("applyable") is True and plan.get("errored") is False,
            "invalid targeted plan flags or format")
    require(all(plan.get(k, []) == [] for k in ("resource_drift", "deferred_changes")),
            "targeted plan must not contain drift or deferred changes")
    entries = plan["resource_changes"]
    require(resource_changes_match(entries), "unexpected targeted resource changes (creates, dependency no-ops or policy reads)")
    require(same_json(plan.get("output_changes"), OUTPUTS), "unexpected targeted output changes or unknowns")
    require(checks_match(plan["checks"]), "unexpected targeted check results")

    def var(name):
        return plan["variables"][name]["value"]

    require(var("cognito_ses_identity_domain") == "", "targeted-create requires count-zero SES")
    require(var("vercel_media_access_enabled") is True, "targeted-create requires the existing Vercel OIDC provider")
    site = var("cognito_site_url")
    require(isinstance(site, str) and ORIGIN_RE.fullmatch(site)
            and var("cognito_identity_endpoint") == f"{site}/api/internal/cognito/identity",
            "Cognito identity endpoint must match the site origin")
    changes = {entry["address"]: entry["change"] for entry in entries}
    email = changes[POOL]["after"]["email_configuration"]
    arn, from_address = var("cognito_ses_identity_arn"), var("cognito_email_from")
    require(isinstance(email, list) and len(email) == 1, "invalid Cognito email configuration")
    if args.allow_developer_email:
        require(isinstance(arn, str) and SES_ARN_RE.fullmatch(arn) and isinstance(from_address, str) and from_address.strip()
                and email[0].get("email_sending_account") == "DEVELOPER"
                and email[0].get("source_arn") == arn and email[0].get("from_email_address") == from_address,
                "DEVELOPER email must match the explicit SES ARN and From inputs")
    else:
        require(arn == from_address == "" and email[0].get("email_sending_account") == "COGNITO_DEFAULT",
                "targeted-create requires COGNITO_DEFAULT or explicit --allow-developer-email inputs")
    client = changes[CLIENT]
    require("client_secret" not in client["after"] and client["after_unknown"].get("client_secret") is True
            and client["after_sensitive"].get("client_secret") is True, "client secret must be computed and sensitive")
    function = changes[FUNCTION]
    require(function["after"].get("filename") == var("cognito_triggers_zip_path") == DEFAULT_ZIP_PATH
            and not function["after_unknown"].get("filename")
            and Path(args.zip).resolve() == (foundation / DEFAULT_ZIP_PATH).resolve(),
            "--zip must be the plan filename at the default foundation-relative path")


def targeted_review(args, review):
    foundation = Path(__file__).resolve().parent.parent / "foundation"
    require(Path.cwd() == foundation, "run targeted-create from infra/aws/foundation in the reviewed tree")
    require(args.zip, "targeted-create requires --zip")
    require(not (args.allow_other_zip_path or args.allow_ses_identity),
            "--allow-other-zip-path and --allow-ses-identity are not supported in targeted-create")
    with tempfile.TemporaryDirectory(prefix="cognito-r1-") as tmp:
        scratch = Path(tmp)
        raw, digest = decode_saved_plan(args.plan_json, scratch, foundation, TERRAFORM_VERSION, TARGETS)
        plan = json.loads(raw)
        validate_json(plan, args, foundation)
        plan_json = scratch / "review.json"
        plan_json.write_text(raw, encoding="utf-8")
        create_args = copy.copy(args)
        create_args.mode = "create"
        create_args.plan_json = str(plan_json)
        summary = review(create_args, raw, plan, targeted=True)
    require(summary["base_gate_exit"] == 0 and not summary["base_gate_failed"], "base gate rejected targeted plan")
    zip_summary = summary["zip"]
    require(zip_summary["file_sha256"] == zip_summary["pin_sha256"] == zip_summary["sha256"] == args.expect_zip_sha256
            and zip_summary["file_is_plan_filename"], "ZIP digest or filename binding failed")
    require(summary["verdict"] == "PASS", "Cognito semantic checks failed")
    # Do not emit any plan-controlled strings in this mode, including child diagnostics.
    safe = {
        "mode": "targeted-create", "verdict": "PASS", "plan_sha256": digest, "target_count": len(TARGETS),
        "zip": {"sha256": args.expect_zip_sha256, "file_is_plan_filename": True},
        "sensitive_values_in_plan_json": summary["sensitive_values_in_plan_json"],
    }
    text = json.dumps(safe, sort_keys=True)
    if args.summary_out:
        with open(args.summary_out, "x", opener=lambda path, flags: os.open(path, flags, 0o600)) as handle:
            handle.write(text + "\n")
    print(text)
    return 0
