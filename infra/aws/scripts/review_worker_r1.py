"""BORD-1137: compare a fresh targeted worker plan with independently reviewed evidence."""

from contextlib import redirect_stderr, redirect_stdout
from copy import deepcopy
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path
import re
import sys


MODES = ("r1-forward", "r1-rollback", "r1-reconcile")
TASK_COMPUTED = {"arn", "arn_without_revision", "enable_fault_injection", "id", "revision"}
OUTPUT_COMPUTED = {"task_definition_arn", "task_definition_revision"}


class Refusal(ValueError):
    """Messages must be static and must not contain input values or keys."""


def require(ok, reason):
    if not ok:
        raise Refusal(reason)


def unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise Refusal("duplicate JSON key")
    return obj


def decode(payload):
    return json.loads(payload, object_pairs_hook=unique_object,
                      parse_constant=lambda _: require(False, "invalid JSON number"))


def canonical(obj):
    # Compare JSON types too: Python considers True == 1.
    return json.dumps(obj, sort_keys=True, allow_nan=False, separators=(",", ":"))


def equal(left, right):
    return canonical(left) == canonical(right)


def one_container(task):
    containers = decode(task["container_definitions"])
    require(isinstance(containers, list) and len(containers) == 1, "expected one worker container")
    return containers[0]


def set_image(task, image):
    container = one_container(task)
    container["image"] = image
    task["container_definitions"] = canonical([container])


def root_values(view, address):
    return next(row["values"] for row in view["root_module"]["resources"] if row["address"] == address)


def true_paths(obj, prefix=()):
    if obj is True:
        return {prefix}
    if isinstance(obj, dict):
        return {p for k, v in obj.items() for p in true_paths(v, (*prefix, k))}
    if isinstance(obj, list):
        return {p for i, v in enumerate(obj) for p in true_paths(v, (*prefix, i))}
    require(obj is False, "invalid unknown mask in reference")
    return set()


def verify_task_transition(task, image_ok):
    before, after = task["before"], task["after"]
    old = one_container(before)
    new = one_container(after)
    old_image, new_image = old.pop("image"), new.pop("image")
    require(image_ok(old_image) and image_ok(new_image) and old_image != new_image, "reference image pins are invalid")
    for field in ("systemControls", "volumesFrom"):
        # Describe persists these empty defaults; jsonencode omits them. Never ignore a nonempty list.
        for side in (old, new):
            if side.get(field) == []:
                side.pop(field)
    require(equal(old, new), "reference container change is not image-only")
    for key in ("environment", "secrets"):
        names = [item["name"] for item in old[key]]
        require(len(names) == len(set(names)) and "META_SEND_GUARD" not in names,
                "reference has duplicate names or the send guard is configured")
    keys = {"container_definitions"} | TASK_COMPUTED
    spec_before = {k: v for k, v in before.items() if k not in keys}
    for field in ("ipc_mode", "pid_mode"):
        if spec_before.get(field) == "" and field in after and after[field] is None:
            spec_before[field] = None
    require(before["skip_destroy"] is True and before["enable_fault_injection"] is False
            and not TASK_COMPUTED.intersection(after)
            and equal(spec_before, {k: v for k, v in after.items() if k != "container_definitions"}),
            "reference task change is not image-only")
    return old_image, new_image


def expected_plan(reference, mode, revision, task_addr, service_addr, worker_addresses, image_ok):
    """Derive the reverse transitions from the forward evidence, never from the plan under review."""
    require(all(reference[k] is v for k, v in {"complete": False, "applyable": True, "errored": False}.items())
            and reference["format_version"] == "1.2" and not reference.get("resource_drift")
            and not {"deferred_changes", "action_invocations"}.intersection(reference), "unsafe reference graph")
    rows = {row["address"]: row for row in reference["resource_changes"]}
    require(len(rows) == len(reference["resource_changes"]) and worker_addresses <= rows.keys(), "wrong reference resource set")
    for addr, row in rows.items():
        c = row["change"]
        actions = {task_addr: ["delete", "create"], service_addr: ["update"]}.get(addr, ["no-op"])
        require(row["mode"] == "managed" and c["actions"] == actions
                and not {"previous_address", "deposed"}.intersection(row)
                and not {"importing", "generated_config"}.intersection(c), "unexpected reference action")
        if actions == ["no-op"]:
            require(equal(c["before"], c["after"]) and not true_paths(c["after_unknown"]), "unexpected reference no-op")
    task_row, service_row = rows[task_addr], rows[service_addr]
    task, svc = task_row["change"], service_row["change"]
    require(task_row["action_reason"] == "replace_because_cannot_update" and task["replace_paths"] == [["container_definitions"]]
            and true_paths(task["after_unknown"]) == {(k,) for k in TASK_COMPUTED}, "wrong reference replacement")
    old_image, new_image = verify_task_transition(task, image_ok)
    prior = reference["prior_state"]["values"]
    planned = reference["planned_values"]
    for address, change in ((task_addr, task), (service_addr, svc)):
        require(equal(root_values(prior, address), change["before"])
                and equal(root_values(planned, address), change["after"]), "inconsistent reference state views")
    old_arn = task["before"]["arn"]
    old_revision = task["before"]["revision"]
    family = task["before"]["arn_without_revision"]
    require(type(old_revision) is int and old_revision > 0 and old_arn == f"{family}:{old_revision}"
            and svc["before"]["task_definition"] == old_arn
            and type(svc["before"]["desired_count"]) is int and svc["before"]["desired_count"] == 1
            and true_paths(svc["after_unknown"]) == {("task_definition",)}
            and equal(svc["after"], {k: v for k, v in svc["before"].items() if k != "task_definition"}),
            "reference service change is not revision-only at desired one")
    outputs = reference["output_changes"]
    for name, change in outputs.items():
        if name != "worker_service":
            require(change["actions"] == ["no-op"] and change["after_unknown"] is False
                    and equal(change["before"], change["after"]), "unexpected reference output")
    out = outputs["worker_service"]
    out_prior = prior["outputs"]["worker_service"]
    require(out["actions"] == ["update"] and true_paths(out["after_unknown"]) == {(k,) for k in OUTPUT_COMPUTED}
            and equal(out_prior["value"], out["before"]) and out["before"]["image"] == old_image
            and out["before"]["task_definition_arn"] == old_arn and out["before"]["task_definition_revision"] == old_revision
            and equal(out["after"], dict({k: v for k, v in out["before"].items() if k not in OUTPUT_COMPUTED}, image=new_image))
            and reference["variables"]["worker_image"]["value"] == new_image,
            "reference worker output or image variable does not bind the transition")
    if mode == "r1-forward":
        return reference

    require(revision > old_revision, "candidate revision must be newer than the recovered revision")
    candidate_arn = f"{family}:{revision}"
    set_image(task["before"], new_image)
    task["before"].update(arn=candidate_arn, revision=revision)
    root_values(prior, task_addr).update(task["before"])
    set_image(task["after"], old_image)
    root_values(planned, task_addr).update(task["after"])
    reference["variables"]["worker_image"]["value"] = old_image
    out["before"].update(image=new_image, task_definition_arn=candidate_arn, task_definition_revision=revision)
    out_prior["value"].update(out["before"])
    out["after"]["image"] = old_image
    if mode == "r1-rollback":
        svc["before"]["task_definition"] = candidate_arn
        root_values(prior, service_addr)["task_definition"] = candidate_arn
    else:
        drift = deepcopy(service_row)
        drift["change"].update(before=dict(svc["before"], task_definition=candidate_arn),
                               after=deepcopy(svc["before"]), after_unknown={},
                               after_sensitive=deepcopy(svc["before_sensitive"]))
        reference["resource_drift"] = [drift]
    return reference


def normalize(plan, task_addr):
    # Timestamp is provenance, not execution state. Terraform's relevant paths are a set.
    require(re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z", plan.pop("timestamp")), "invalid timestamp")
    for section in ("resource_changes", "relevant_attributes"):
        if section in plan:
            plan[section].sort(key=canonical)
    # Optional empty drift list is equivalent to omitted, never to any drift entry.
    if plan.get("resource_drift") == []:
        del plan["resource_drift"]
    task = next(row["change"] for row in plan["resource_changes"] if row["address"] == task_addr)
    for state in (task["before"], task["after"], root_values(plan["prior_state"]["values"], task_addr),
                  root_values(plan["planned_values"], task_addr)):
        state["container_definitions"] = canonical([one_container(state)])
    return plan


def review(args, standard, task_addr, service_addr, worker_addresses, image_ok):
    summary = {"mode": args.mode, "verdict": "FAIL"}
    try:
        reference_bytes = Path(args.r1_reference).read_bytes()
        require(sha256(reference_bytes).hexdigest() == args.r1_reference_sha256, "reference SHA-256 does not match")
        expected = expected_plan(decode(reference_bytes), args.mode, args.r1_candidate_revision,
                                 task_addr, service_addr, worker_addresses, image_ok)
        plan_bytes = Path(args.plan_json).read_bytes()
        plan = decode(plan_bytes)
        require(equal(normalize(deepcopy(plan), task_addr), normalize(expected, task_addr)),
                "plan differs from the reviewed R1 transition")
        # Keep the ordinary account, policy and worker spec checks. Never expose their
        # raw output: diagnostics can carry values from private plan JSON.
        with redirect_stdout(StringIO()), redirect_stderr(StringIO()):
            standard_args = type(args)(**vars(args))
            standard_args.mode = "update"
            standard_args.expect_desired = 1
            code = standard(standard_args, plan, r1=True)
        require(code == 0, "standard worker or foundation checks failed")
        require(Path(args.plan_json).read_bytes() == plan_bytes, "plan changed during review")
        summary.update(verdict="PASS", plan_json_sha256=sha256(plan_bytes).hexdigest(),
                       reference_sha256=args.r1_reference_sha256)
    except Refusal as exc:
        print(f"PROBLEM: {exc}", file=sys.stderr)
    except (AttributeError, KeyError, OSError, StopIteration, TypeError, ValueError, RecursionError):
        print("PROBLEM: unreadable or malformed R1 plan or reference", file=sys.stderr)
    print(json.dumps(summary, sort_keys=True))
    return 0 if summary["verdict"] == "PASS" else 1
