#!/usr/bin/env python3
"""
GB Viaggi operational template batch — submission script.
Run ONCE with a valid Meta system user token in /tmp/meta_token.txt

Usage:
    echo "EAAV..." > /tmp/meta_token.txt
    python3 planning/templates/submit_gbviaggi_batch2.py

Payloads are already validated through @repo/whatsapp template-validator.
Safe to re-run only if templates were rejected (Meta rejects duplicate
approved (name, language) pairs — it will 400 if already APPROVED).
"""
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

TOKEN_FILE = Path("/tmp/meta_token.txt")
WABA_ID = "1265675975158561"
API_VERSION = "v25.0"
BASE_URL = f"https://graph.facebook.com/{API_VERSION}/{WABA_ID}/message_templates"

TEMPLATES = [
    "booking_request_received.it.json",
    "booking_request_received.en_US.json",
    "bank_transfer_reminder.it.json",
    "bank_transfer_reminder.en_US.json",
    "quote_by_phone.it.json",
    "quote_by_phone.en_US.json",
    "payment_received.it.json",
    "payment_received.en_US.json",
    "invoice_issued.it.json",
    "invoice_issued.en_US.json",
]

def load_token() -> str:
    if not TOKEN_FILE.exists():
        print(f"ERROR: {TOKEN_FILE} not found. Write your Meta token there first.")
        sys.exit(1)
    token = TOKEN_FILE.read_text().strip()
    if not token.startswith("EAA"):
        print(f"ERROR: token doesn't look like a Meta token (expected EAA...): {token[:20]}")
        sys.exit(1)
    return token


def submit(payload: dict, token: str) -> dict:
    req = urllib.request.Request(
        BASE_URL,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        data=json.dumps(payload).encode("utf-8"),
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return {"ok": True, "response": json.loads(r.read())}
    except urllib.error.HTTPError as e:
        body = json.loads(e.read().decode())
        err = body.get("error", {})
        return {
            "ok": False,
            "http_code": e.code,
            "code": err.get("code"),
            "subcode": err.get("error_subcode"),
            "user_msg": err.get("error_user_msg"),
            "message": err.get("message"),
            "details": err.get("error_data", {}).get("details"),
        }


def main():
    token = load_token()
    here = Path(__file__).parent

    log = []
    ok_count = 0
    err_count = 0

    for fname in TEMPLATES:
        fpath = here / fname
        if not fpath.exists():
            print(f"  SKIP  {fname} — file not found")
            continue

        payload = json.loads(fpath.read_text(encoding="utf-8"))
        name = payload["name"]
        lang = payload["language"]

        result = submit(payload, token)

        if result["ok"]:
            resp = result["response"]
            status = resp.get("status", "?")
            id_ = resp.get("id", "?")
            ok_count += 1
            print(f"  OK    {name} [{lang}]  id={id_}  status={status}")
            log.append({
                "file": fname,
                "name": name,
                "language": lang,
                "status_code": 200,
                "response": resp,
            })
        else:
            err_count += 1
            print(
                f"  ERR   {name} [{lang}]  "
                f"http={result['http_code']}  code={result['code']}  "
                f"subcode={result['subcode']}  msg={result['user_msg'] or result['message']}"
            )
            if result.get("details"):
                print(f"        details: {result['details']}")
            log.append({
                "file": fname,
                "name": name,
                "language": lang,
                "status_code": result["http_code"],
                "error": result,
            })

        time.sleep(0.5)  # gentle pacing

    # Update submission log
    log_path = here / "submission-log-batch2.json"
    log_path.write_text(
        json.dumps({"submitted": ok_count, "errored": err_count, "entries": log}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    print(f"\nDone. {ok_count} submitted, {err_count} errors. Log: {log_path}")


if __name__ == "__main__":
    main()
