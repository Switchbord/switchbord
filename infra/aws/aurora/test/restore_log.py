#!/usr/bin/env python3
"""Count and classify the failed TOC entries in a pg_restore log (BORD-1107 harness). Stdlib only.

usage: restore_log.py PG_RESTORE_STDERR TOC_LIST [--json OUT]

pg_restore prints "from TOC entry <id>; ..." before each failed statement. One TOC entry can fail more
than once, and under --jobs the final "errors ignored on restore" counter can double-count, so the
failures are counted as distinct TOC ids (the method used for the 2026-11-16 rehearsal report).
Exit status: 0 when no TOC entry failed, 1 when at least one did (the R1 runbook expects 0), 2 on bad usage.
"""
import json
import re
import sys

# (class, test(entry description, error text)). Order matters: the first match wins.
CLASSES = (
    ("auth_function_missing", lambda d, e: re.search(r"function auth\.(uid|role|jwt|email)\(\) does not exist", e)),
    ("default_privileges_denied", lambda d, e: "permission denied to change default privileges" in e),
    ("vault_object_missing", lambda d, e: re.search(r"(relation|function) \"?vault\.", e)),
    ("pg_catalog_grant_denied", lambda d, e: d.startswith("ACL pg_catalog ") and "permission denied" in e),
    # Simulator only: a trusted extension's objects belong to the bootstrap superuser, so the master
    # cannot GRANT on them (the 2026-11-16 Aurora restore had no such failure).
    ("extension_object_grant_denied", lambda d, e: d.startswith("ACL extensions ") and "permission denied for function" in e),
    ("event_trigger_denied", lambda d, e: "permission denied to create event trigger" in e),
    ("extension_denied", lambda d, e: "permission denied to create extension" in e),
)
FROM_ENTRY = re.compile(r"^pg_restore: from TOC entry (\d+); \d+ \d+ (.*)$")
ERROR = re.compile(r"^pg_restore: error: (?:could not execute query: )?(.*)$")
IGNORED = re.compile(r"errors ignored on restore: (\d+)")
TOC_LINE = re.compile(r"^\s*;?\s*(\d+); \d+ \d+ (.*)$")
TYPES = ("DEFAULT ACL", "EVENT TRIGGER", "TABLE DATA", "FK CONSTRAINT", "POLICY", "ACL", "COMMENT", "EXTENSION",
         "FUNCTION", "TABLE", "SCHEMA", "INDEX", "TRIGGER", "VIEW", "SEQUENCE", "CONSTRAINT", "TYPE", "PUBLICATION")


def toc_type(desc):
    for t in TYPES:
        if desc.startswith(t + " ") or desc == t:
            return t
    return desc.split(" ")[0]


def main(argv):
    if len(argv) not in (2, 4) or (len(argv) == 4 and argv[2] != "--json"):
        sys.stderr.write(__doc__ or "")
        return 2
    log_path, toc_path = argv[0], argv[1]
    toc = {}
    with open(toc_path, encoding="utf-8") as fh:
        for line in fh:
            m = TOC_LINE.match(line.rstrip("\n"))
            if m:
                toc[m.group(1)] = m.group(2)
    failed = {}
    current = None
    ignored = None
    other_errors = []
    with open(log_path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.rstrip("\n")
            m = FROM_ENTRY.match(line)
            if m:
                current = (m.group(1), m.group(2))
                continue
            m = ERROR.match(line)
            if m:
                msg = m.group(1)
                if current is None:
                    other_errors.append(msg)
                    continue
                toc_id, desc = current
                entry = failed.setdefault(toc_id, {"toc_id": toc_id, "entry": toc.get(toc_id, desc),
                                                   "type": toc_type(toc.get(toc_id, desc)), "errors": []})
                entry["errors"].append(msg)
                current = None
                continue
            m = IGNORED.search(line)
            if m:
                ignored = int(m.group(1))
    by_class, by_type = {}, {}
    for entry in failed.values():
        text = " ".join(entry["errors"])
        entry["class"] = next((name for name, test in CLASSES if test(entry["entry"], text)), "other")
        by_class[entry["class"]] = by_class.get(entry["class"], 0) + 1
        by_type[entry["type"]] = by_type.get(entry["type"], 0) + 1
    summary = {
        "failed_toc_entries": len(failed),
        "by_class": dict(sorted(by_class.items())),
        "by_type": dict(sorted(by_type.items())),
        "errors_ignored_counter": ignored,
        "errors_without_toc_entry": other_errors,
        "entries": sorted(failed.values(), key=lambda e: int(e["toc_id"])),
    }
    if len(argv) == 4:
        with open(argv[3], "w", encoding="utf-8") as fh:
            json.dump(summary, fh, indent=2)
    print(f"failed TOC entries: {len(failed)}; by type {summary['by_type']}; by class {summary['by_class']}; "
          f"pg_restore counter: {ignored}; errors outside a TOC entry: {len(other_errors)}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
