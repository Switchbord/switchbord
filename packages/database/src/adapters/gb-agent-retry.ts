import { createHash } from "node:crypto";
import { GB_AGENT_CONNECTOR_ID } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { acceptProactiveDraftForAutoSendInSupabase } from "./gb-agent-settings";

// ─── Workspace-wide bulk "Retry failed GBCA responses" (Part C) ─────────────
//
// One operator action, for the active workspace, enumerates and force-processes
// two GBCA-owned failure classes:
//
//   (1) REDs   — responder_runs with run_status='failed',
//                trigger_source='connector:gb-customer-agent', draft_id IS NULL
//                (a failed connector run that produced no draft). RE-GENERATE by
//                enqueuing a FRESH connector.draft_run outbox job. Because the
//                original run's outbox dedupe_key
//                (sha of workspaceId+convId+inboundMessageId+connectorId+mode)
//                is still present, a plain re-enqueue would collide
//                (ON CONFLICT DO NOTHING → silent no-op). We MUST append a retry
//                nonce/timestamp to the dedupe key so the retry actually enqueues
//                — see buildRetryRegenerationDedupeKey below.
//
//   (2) AMBERs — message_drafts with status='pending', route='draft_reply' and
//                GBCA-owned metadata. ACCEPT+SEND via the DB-owned accept RPC
//                (acceptProactiveDraftForAutoSendInSupabase → the same atomic
//                accept_message_draft_for_dispatch RPC the auto-send-first path
//                uses). The RPC internally hard-refuses human_review + opted-out
//                contacts, so it is the FINAL guard; we additionally pre-filter
//                route<>'human_review' in the enumeration below.
//
// HARD EXCLUSIONS (never touched):
//   • route='human_review' — operator handoffs; pre-filtered in enumeration AND
//     refused by the accept RPC.
//   • route='opt_out'      — opted-out contacts; refused by the accept RPC.
//   • any run with SAFETY blocked_reasons (injection/unsafe) — see
//     isSafetyBlockedRun. Note: the ordinary connector failure markers
//     (connector_run_failed / connector_run_timeout) are NOT safety reasons and
//     are exactly the runs we want to retry, so they pass the filter.
//
// Bulk cap: at most MAX_GB_AGENT_RETRY_BATCH targets of each class per
// invocation, to keep a single click from launching a runaway.
//
// Layering: buildPayload / getConversationById / the connector endpoint live in
// the app layer (apps/app) and cannot be imported here. So RED regeneration is
// injected: runGbAgentBulkRetryInSupabase takes a `regenerateRun` callback that
// the API route supplies (it builds the connector.draft_run payload with
// buildPayload and enqueues via queueOutboxJob using the retry-nonce dedupe key
// produced by buildRetryRegenerationDedupeKey). AMBER accept stays fully in this
// package because the accept RPC wrapper already lives alongside it.

const RED_TRIGGER_SOURCE = `connector:${GB_AGENT_CONNECTOR_ID}` as const;
const GB_AGENT_DRAFT_MODE = "draft_reply" as const;

/** Per-invocation hard ceiling for each class (REDs, AMBERs). */
export const MAX_GB_AGENT_RETRY_BATCH = 500;

/**
 * Safety-blocked runs must never be retried. A run is safety-blocked when it
 * carries any non-empty safety_reasons, OR when any of its blocked_reasons
 * matches a known safety category (injection / unsafe / jailbreak / blocklist).
 *
 * IMPORTANT: the ordinary connector failure markers written by
 * recordConnectorDraftRunFailure — `connector_run_failed` /
 * `connector_run_timeout` — are transport/retryable failures, NOT safety blocks,
 * and must PASS this filter (they are precisely the runs a retry targets).
 */
const SAFETY_BLOCKED_REASON_PATTERN = /injection|unsafe|jailbreak|blocklist/i;

export const isSafetyBlockedRun = (input: {
	readonly blocked_reasons?: readonly string[] | null;
	readonly safety_reasons?: readonly string[] | null;
}): boolean => {
	if ((input.safety_reasons?.length ?? 0) > 0) return true;
	return (input.blocked_reasons ?? []).some((reason) =>
		SAFETY_BLOCKED_REASON_PATTERN.test(reason),
	);
};

/**
 * Build the outbox dedupe_key for a RETRY re-generation.
 *
 * The per-conversation draft-run route derives its key from
 * sha256([workspaceId, conversationId, inboundMessageId, connectorId, mode]).
 * A retry of a previously-failed run would produce the SAME key, so the outbox
 * upsert (ON CONFLICT DO NOTHING) would silently drop it. We therefore append a
 * caller-provided retry nonce (a per-invocation timestamp/uuid) to guarantee a
 * fresh, non-colliding key while remaining deterministic within one retry batch.
 */
export const buildRetryRegenerationDedupeKey = (input: {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly retryNonce: string;
	readonly mode?: string;
}): string =>
	`connector-draft-run:retry:${createHash("sha256")
		.update(
			JSON.stringify([
				input.workspaceId,
				input.conversationId,
				input.inboundMessageId,
				GB_AGENT_CONNECTOR_ID,
				input.mode ?? GB_AGENT_DRAFT_MODE,
				// The nonce is what makes the key differ from the original failed
				// run's key AND from a previous retry batch's key.
				input.retryNonce,
			]),
		)
		.digest("hex")}`;

/** A failed connector run that produced no draft — a RED retry target. */
export type GbAgentRetryRedTarget = {
	readonly runId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
};

/** A pending GBCA-owned draft_reply draft — an AMBER retry target. */
export type GbAgentRetryAmberTarget = {
	readonly draftId: string;
	readonly conversationId: string;
};

export type GbAgentRetryTargets = {
	readonly reds: readonly GbAgentRetryRedTarget[];
	readonly ambers: readonly GbAgentRetryAmberTarget[];
	/** Targets dropped by the per-class cap (visible for observability). */
	readonly capped: { readonly reds: number; readonly ambers: number };
};

type ResponderRunRow = {
	readonly id?: string | null;
	readonly conversation_id?: string | null;
	readonly inbound_message_id?: string | null;
	readonly draft_id?: string | null;
	readonly route?: string | null;
	readonly blocked_reasons?: readonly string[] | null;
	readonly safety_reasons?: readonly string[] | null;
};

type PendingDraftRow = {
	readonly id?: string | null;
	readonly conversation_id?: string | null;
	readonly route?: string | null;
	readonly metadata?: Record<string, unknown> | null;
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

// Mirror of conversations.ts isGbAgentConnectorDraftMetadata: a draft is
// GBCA-owned when its metadata.connector.id or metadata.connectorResponse
// .connectorId is the GB-Agent connector id.
const isGbAgentConnectorDraftMetadata = (
	metadata: Record<string, unknown> | null | undefined,
): boolean => {
	if (!metadata) return false;
	const connector = isPlainRecord(metadata.connector)
		? metadata.connector
		: null;
	if (connector?.id === GB_AGENT_CONNECTOR_ID) return true;
	const connectorResponse = isPlainRecord(metadata.connectorResponse)
		? metadata.connectorResponse
		: null;
	return connectorResponse?.connectorId === GB_AGENT_CONNECTOR_ID;
};

/**
 * Enumerate the two retry classes for a workspace, applying the hard exclusions
 * (route<>'human_review', route<>'opt_out', no safety blocked_reasons) and the
 * per-class bulk cap.
 */
export const enumerateGbAgentRetryTargetsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly limit?: number;
	},
): Promise<GbAgentRetryTargets> => {
	const limit = Math.max(
		1,
		Math.min(input.limit ?? MAX_GB_AGENT_RETRY_BATCH, MAX_GB_AGENT_RETRY_BATCH),
	);

	// (1) REDs: failed connector runs with no draft. Over-fetch a little past
	// the cap so we can drop safety-blocked rows and still fill the batch.
	const OVERFETCH = limit * 2;
	// biome-ignore lint/suspicious/noExplicitAny: responder_runs generated types lag the connector idempotency migration.
	const redResult = await (admin as any)
		.from("responder_runs")
		.select(
			"id, conversation_id, inbound_message_id, draft_id, route, blocked_reasons, safety_reasons",
		)
		.eq("workspace_id", input.workspaceId)
		.eq("run_status", "failed")
		.eq("trigger_source", RED_TRIGGER_SOURCE)
		.is("draft_id", null)
		.neq("route", "human_review")
		.neq("route", "opt_out")
		.order("started_at", { ascending: true })
		.limit(OVERFETCH);
	if (redResult.error) {
		throw new Error(
			`enumerate gb-agent retry REDs failed: ${redResult.error.message}`,
		);
	}

	const redRows = Array.isArray(redResult.data)
		? (redResult.data as ResponderRunRow[])
		: [];
	const eligibleReds: GbAgentRetryRedTarget[] = [];
	for (const row of redRows) {
		if (!row.id || !row.conversation_id || !row.inbound_message_id) continue;
		// Belt-and-suspenders on the route exclusions (the .neq() filters above
		// already exclude these; a NULL route is allowed through).
		if (row.route === "human_review" || row.route === "opt_out") continue;
		if (isSafetyBlockedRun(row)) continue;
		eligibleReds.push({
			runId: row.id,
			conversationId: row.conversation_id,
			inboundMessageId: row.inbound_message_id,
		});
	}
	const cappedRedCount = Math.max(0, eligibleReds.length - limit);
	const reds = eligibleReds.slice(0, limit);

	// (2) AMBERs: pending GBCA-owned draft_reply drafts. Pre-filter
	// route='draft_reply' (which also excludes human_review / opt_out routes),
	// then keep only connector-owned drafts by metadata.
	// biome-ignore lint/suspicious/noExplicitAny: message_drafts generated types lag connector metadata columns.
	const amberResult = await (admin as any)
		.from("message_drafts")
		.select("id, conversation_id, route, metadata")
		.eq("workspace_id", input.workspaceId)
		.eq("status", "pending")
		.eq("route", "draft_reply")
		.order("proposed_at", { ascending: true })
		.limit(OVERFETCH);
	if (amberResult.error) {
		throw new Error(
			`enumerate gb-agent retry AMBERs failed: ${amberResult.error.message}`,
		);
	}

	const amberRows = Array.isArray(amberResult.data)
		? (amberResult.data as PendingDraftRow[])
		: [];
	const eligibleAmbers: GbAgentRetryAmberTarget[] = [];
	for (const row of amberRows) {
		if (!row.id || !row.conversation_id) continue;
		// route='draft_reply' is already filtered in SQL, but keep the explicit
		// human_review/opt_out guard as documentation of intent.
		if (row.route === "human_review" || row.route === "opt_out") continue;
		const metadata = isPlainRecord(row.metadata) ? row.metadata : null;
		if (!isGbAgentConnectorDraftMetadata(metadata)) continue;
		eligibleAmbers.push({
			draftId: row.id,
			conversationId: row.conversation_id,
		});
	}
	const cappedAmberCount = Math.max(0, eligibleAmbers.length - limit);
	const ambers = eligibleAmbers.slice(0, limit);

	return {
		reds,
		ambers,
		capped: { reds: cappedRedCount, ambers: cappedAmberCount },
	};
};

export type GbAgentBulkRetryCounts = {
	readonly redsRegenerated: number;
	readonly ambersAccepted: number;
	readonly blocked: {
		readonly opted_out: number;
		readonly human_review: number;
		readonly other: number;
	};
	readonly skipped: number;
};

/**
 * Result of a single RED regeneration attempt supplied by the API-layer
 * callback. `enqueued=false` (e.g. dedupe collision or missing conversation/
 * inbound message) counts as skipped, not regenerated.
 */
export type RegenerateRunResult = {
	readonly enqueued: boolean;
	/** Optional: surfaced for tests/observability. */
	readonly dedupeKey?: string;
};

/**
 * Run the bulk retry for the active workspace.
 *
 * AMBERs are accepted+sent via the accept RPC (the final human_review/opt-out
 * guard). REDs are re-generated via the injected `regenerateRun` callback (the
 * API route builds the payload + enqueues with the retry-nonce dedupe key).
 */
export const runGbAgentBulkRetryInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly limit?: number;
		/**
		 * App-layer regeneration: build a connector.draft_run payload for the
		 * target and enqueue it with a UNIQUE (retry-nonce) dedupe key. Returns
		 * whether a fresh job was actually enqueued.
		 */
		readonly regenerateRun: (
			target: GbAgentRetryRedTarget,
		) => Promise<RegenerateRunResult>;
		readonly authorLabel?: string;
	},
): Promise<GbAgentBulkRetryCounts> => {
	const targets = await enumerateGbAgentRetryTargetsInSupabase(admin, {
		workspaceId: input.workspaceId,
		limit: input.limit,
	});

	let redsRegenerated = 0;
	let ambersAccepted = 0;
	let optedOut = 0;
	let humanReview = 0;
	let otherBlocked = 0;
	let skipped = 0;

	// REDs → re-generate a fresh connector.draft_run.
	for (const red of targets.reds) {
		const result = await input.regenerateRun(red);
		if (result.enqueued) {
			redsRegenerated += 1;
		} else {
			// Dedupe collision / missing conversation / unsafe endpoint, etc.
			skipped += 1;
		}
	}

	// AMBERs → accept+send through the DB-owned accept RPC. The RPC is the final
	// guard: it hard-refuses human_review drafts and opted-out contacts, returning
	// a non-"accepted" action we map into the blocked counters.
	for (const amber of targets.ambers) {
		const result = await acceptProactiveDraftForAutoSendInSupabase(admin, {
			workspaceId: input.workspaceId,
			conversationId: amber.conversationId,
			draftId: amber.draftId,
			authorLabel: input.authorLabel,
			autoSendReason: "all_inbound",
		});
		if (result.accepted) {
			ambersAccepted += 1;
			continue;
		}
		const reason = result.reason.toLowerCase();
		if (reason.includes("opt") || reason.includes("consent")) {
			optedOut += 1;
		} else if (reason.includes("human_review") || reason.includes("review")) {
			humanReview += 1;
		} else {
			otherBlocked += 1;
		}
	}

	return {
		redsRegenerated,
		ambersAccepted,
		blocked: {
			opted_out: optedOut,
			human_review: humanReview,
			other: otherBlocked,
		},
		// Targets dropped by the per-class cap were never attempted this run.
		skipped: skipped + targets.capped.reds + targets.capped.ambers,
	};
};
