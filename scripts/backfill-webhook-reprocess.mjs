#!/usr/bin/env node

/**
 * Hook backfill: re-enqueue stored webhook_events for reprocessing through the
 * normal worker pipeline (processStoredWebhookEventInSupabase) WITHOUT
 * re-contacting Meta and WITHOUT creating duplicate inbox rows.
 *
 * Why this exists
 * ---------------
 * Every inbound Meta webhook is archived verbatim in webhook_events
 * (payload jsonb + raw_body). The worker derives all side effects from that
 * stored row: contact/conversation/message upserts, CTWA attribution,
 * consent events, journey/campaign routing, audio transcription, etc.
 *
 * When the parser or a derivation rule changes (new migration, new attribution
 * logic, a bug fix in extractMetaWebhookSignals), historical conversations do
 * NOT automatically pick up the new behavior. This script re-runs the SAME
 * idempotent processing path against already-stored events so those side
 * effects are re-derived from the original Meta payload.
 *
 * Safety / idempotency
 * --------------------
 * processStoredWebhookEventInSupabase is fully idempotent:
 *   - messages deduped by (workspace_id, provider_message_id) -> early return
 *   - contacts upserted by wa_id (subscriber_status untouched on update)
 *   - conversations find-or-create (never duplicated)
 *   - CTWA attributions deduped + ON CONFLICT DO NOTHING
 * So reprocessing CANNOT create duplicate inbox rows. The only observable
 * side effect on an already-processed event is a re-fired Supabase Broadcast,
 * which may briefly re-surface a conversation as "new" in an open inbox tab
 * (cosmetic). Media re-download 404s for events older than 30 days (Meta CDN
 * expiry) but that path is best-effort and never throws.
 *
 * This script does NOT call processStoredWebhookEventInSupabase directly.
 * Instead it enqueues process_webhook_event outbox jobs (the exact same job
 * type the live ingress creates) so the production Railway worker does the
 * reprocessing with its current deployed code. We use a distinct dedupe_key
 * (`backfill:<reason>:<webhookEventId>`) so we never collide with the original
 * `webhook:<id>` job and the enqueue is itself idempotent per reason.
 *
 * Usage:
 *   node scripts/backfill-webhook-reprocess.mjs --ids <id1,id2,...> [--dry-run]
 *   node scripts/backfill-webhook-reprocess.mjs --workspace <ws> --since 2026-05-01 [--limit 100] [--dry-run]
 *   node scripts/backfill-webhook-reprocess.mjs --referral-only --workspace <ws> [--dry-run]
 *   node scripts/backfill-webhook-reprocess.mjs --reason ctwa-reattribution --ids <id> [--dry-run]
 *
 * Flags:
 *   --ids           Comma-separated webhook_events.id list (explicit selection).
 *   --workspace     Restrict selection to one workspace_id.
 *   --since         ISO date; only events with received_at >= this.
 *   --until         ISO date; only events with received_at < this.
 *   --referral-only Only events whose payload contains a CTWA referral object.
 *   --limit         Max events to enqueue (default 500, hard cap 5000).
 *   --reason        Tag baked into the dedupe_key + job payload (default "manual").
 *   --priority      Outbox priority smallint (default 50; webhook ingest is 10).
 *   --dry-run       Print what would be enqueued; insert nothing.
 *
 * Requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (read from env or .env.local).
 */

import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

// ---------------------------------------------------------------------------
// Arg parsing
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const hasFlag = (name) => argv.includes(`--${name}`);
const getArg = (name) => {
	const i = argv.indexOf(`--${name}`);
	return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
};

const DRY_RUN = hasFlag("dry-run");
const REFERRAL_ONLY = hasFlag("referral-only");
const IDS = (getArg("ids") ?? "")
	.split(",")
	.map((s) => s.trim())
	.filter(Boolean);
const WORKSPACE = getArg("workspace");
const SINCE = getArg("since");
const UNTIL = getArg("until");
const REASON = (getArg("reason") ?? "manual").replace(/[^a-z0-9_-]/gi, "-");
const PRIORITY = Number.parseInt(getArg("priority") ?? "50", 10);
const LIMIT = Math.min(
	Number.parseInt(getArg("limit") ?? "500", 10) || 500,
	5000,
);

if (IDS.length === 0 && !WORKSPACE && !SINCE) {
	console.error(
		"Refusing to run with no selection. Provide --ids, or --workspace and/or --since (optionally --referral-only).",
	);
	process.exit(1);
}

// ---------------------------------------------------------------------------
// Env (mirrors scripts/backfill-inbound-media.mjs)
// ---------------------------------------------------------------------------
if (!process.env.SUPABASE_URL) {
	try {
		const env = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
		for (const line of env.split("\n")) {
			const [key, ...rest] = line.split("=");
			if (key && rest.length > 0 && !process.env[key.trim()]) {
				process.env[key.trim()] = rest
					.join("=")
					.trim()
					.replace(/^["']|["']$/g, "");
			}
		}
	} catch {}
}

const SUPABASE_URL =
	process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_ROLE_KEY =
	process.env.SUPABASE_SERVICE_ROLE_KEY ??
	process.env.NEXT_SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
	console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
	process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

// ---------------------------------------------------------------------------
// Select target events
// ---------------------------------------------------------------------------
async function selectEvents() {
	let query = supabase
		.from("webhook_events")
		.select("id, workspace_id, topic, payload, received_at, processing_status")
		.order("received_at", { ascending: true })
		.limit(LIMIT);

	if (IDS.length > 0) query = query.in("id", IDS);
	if (WORKSPACE) query = query.eq("workspace_id", WORKSPACE);
	if (SINCE) query = query.gte("received_at", SINCE);
	if (UNTIL) query = query.lt("received_at", UNTIL);

	const { data, error } = await query;
	if (error) throw new Error(`select webhook_events: ${error.message}`);

	let rows = data ?? [];
	if (REFERRAL_ONLY) {
		rows = rows.filter((r) => {
			const txt = JSON.stringify(r.payload ?? {});
			return txt.includes('"referral"') || txt.includes('"ctwaReferral"');
		});
	}
	return rows;
}

// Derive the messageCount / statusCount hints the worker job payload carries.
function summarize(payload) {
	let messageCount = 0;
	let statusCount = 0;
	try {
		for (const entry of payload?.entry ?? []) {
			for (const change of entry?.changes ?? []) {
				const v = change?.value ?? {};
				messageCount += Array.isArray(v.messages) ? v.messages.length : 0;
				statusCount += Array.isArray(v.statuses) ? v.statuses.length : 0;
			}
		}
	} catch {}
	return { messageCount, statusCount };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
	const events = await selectEvents();
	console.log(
		`Selected ${events.length} webhook_events (reason="${REASON}", referralOnly=${REFERRAL_ONLY}, dryRun=${DRY_RUN}).`,
	);
	if (events.length === 0) return;

	let enqueued = 0;
	let skipped = 0;
	for (const ev of events) {
		const { messageCount, statusCount } = summarize(ev.payload);
		const dedupeKey = `backfill:${REASON}:${ev.id}`;
		const jobPayload = {
			webhookEventId: ev.id,
			topic: ev.topic,
			messageCount,
			statusCount,
			backfill: true,
			backfillReason: REASON,
		};

		if (DRY_RUN) {
			console.log(
				`  [dry-run] would enqueue ${ev.id} ws=${ev.workspace_id} topic=${ev.topic} msgs=${messageCount} statuses=${statusCount} dedupe=${dedupeKey}`,
			);
			enqueued++;
			continue;
		}

		const { error } = await supabase.from("outbox_jobs").insert({
			workspace_id: ev.workspace_id,
			job_type: "process_webhook_event",
			status: "pending",
			priority: PRIORITY,
			dedupe_key: dedupeKey,
			payload: jobPayload,
		});

		if (error) {
			// Unique violation on dedupe_key => already enqueued for this reason.
			if (
				error.code === "23505" ||
				/duplicate key|unique/i.test(error.message)
			) {
				skipped++;
				continue;
			}
			throw new Error(`enqueue ${ev.id}: ${error.message}`);
		}
		enqueued++;
	}

	console.log(
		`Done. enqueued=${enqueued} skipped(already-queued)=${skipped} total=${events.length}.`,
	);
	if (!DRY_RUN) {
		console.log(
			"The production worker will pick these up on its next poll and reprocess them idempotently. Verify with: SELECT status, count(*) FROM outbox_jobs WHERE dedupe_key LIKE 'backfill:" +
				REASON +
				":%' GROUP BY 1;",
		);
	}
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
});
