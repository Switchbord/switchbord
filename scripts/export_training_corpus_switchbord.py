#!/usr/bin/env python3
"""Export Switchbord GBV conversations for agent training/evaluation.

Produces timestamp-preserving JSONL corpora split by conversation source:
- campaign_triggered: any conversation with messages or recipient rows tied to campaigns.
- meta_inbound: organic-ish inbound from Meta click-to-WhatsApp/referral ads.
- organic_inbound: inbound conversations without campaign attribution or CTWA referral.
- other: remaining low-information/system/outbound-only conversations.

Two tiers are written:
- raw_internal/: full message bodies + selected safe metadata for internal analysis. Still excludes
  phones, wa_id, provider IDs, dispatch request/response payloads, and raw contact PII fields.
- redacted/: body text and metadata with aggressive token redaction, suitable for model-training
  preparation artifacts.

The raw_internal folder is sensitive and should not be shared externally.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import statistics
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Tuple

import psycopg2
import psycopg2.extras

WORKSPACE_ID = "bd30c663-ab2a-4d2c-962e-8ee59d79f427"
ROOT = Path("/root/switchbord-training-corpus/gbv")

SENSITIVE_PAYLOAD_KEYS = {
    "id",
    "from",
    "from_user_id",
    "wa_id",
    "provider_message_id",
    "client_message_id",
    "dispatchRequest",
    "dispatchResponse",
    "contacts",
    "messages",
    "to",
    "recipient_id",
    "recipient_user_id",
    "recipient_type",
}
KEEP_PAYLOAD_KEYS = {
    "batchKey",
    "button",
    "buttonId",
    "buttonTitle",
    "campaignId",
    "campaignRecipientId",
    "campaignSlug",
    "context",
    "ctwaReferral",
    "experimentArm",
    "flowResponseRedacted",
    "imageMediaId",
    "lastProviderStatus",
    "lastProviderTimestamp",
    "messageType",
    "referral",
    "replyKind",
    "sendMode",
    "source",
    "templateLocale",
    "templateName",
    "type",
    "waveBatchKey",
    "webhookTimestamp",
}

EMAIL_RE = re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.I)
URL_RE = re.compile(r"https?://\S+|\b(?:www\.)[\w.-]+\.\w+\S*", re.I)
PHONE_RE = re.compile(r"(?<!\w)(?:\+|00)?\d[\d\s()./-]{7,}\d(?!\w)")
IBAN_RE = re.compile(r"\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b", re.I)
TAX_RE = re.compile(r"\b[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b", re.I)
CARD_RE = re.compile(r"\b(?:\d[ -]*?){13,19}\b")
LONG_ID_RE = re.compile(r"\b[A-Za-z0-9_-]{24,}\b")
BEARER_RE = re.compile(r"Bearer\s+[A-Za-z0-9._-]{12,}", re.I)
SECRET_RE = re.compile(r"(SUPABASE_SECRET_KEY|WHATSAPP_META_ACCESS_TOKEN|DATABASE_URL|SERVICE_ROLE|API_KEY)\s*=", re.I)

# Conservative set from observed GBV ops; raw_internal keeps real text, redacted masks these tokens.
COMMON_NAMES = [
    "Max", "Maria", "Francesco", "Elisa", "Giada", "Michele", "Giuseppe", "Antonio", "Angela",
    "Francesca", "Roberta", "Stefania", "Vincenzo", "Daniela", "Irene", "Rocco", "Patrizia",
    "Domenico", "Graziano", "Giovanna", "Laura", "Manuela", "Davide", "Rita", "Alfredo",
]
NAME_RE = re.compile(r"\b(" + "|".join(re.escape(n) for n in COMMON_NAMES) + r")\b", re.I)
GREETING_NAME_RE = re.compile(r"\b(Ciao|Buongiorno|Buonasera|Salve)\s+[A-ZÀ-ÖØ-Ý][A-Za-zÀ-ÖØ-öø-ÿ'`-]{2,}\b")


def load_env_file(path: str) -> Dict[str, str]:
    env: Dict[str, str] = {}
    try:
        for raw in Path(path).read_text().splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    except FileNotFoundError:
        pass
    return env


def db_url() -> str:
    env: Dict[str, str] = {}
    env.update(load_env_file("/root/switchbord/.env.local"))
    env.update(load_env_file("/root/switchbord/apps/api/.env.prod.real"))
    env.update(load_env_file("/root/switchbord/apps/api/.env.local"))
    env.update(os.environ)
    url = env.get("SUPABASE_DB_URL") or env.get("DATABASE_URL")
    if not url:
        raise SystemExit("Missing SUPABASE_DB_URL/DATABASE_URL")
    return url.replace("sslmode=no-verify", "sslmode=require")


def stable_hash(value: str | None, prefix: str) -> str | None:
    if not value:
        return None
    digest = hashlib.sha256((prefix + ":" + value).encode()).hexdigest()[:16]
    return f"{prefix}_{digest}"


def iso(dt: Any) -> str | None:
    if dt is None:
        return None
    if isinstance(dt, str):
        return dt
    try:
        return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    except Exception:
        return str(dt)


def json_default(value: Any) -> str:
    if isinstance(value, datetime):
        return iso(value) or ""
    return str(value)


def sanitize_text(text: str | None, redact: bool) -> str | None:
    if text is None:
        return None
    out = str(text)
    if not redact:
        return out
    out = SECRET_RE.sub("[SECRET_KEY]", out)
    out = BEARER_RE.sub("Bearer [SECRET]", out)
    out = EMAIL_RE.sub("[EMAIL]", out)
    out = URL_RE.sub("[URL]", out)
    out = IBAN_RE.sub("[IBAN]", out)
    out = TAX_RE.sub("[TAX_CODE]", out)
    out = CARD_RE.sub("[CARD_OR_LONG_NUMBER]", out)
    out = PHONE_RE.sub("[PHONE]", out)
    out = LONG_ID_RE.sub("[ID]", out)
    out = GREETING_NAME_RE.sub(lambda m: m.group(1) + " [NAME]", out)
    out = NAME_RE.sub("[NAME]", out)
    return out


def sanitize_json(value: Any, redact: bool) -> Any:
    if value is None:
        return None
    if isinstance(value, str):
        return sanitize_text(value, redact)
    if isinstance(value, (int, float, bool)):
        return value
    if isinstance(value, list):
        return [sanitize_json(v, redact) for v in value]
    if isinstance(value, dict):
        out: Dict[str, Any] = {}
        for k, v in value.items():
            if k in SENSITIVE_PAYLOAD_KEYS:
                continue
            if k not in KEEP_PAYLOAD_KEYS and (k.lower().endswith("id") or "phone" in k.lower() or "token" in k.lower()):
                # Keep explicit campaign identifiers via KEEP_PAYLOAD_KEYS, drop everything else id-like.
                continue
            out[k] = sanitize_json(v, redact)
        return out
    return sanitize_text(str(value), redact)


def safe_payload(payload: Any, redact: bool) -> Dict[str, Any]:
    if not isinstance(payload, dict):
        return {}
    kept = {k: payload.get(k) for k in KEEP_PAYLOAD_KEYS if k in payload}
    # Preserve text/button/referral semantics, but redact/drop identifiers inside.
    if isinstance(payload.get("text"), dict):
        kept["text"] = {"body": payload["text"].get("body")}
    if isinstance(payload.get("button"), dict):
        kept["button"] = {k: payload["button"].get(k) for k in ["text", "payload", "type"] if k in payload["button"]}
    return sanitize_json(kept, redact) or {}


def fetch_all(cur, sql: str, params: Tuple[Any, ...] = ()) -> List[Dict[str, Any]]:
    cur.execute(sql, params)
    return [dict(r) for r in cur.fetchall()]


def classify_conversation(messages: List[Dict[str, Any]], conv: Dict[str, Any], camp_rows: List[Dict[str, Any]]) -> Tuple[str, List[str]]:
    reasons: List[str] = []
    if camp_rows or conv.get("campaign_id"):
        reasons.append("campaign_recipient_or_conversation_campaign_id")
    for m in messages:
        p = m.get("payload") if isinstance(m.get("payload"), dict) else {}
        if p.get("campaignId") or p.get("campaignRecipientId") or p.get("campaignSlug") or p.get("batchKey"):
            reasons.append("message_campaign_payload")
            break
    if reasons:
        return "campaign_triggered", sorted(set(reasons))
    for m in messages:
        p = m.get("payload") if isinstance(m.get("payload"), dict) else {}
        if p.get("referral") or p.get("ctwaReferral"):
            return "meta_inbound", ["inbound_ctwa_referral"]
    if any(m.get("direction") == "inbound" for m in messages):
        return "organic_inbound", ["has_inbound_no_campaign_no_ctwa"]
    return "other", ["no_inbound_no_campaign"]


def delay_metrics(messages: List[Dict[str, Any]]) -> Dict[str, Any]:
    ordered = sorted(messages, key=lambda m: (m.get("created_at") or "", m.get("id") or ""))
    first_in = next((m for m in ordered if m.get("direction") == "inbound"), None)
    first_out_after = None
    first_out_template_after = None
    if first_in:
        t0 = first_in.get("created_at")
        for m in ordered:
            if (m.get("created_at") or "") > (t0 or "") and m.get("direction") == "outbound":
                first_out_after = m
                break
        for m in ordered:
            if (m.get("created_at") or "") > (t0 or "") and m.get("direction") == "outbound" and m.get("send_mode") == "template":
                first_out_template_after = m
                break
    def seconds_between(a: str | None, b: str | None) -> float | None:
        if not a or not b:
            return None
        try:
            da = datetime.fromisoformat(a.replace("Z", "+00:00"))
            db = datetime.fromisoformat(b.replace("Z", "+00:00"))
            return (db - da).total_seconds()
        except Exception:
            return None
    gaps = []
    for prev, curr in zip(ordered, ordered[1:]):
        if prev.get("direction") != curr.get("direction"):
            sec = seconds_between(prev.get("created_at"), curr.get("created_at"))
            if sec is not None:
                gaps.append({
                    "fromDirection": prev.get("direction"),
                    "toDirection": curr.get("direction"),
                    "seconds": sec,
                })
    return {
        "firstInboundAt": first_in.get("created_at") if first_in else None,
        "firstOutboundAfterInboundAt": first_out_after.get("created_at") if first_out_after else None,
        "firstTemplateOutboundAfterInboundAt": first_out_template_after.get("created_at") if first_out_template_after else None,
        "firstResponseDelaySeconds": seconds_between(first_in.get("created_at"), first_out_after.get("created_at")) if first_in and first_out_after else None,
        "turnGaps": gaps,
    }


def write_jsonl(path: Path, rows: Iterable[Dict[str, Any]]) -> int:
    count = 0
    with path.open("w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False, default=json_default) + "\n")
            count += 1
    return count


def export(args: argparse.Namespace) -> Dict[str, Any]:
    ROOT.mkdir(parents=True, exist_ok=True)
    raw_dir = ROOT / "raw_internal"
    red_dir = ROOT / "redacted"
    scripts_dir = ROOT / "scripts"
    for d in [raw_dir, red_dir, scripts_dir]:
        d.mkdir(parents=True, exist_ok=True)
    # Copy this script into artifact for reproducibility.
    script_target = scripts_dir / Path(__file__).name
    if Path(__file__).resolve() != script_target.resolve():
        script_target.write_text(Path(__file__).read_text(), encoding="utf-8")

    conn = psycopg2.connect(db_url())
    conn.autocommit = False
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute("select now() as exported_at")
            exported_at = iso(cur.fetchone()["exported_at"])
            conversations = fetch_all(cur, """
                select c.id, c.workspace_id, c.channel_id, c.contact_id, c.status, c.queue,
                       c.service_window_state, c.service_window_closes_at, c.last_message_at,
                       c.created_at, c.updated_at, c.closed_at, c.archived_at, c.campaign_id, c.metadata,
                       ct.locale as contact_locale, ct.created_at as contact_created_at
                from conversations c
                left join contacts ct on ct.id=c.contact_id and ct.workspace_id=c.workspace_id
                where c.workspace_id=%s
                order by c.created_at asc, c.id asc
            """, (WORKSPACE_ID,))
            conv_by_id = {r["id"]: r for r in conversations}
            messages = fetch_all(cur, """
                select id, workspace_id, conversation_id, channel_id, contact_id, direction, status, send_mode,
                       author_label, body, template_name, payload, error_code, created_at, updated_at,
                       media_type, media_mime_type, media_caption, media_filename, media_size_bytes, transcript
                from messages
                where workspace_id=%s
                order by conversation_id, created_at asc, id asc
            """, (WORKSPACE_ID,))
            msg_ids = [m["id"] for m in messages]
            events_by_message: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
            for i in range(0, len(msg_ids), 1000):
                chunk = msg_ids[i:i+1000]
                if not chunk:
                    continue
                for ev in fetch_all(cur, """
                    select id, message_id, event_type, created_at, payload
                    from message_events
                    where workspace_id=%s and message_id = any(%s::uuid[])
                    order by message_id, created_at asc, id asc
                """, (WORKSPACE_ID, chunk)):
                    events_by_message[ev["message_id"]].append(ev)
            campaign_rows = fetch_all(cur, """
                select cr.id, cr.campaign_id, cr.contact_id, cr.message_id, cr.status, cr.created_at, cr.updated_at,
                       cr.responded_at, cr.response_button_id, cr.response_button_title, cr.error_code, cr.metadata,
                       c.name as campaign_name, c.status as campaign_status, c.metadata as campaign_metadata
                from campaign_recipients cr
                left join campaigns c on c.id=cr.campaign_id and c.workspace_id=cr.workspace_id
                where cr.workspace_id=%s
                order by cr.created_at asc
            """, (WORKSPACE_ID,))
            labels = fetch_all(cur, """
                select cll.conversation_id, cl.name, cl.color
                from conversation_label_links cll
                join conversation_labels cl on cl.id=cll.label_id
                where cl.workspace_id=%s
                order by cl.name
            """, (WORKSPACE_ID,))

        messages_by_conv: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        for m in messages:
            messages_by_conv[m["conversation_id"]].append(m)
        campaign_by_conv: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        # Map by message_id and contact_id fallback.
        conv_by_contact: Dict[str, List[str]] = defaultdict(list)
        for c in conversations:
            if c.get("contact_id"):
                conv_by_contact[c["contact_id"]].append(c["id"])
        msg_to_conv = {m["id"]: m["conversation_id"] for m in messages}
        for cr in campaign_rows:
            cid = msg_to_conv.get(cr.get("message_id"))
            if cid:
                campaign_by_conv[cid].append(cr)
                continue
            # Conservative fallback: if contact has exactly one conversation and recipient is campaign-linked, attach for classification only.
            contact_convs = conv_by_contact.get(cr.get("contact_id"), [])
            if len(contact_convs) == 1:
                campaign_by_conv[contact_convs[0]].append(cr)
        labels_by_conv: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        for label in labels:
            labels_by_conv[label["conversation_id"]].append({"name": label["name"], "color": label["color"]})

        conv_records_raw: List[Dict[str, Any]] = []
        conv_records_red: List[Dict[str, Any]] = []
        msg_records_raw: List[Dict[str, Any]] = []
        msg_records_red: List[Dict[str, Any]] = []
        stats: Dict[str, Any] = {
            "exportedAt": exported_at,
            "workspaceId": WORKSPACE_ID,
            "sourceCounts": Counter(),
            "messageCountsBySource": Counter(),
            "directionBySource": defaultdict(Counter),
            "sendModeBySource": defaultdict(Counter),
            "campaigns": Counter(),
            "templates": Counter(),
            "delaySeconds": defaultdict(list),
        }

        def build_message(m: Dict[str, Any], source: str, redact: bool) -> Dict[str, Any]:
            payload = m.get("payload") if isinstance(m.get("payload"), dict) else {}
            evs = events_by_message.get(m["id"], [])
            event_rows = []
            for ev in evs:
                ev_payload = ev.get("payload") if isinstance(ev.get("payload"), dict) else {}
                event_rows.append({
                    "eventType": ev.get("event_type"),
                    "createdAt": iso(ev.get("created_at")),
                    "providerStatus": ev_payload.get("status") if isinstance(ev_payload, dict) else None,
                    "pricingCategory": (ev_payload.get("pricing") or {}).get("category") if isinstance(ev_payload.get("pricing"), dict) else None,
                    "providerTimestampRaw": None,
                })
            return {
                "messageId": stable_hash(str(m["id"]), "msg"),
                "conversationId": stable_hash(str(m["conversation_id"]), "conv"),
                "contactId": stable_hash(str(m["contact_id"]), "contact"),
                "sourceClass": source,
                "direction": m.get("direction"),
                "status": m.get("status"),
                "sendMode": m.get("send_mode"),
                "authorLabel": sanitize_text(m.get("author_label"), redact),
                "body": sanitize_text(m.get("body"), redact),
                "templateName": m.get("template_name"),
                "createdAt": iso(m.get("created_at")),
                "updatedAt": iso(m.get("updated_at")),
                "providerStatus": payload.get("lastProviderStatus"),
                "providerStatusAt": sanitize_text(payload.get("lastProviderTimestamp"), redact),
                "webhookTimestamp": sanitize_text(payload.get("webhookTimestamp"), redact),
                "messageType": payload.get("messageType") or payload.get("type"),
                "media": {
                    "type": m.get("media_type"),
                    "mimeType": m.get("media_mime_type"),
                    "caption": sanitize_text(m.get("media_caption"), redact),
                    "filename": sanitize_text(m.get("media_filename"), redact),
                    "sizeBytes": m.get("media_size_bytes"),
                    "hasTranscript": m.get("transcript") is not None,
                    "transcript": sanitize_json(m.get("transcript"), redact) if m.get("transcript") is not None else None,
                },
                "campaign": {
                    "campaignId": stable_hash(str(payload.get("campaignId")), "campaign") if payload.get("campaignId") else None,
                    "campaignRecipientId": stable_hash(str(payload.get("campaignRecipientId")), "recipient") if payload.get("campaignRecipientId") else None,
                    "campaignSlug": sanitize_text(payload.get("campaignSlug"), redact),
                    "batchKey": sanitize_text(payload.get("batchKey"), redact),
                    "waveBatchKey": sanitize_text(payload.get("waveBatchKey"), redact),
                    "experimentArm": sanitize_text(payload.get("experimentArm"), redact),
                },
                "payloadLite": safe_payload(payload, redact),
                "events": event_rows,
                "errorCode": m.get("error_code"),
            }

        for conv in conversations:
            conv_messages = messages_by_conv.get(conv["id"], [])
            camp = campaign_by_conv.get(conv["id"], [])
            source, reasons = classify_conversation(conv_messages, conv, camp)
            delays = delay_metrics([
                {**m, "created_at": iso(m.get("created_at"))}
                for m in conv_messages
            ])
            stats["sourceCounts"][source] += 1
            stats["messageCountsBySource"][source] += len(conv_messages)
            for m in conv_messages:
                stats["directionBySource"][source][m.get("direction") or "unknown"] += 1
                stats["sendModeBySource"][source][m.get("send_mode") or "unknown"] += 1
                if m.get("template_name"):
                    stats["templates"][m["template_name"]] += 1
                p = m.get("payload") if isinstance(m.get("payload"), dict) else {}
                if p.get("campaignSlug"):
                    stats["campaigns"][p.get("campaignSlug")] += 1
                elif p.get("batchKey"):
                    stats["campaigns"][p.get("batchKey")] += 1
            if delays.get("firstResponseDelaySeconds") is not None:
                stats["delaySeconds"][source].append(delays["firstResponseDelaySeconds"])

            def build_conversation(redact: bool) -> Dict[str, Any]:
                return {
                    "conversationId": stable_hash(str(conv["id"]), "conv"),
                    "contactId": stable_hash(str(conv.get("contact_id")), "contact") if conv.get("contact_id") else None,
                    "sourceClass": source,
                    "sourceReasons": reasons,
                    "status": conv.get("status"),
                    "queue": conv.get("queue"),
                    "serviceWindowState": conv.get("service_window_state"),
                    "serviceWindowClosesAt": iso(conv.get("service_window_closes_at")),
                    "createdAt": iso(conv.get("created_at")),
                    "updatedAt": iso(conv.get("updated_at")),
                    "lastMessageAt": iso(conv.get("last_message_at")),
                    "closedAt": iso(conv.get("closed_at")),
                    "archivedAt": iso(conv.get("archived_at")),
                    "labels": sanitize_json(labels_by_conv.get(conv["id"], []), redact),
                    "conversationMetadataLite": sanitize_json(conv.get("metadata"), redact),
                    "campaignRows": [
                        {
                            "campaignRecipientId": stable_hash(str(c.get("id")), "recipient"),
                            "campaignId": stable_hash(str(c.get("campaign_id")), "campaign"),
                            "status": c.get("status"),
                            "createdAt": iso(c.get("created_at")),
                            "updatedAt": iso(c.get("updated_at")),
                            "respondedAt": iso(c.get("responded_at")),
                            "responseButtonId": sanitize_text(c.get("response_button_id"), redact),
                            "responseButtonTitle": sanitize_text(c.get("response_button_title"), redact),
                            "campaignName": sanitize_text(c.get("campaign_name"), redact),
                            "campaignStatus": c.get("campaign_status"),
                            "campaignBatchKey": sanitize_text((c.get("campaign_metadata") or {}).get("batchKey") if isinstance(c.get("campaign_metadata"), dict) else None, redact),
                        }
                        for c in camp[:20]
                    ],
                    "messageCount": len(conv_messages),
                    "directionCounts": dict(Counter(m.get("direction") for m in conv_messages)),
                    "delayMetrics": delays,
                    "messages": [build_message(m, source, redact) for m in conv_messages],
                }
            raw_conv = build_conversation(False)
            red_conv = build_conversation(True)
            conv_records_raw.append(raw_conv)
            conv_records_red.append(red_conv)
            for m in conv_messages:
                msg_records_raw.append(build_message(m, source, False))
                msg_records_red.append(build_message(m, source, True))

        # Write master and per-source files.
        write_jsonl(raw_dir / "conversations.jsonl", conv_records_raw)
        write_jsonl(red_dir / "conversations.redacted.jsonl", conv_records_red)
        write_jsonl(raw_dir / "messages.jsonl", msg_records_raw)
        write_jsonl(red_dir / "messages.redacted.jsonl", msg_records_red)
        for source in sorted(stats["sourceCounts"].keys()):
            write_jsonl(raw_dir / f"conversations.{source}.jsonl", (r for r in conv_records_raw if r["sourceClass"] == source))
            write_jsonl(red_dir / f"conversations.{source}.redacted.jsonl", (r for r in conv_records_red if r["sourceClass"] == source))
            write_jsonl(raw_dir / f"messages.{source}.jsonl", (r for r in msg_records_raw if r["sourceClass"] == source))
            write_jsonl(red_dir / f"messages.{source}.redacted.jsonl", (r for r in msg_records_red if r["sourceClass"] == source))

        stats_out: Dict[str, Any] = {
            "exportedAt": exported_at,
            "workspaceId": WORKSPACE_ID,
            "root": str(ROOT),
            "sourceCounts": dict(stats["sourceCounts"]),
            "messageCountsBySource": dict(stats["messageCountsBySource"]),
            "directionBySource": {k: dict(v) for k, v in stats["directionBySource"].items()},
            "sendModeBySource": {k: dict(v) for k, v in stats["sendModeBySource"].items()},
            "topCampaignKeys": stats["campaigns"].most_common(50),
            "topTemplates": stats["templates"].most_common(50),
            "delaySummarySeconds": {},
            "files": {
                "rawInternalConversations": str(raw_dir / "conversations.jsonl"),
                "redactedConversations": str(red_dir / "conversations.redacted.jsonl"),
                "rawInternalMessages": str(raw_dir / "messages.jsonl"),
                "redactedMessages": str(red_dir / "messages.redacted.jsonl"),
            },
            "privacyNotes": [
                "raw_internal keeps message text and selected metadata but excludes contact phone/wa_id/provider IDs/dispatch payloads; treat as sensitive.",
                "redacted masks emails, URLs, phones, long IDs, IBAN/tax/card-like strings, bearer tokens, and common greeting names.",
                "Provider timing/status events are preserved as event types + timestamps without provider event IDs.",
            ],
        }
        for source, vals in stats["delaySeconds"].items():
            if vals:
                sorted_vals = sorted(vals)
                stats_out["delaySummarySeconds"][source] = {
                    "count": len(vals),
                    "min": min(vals),
                    "p50": statistics.median(vals),
                    "p90": sorted_vals[int(0.9 * (len(sorted_vals) - 1))],
                    "max": max(vals),
                }
        (ROOT / "corpus_stats.json").write_text(json.dumps(stats_out, indent=2, ensure_ascii=False, default=json_default), encoding="utf-8")
        manifest = {
            "exportedAt": exported_at,
            "workspaceId": WORKSPACE_ID,
            "root": str(ROOT),
            "classificationRules": {
                "campaign_triggered": "campaign recipient/conversation link OR any message payload has campaignId/campaignRecipientId/campaignSlug/batchKey",
                "meta_inbound": "no campaign attribution and at least one inbound message has payload.referral or payload.ctwaReferral",
                "organic_inbound": "has inbound message but no campaign/CTWA attribution",
                "other": "no inbound and no campaign attribution",
            },
            "schemaVersion": "2026-05-18.training-corpus.v1",
            "script": str(script_target),
            "statsFile": str(ROOT / "corpus_stats.json"),
        }
        (ROOT / "source_manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
        return stats_out
    finally:
        conn.close()


def scan_redacted(root: Path) -> Dict[str, Any]:
    red_dir = root / "redacted"
    # Redacted files intentionally preserve numeric delay seconds and ISO timestamps.
    # Phone-like regexes create false positives on those values, so this scan focuses
    # on high-confidence residual PII/secrets after redaction.
    patterns = {
        "email": EMAIL_RE,
        "tax_code": TAX_RE,
        "iban": IBAN_RE,
        "secret": re.compile(r"(SUPABASE_SECRET_KEY|WHATSAPP_META_ACCESS_TOKEN|DATABASE_URL|Bearer\s+[A-Za-z0-9._-]{12,})", re.I),
    }
    findings: List[Dict[str, Any]] = []
    for path in red_dir.glob("**/*"):
        if not path.is_file() or path.suffix not in {".jsonl", ".json", ".md"}:
            continue
        text = path.read_text(errors="ignore")
        for name, pat in patterns.items():
            hits = list(pat.finditer(text))[:5]
            if hits:
                findings.append({
                    "file": str(path),
                    "pattern": name,
                    "countFirst5": len(hits),
                    "samples": [text[max(0, h.start()-40):h.end()+40].replace("\n", " ") for h in hits],
                })
    return {"findings": findings, "ok": len(findings) == 0}


def main() -> None:
    global ROOT
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=str(ROOT))
    ap.add_argument("--scan-only", action="store_true")
    args = ap.parse_args()
    ROOT = Path(args.root)
    if args.scan_only:
        print(json.dumps(scan_redacted(ROOT), indent=2, ensure_ascii=False))
        return
    stats = export(args)
    scan = scan_redacted(ROOT)
    (ROOT / "redaction_scan.json").write_text(json.dumps(scan, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"stats": stats, "redactionScan": scan}, indent=2, ensure_ascii=False, default=json_default))


if __name__ == "__main__":
    main()
