#!/usr/bin/env python3
"""Offline R1 controls; synthetic data, not a saved state or plan export."""

import hashlib
import json
from copy import deepcopy
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from test_review_worker_plan import ACCOUNT, IMAGE, REGION, SCRIPT, SERVICE, TD, worker_plan

CANDIDATE = IMAGE[:-40] + "1" * 40
FAMILY = f"arn:aws:ecs:{REGION}:{ACCOUNT}:task-definition/sb12-worker"
OLD_ARN, NEW_ARN = f"{FAMILY}:7", f"{FAMILY}:8"


def changes(plan, address):
    return next(row for row in plan["resource_changes"] if row["address"] == address)["change"]


def values(plan, address, side="prior"):
    module = (plan["prior_state"]["values"] if side == "prior" else plan["planned_values"])["root_module"]
    return next(row for row in module["resources"] if row["address"] == address)["values"]


def with_image(serialized, image):
    containers = json.loads(serialized)
    containers[0]["image"] = image
    return json.dumps(containers)


def fixture(mode="r1-forward"):
    forward = mode == "r1-forward"
    reconcile = mode == "r1-reconcile"
    prior_image, target_image = (IMAGE, CANDIDATE) if forward else (CANDIDATE, IMAGE)
    tracked = OLD_ARN if forward else NEW_ARN
    current = OLD_ARN if reconcile else tracked
    revision = 7 if forward else 8
    plan = worker_plan("update")
    plan.update(complete=False, errored=False, timestamp="2026-01-01T00:00:00Z",
                variables={"worker_image": {"value": target_image}, "worker_desired_count": {"value": 1}})
    td, svc = changes(plan, TD), changes(plan, SERVICE)
    td["before"] = dict(td["after"], arn=tracked, arn_without_revision=FAMILY,
                        revision=revision, id="sb12-worker", enable_fault_injection=False, ipc_mode="", pid_mode="")
    td["after"].update(ipc_mode=None, pid_mode=None)
    td["after_unknown"] = dict.fromkeys(("arn", "arn_without_revision", "revision", "id", "enable_fault_injection"), True)
    td["replace_paths"] = [["container_definitions"]]
    td["before"]["container_definitions"] = with_image(td["before"]["container_definitions"], prior_image)
    container = json.loads(td["before"]["container_definitions"])
    container[0].update(systemControls=[], volumesFrom=[])
    td["before"]["container_definitions"] = json.dumps(container)
    td["after"]["container_definitions"] = with_image(td["after"]["container_definitions"], target_image)
    svc["before"] = dict(svc["after"], task_definition=current)
    svc["after_unknown"] = {"task_definition": True}
    for row in plan["resource_changes"]:
        c = row["change"]
        c.update(before_sensitive={}, after_sensitive={})
        if row["address"] not in (TD, SERVICE):
            c.update(actions=["no-op"], before=deepcopy(c["after"]))
    out_before = {"task_definition_revision": revision, "task_definition_arn": tracked, "image": prior_image,
                  "desired_count": 1}
    plan["output_changes"] = {
        "worker_service": {"actions": ["update"], "before": out_before,
                           "after": {"image": target_image, "desired_count": 1},
                           "after_unknown": {"task_definition_arn": True, "task_definition_revision": True},
                           "before_sensitive": False, "after_sensitive": False},
        "vpc_id": {"actions": ["no-op"], "before": "vpc-fake", "after": "vpc-fake", "after_unknown": False,
                   "before_sensitive": False, "after_sensitive": False},
    }
    prior = plan["prior_state"]["values"]
    prior["outputs"] = {"worker_service": {"value": deepcopy(out_before), "sensitive": False}}
    planned = plan["planned_values"] = {"root_module": {"resources": []}, "outputs": {"worker_service": {"sensitive": False}}}
    for row in plan["resource_changes"]:
        for view, side in ((prior, "before"), (planned, "after")):
            view["root_module"]["resources"].append({"address": row["address"], "values": deepcopy(row["change"][side])})
    if reconcile:
        row = deepcopy(next(r for r in plan["resource_changes"] if r["address"] == SERVICE))
        row["change"].update(actions=["update"], before=dict(svc["before"], task_definition=tracked),
                             after=deepcopy(svc["before"]), after_unknown={})
        plan["resource_drift"] = [row]
    return plan


class WorkerR1Test(unittest.TestCase):
    def run_gate(self, plan, mode="r1-forward", *, reference=None, digest=None, revision=None, extra=()):
        with tempfile.TemporaryDirectory() as temp:
            path, ref = Path(temp) / "fresh.json", Path(temp) / "reference.json"
            path.write_text(json.dumps(plan))
            ref.write_text(json.dumps(fixture() if reference is None else reference))
            args = [sys.executable, SCRIPT, str(path), "--mode", mode]
            if mode.startswith("r1-"):
                args += ["--r1-reference", str(ref), "--r1-reference-sha256",
                         digest or hashlib.sha256(ref.read_bytes()).hexdigest()]
            if revision is not None:
                args += ["--r1-candidate-revision", str(revision)]
            return subprocess.run(args + list(extra), capture_output=True, text=True)

    def assert_verdict(self, result, status, reason=""):
        self.assertEqual(result.returncode, status, result.stderr)
        if reason:
            self.assertIn(reason, result.stderr)
        self.assertEqual(json.loads(result.stdout)["verdict"], {0: "PASS", 1: "FAIL"}[status])

    def test_incomplete_forward_only_in_opted_in_mode(self):
        plan = fixture()
        self.assert_verdict(self.run_gate(plan, "update"), 1, "incomplete")
        plan["timestamp"] = "2026-01-01T00:01:00Z"
        result = self.run_gate(plan)
        self.assert_verdict(result, 0)
        self.assertEqual(json.loads(result.stdout)["plan_json_sha256"],
                         hashlib.sha256(json.dumps(plan).encode()).hexdigest())

    def test_legacy_update_accepts_existing_option_abbreviation(self):
        plan = fixture()
        plan["complete"] = True
        self.assert_verdict(self.run_gate(plan, "update", extra=("--expect-d", "1")), 0)

    def test_rollback_and_reconcile_are_separate(self):
        for mode in ("r1-rollback", "r1-reconcile"):
            with self.subTest(mode=mode):
                self.assert_verdict(self.run_gate(fixture(mode), mode, revision=8), 0)
                self.assert_verdict(self.run_gate(fixture(), mode, revision=8), 1, "differs")
                self.assert_verdict(self.run_gate(fixture(mode), mode, revision=9), 1, "differs")
        self.assert_verdict(self.run_gate(fixture("r1-reconcile"), "r1-rollback", revision=8), 1, "differs")
        self.assert_verdict(self.run_gate(fixture("r1-rollback"), "r1-reconcile", revision=8), 1, "differs")

    def test_reference_hash_mismatch(self):
        self.assert_verdict(self.run_gate(fixture(), digest="0" * 64), 1, "reference SHA-256")

    def test_reference_is_not_a_blanket_waiver(self):
        plan = fixture()
        changes(plan, TD)["after"]["skip_destroy"] = False
        self.assert_verdict(self.run_gate(plan, reference=plan), 1, "reference task change is not image-only")

    def test_base_gate_still_runs_without_echoing_private_values(self):
        plan = fixture()
        marker = "unapproved-fixture-account"
        prior = values(plan, "data.aws_caller_identity.current")
        prior["account_id"] = marker
        result = self.run_gate(plan, reference=plan)
        self.assert_verdict(result, 1, "standard worker or foundation checks failed")
        self.assertNotIn(marker, result.stdout + result.stderr)

    def test_unsafe_flag_combinations_are_usage_errors(self):
        for mode, revision, extra in (("r1-rollback", None, ()), ("r1-forward", 8, ()),
                                      ("r1-forward", None, ("--expect-desired", "0")),
                                      ("update", 8, ())):
            with self.subTest(mode=mode, revision=revision, extra=extra):
                self.assertEqual(self.run_gate(fixture(), mode, revision=revision, extra=extra).returncode, 2)

    def test_exact_plan_checks(self):
        def container_edit(plan, side, **fields):
            td = changes(plan, TD)
            settings = json.loads(td[side]["container_definitions"])
            settings[0].update(fields)
            td[side]["container_definitions"] = json.dumps(settings)

        edits = {
            "errored": lambda p: p.update(errored=True),
            "unapplyable": lambda p: p.update(applyable=False),
            "missing complete": lambda p: p.pop("complete"),
            "complete graph not requested": lambda p: p.update(complete=True),
            "missing monitor": lambda p: p["resource_changes"].pop(2),
            "duplicate address": lambda p: p["resource_changes"].append(p["resource_changes"][0]),
            "data read": lambda p: p["resource_changes"].append({"mode": "data", "address": "data.test.x", "change": {"actions": ["read"]}}),
            "extra noop": lambda p: p["resource_changes"].append(dict(p["resource_changes"][-1], address="aws_vpc.extra")),
            "unknown top-level change": lambda p: p.update(deferred_changes=[{}]),
            "task forced replace": lambda p: changes(p, TD).update(replace_paths=[["volume"]]),
            "task before tag": lambda p: changes(p, TD)["before"]["tags"].update(Name="sb12-other"),
            "env before": lambda p: container_edit(p, "before", environment=[{"name": "META_SEND_GUARD", "value": "true"}]),
            "device after": lambda p: container_edit(p, "after", linuxParameters={"devices": [{}]}),
            "health after": lambda p: container_edit(p, "after", healthCheck={"command": ["CMD", "false"]}),
            "secret after": lambda p: container_edit(p, "after", secrets=[]),
            "wrong image": lambda p: container_edit(p, "after", image=IMAGE),
            "service before count": lambda p: changes(p, SERVICE)["before"].update(desired_count=0),
            "known revision inconsistent": lambda p: changes(p, SERVICE)["after"].update(task_definition=OLD_ARN),
            "dependency no-op value": lambda p: changes(p, "aws_vpc.main")["before"].update(region="other"),
            "prior task drift": lambda p: values(p, TD)["tags"].update(Name="sb12-other"),
            "planned task mutation": lambda p: values(p, TD, "planned").update(skip_destroy=False),
            "output unknown": lambda p: p["output_changes"]["worker_service"].update(after_unknown=True),
            "output before": lambda p: p["output_changes"]["worker_service"]["before"].update(image=CANDIDATE),
            "output no-op after": lambda p: p["output_changes"]["vpc_id"].update(after="vpc-other"),
            "missing output": lambda p: p["output_changes"].pop("vpc_id"),
            "wrong pin": lambda p: p["variables"]["worker_image"].update(value=IMAGE),
            "unexpected baseline drift": lambda p: p.update(resource_drift=[p["resource_changes"][0]]),
        }
        for name, edit in edits.items():
            with self.subTest(name=name):
                plan = fixture()
                edit(plan)
                self.assert_verdict(self.run_gate(plan), 1, "differs")

    def test_reconcile_does_not_allow_other_drift(self):
        for address, settings in ((SERVICE, {"desired_count": 0}), (TD, {"skip_destroy": False})):
            with self.subTest(address=address):
                plan = fixture("r1-reconcile")
                if address == SERVICE:
                    plan["resource_drift"][0]["change"]["after"].update(settings)
                else:
                    plan["resource_drift"].append({"address": address, "change": {"actions": ["update"], "after": settings}})
                self.assert_verdict(self.run_gate(plan, "r1-reconcile", revision=8), 1, "differs")


if __name__ == "__main__":
    unittest.main(verbosity=2)
