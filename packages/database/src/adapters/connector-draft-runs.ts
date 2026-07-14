import { createHash } from "node:crypto";
import {
	CONNECTOR_DRAFT_RUN_RESPONSE_V1_VERSION,
	type ConnectorDraftRunResponseV1,
	connectorDraftRunResponseV1Schema,
} from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, TablesInsert } from "../../types";
import { expirePendingConversationDraftsInSupabase } from "./gb-agent-settings";
import { recordResponderRunProposalInSupabase } from "./responder-runs";

export const CONNECTOR_DRAFT_RUN_FINALIZER_VERSION =
	"connector_draft_run_finalizer_v1" as const;
export const DEFAULT_CONNECTOR_DRAFT_RUN_VERSION =
	"connector:draft-run:v1" as const;

/**
 * Deterministic non-customer-visible placeholder content for `route='human_review'`
 * `message_drafts` rows. Operators see the structured handoff via the dedicated
 * preview card; the sentinel is also useful for audit grep and as a
 * defense-in-depth marker should anything attempt to send the row directly.
 */
export const HUMAN_REVIEW_PLACEHOLDER_CONTENT =
	"[gb-agent:human_review] non-sendable handoff packet" as const;

export type ConnectorDraftRunRecordInput = {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly connectorId: string;
	readonly connectorRunId: string;
	readonly connectorVersion?: string;
	readonly response: unknown;
	readonly latencyMs?: number | null;
};

export type ConnectorDraftRunRecordResult = {
	readonly action: "created_draft" | "duplicate_skipped" | "skipped_no_draft";
	readonly draftId: string | null;
	readonly idempotencyKey: string;
	readonly route: "draft_reply" | "human_review" | "no_reply";
	readonly blockedBy?: readonly string[];
};

type ExistingDraftRow = { readonly id: string };
type ExistingResponderRunRow = {
	readonly id: string;
	readonly draft_id: string | null;
	readonly finalizer_action: string | null;
	readonly route: string | null;
	readonly blocked_reasons: readonly string[] | null;
};

const createIdempotencyKey = (input: {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly connectorId: string;
	readonly connectorRunId: string;
}) => {
	const payload = JSON.stringify([
		CONNECTOR_DRAFT_RUN_FINALIZER_VERSION,
		input.workspaceId,
		input.conversationId,
		input.inboundMessageId,
		input.connectorId,
		input.connectorRunId,
	]);
	return `${CONNECTOR_DRAFT_RUN_FINALIZER_VERSION}:${createHash("sha256")
		.update(payload)
		.digest("hex")}`;
};

const isUniqueConstraintViolation = (error: { readonly code?: string }) =>
	error.code === "23505";

// BORD-944 Defect A: distinguish a violation of the partial unique index that
// enforces "one pending draft per conversation" from other 23505s (e.g. the
// idempotency-key index). PostgREST surfaces the offending index/constraint name
// in `message`/`details`; match on the index name so we only run the race-resolve
// path for the pending-per-conversation collision.
const ONE_PENDING_INDEX = "ux_message_drafts_one_pending_per_conversation";
const isOnePendingPerConversationViolation = (error: {
	readonly message?: string;
	readonly details?: string;
	readonly hint?: string;
}) =>
	[error.message, error.details, error.hint].some(
		(field) => typeof field === "string" && field.includes(ONE_PENDING_INDEX),
	);

const findExistingDraftByIdempotencyKey = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly idempotencyKey: string },
): Promise<ExistingDraftRow | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: message_drafts connector idempotency columns pending generated types refresh.
	const result = await (admin as any)
		.from("message_drafts")
		.select("id")
		.eq("workspace_id", input.workspaceId)
		.eq("idempotency_key", input.idempotencyKey)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`connector draft: read existing draft by idempotency key: ${result.error.message}`,
		);
	}
	return (result.data as ExistingDraftRow | null) ?? null;
};

const findExistingResponderRunByIdempotencyKey = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly idempotencyKey: string },
): Promise<ExistingResponderRunRow | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: responder_runs connector idempotency columns pending generated types refresh.
	const result = await (admin as any)
		.from("responder_runs")
		.select("id, draft_id, finalizer_action, route, blocked_reasons")
		.eq("workspace_id", input.workspaceId)
		.eq("idempotency_key", input.idempotencyKey)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`connector draft: read existing responder run by idempotency key: ${result.error.message}`,
		);
	}
	return (result.data as ExistingResponderRunRow | null) ?? null;
};

const parseConnectorResponse = (raw: unknown): ConnectorDraftRunResponseV1 => {
	const parsed = connectorDraftRunResponseV1Schema.safeParse(raw);
	if (!parsed.success) {
		throw new Error(
			`invalid connector draft-run response: ${parsed.error.issues
				.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
				.join("; ")}`,
		);
	}
	return parsed.data;
};

const routeForResponse = (
	response: ConnectorDraftRunResponseV1,
): ConnectorDraftRunRecordResult["route"] => {
	if (response.status === "draft_created") return "draft_reply";
	if (response.status === "human_review") return "human_review";
	return "no_reply";
};

/**
 * Returns the route under which we will persist a `message_drafts` row, or
 * `null` when the connector outcome should not produce a draft row at all.
 *
 * Both `draft_created` (with a body) and `human_review` produce a row. The
 * `human_review` row is non-sendable (placeholder body, hard-blocked at the
 * accept route) and exists purely to make the operator handoff visible in
 * `/inbox`. `no_reply` and `draft_created` without a body keep the historical
 * `skipped_no_draft` path.
 */
const persistableDraftRoute = (
	response: ConnectorDraftRunResponseV1,
): "draft_reply" | "human_review" | null => {
	if (response.status === "draft_created" && response.draft)
		return "draft_reply";
	if (response.status === "human_review") return "human_review";
	return null;
};

const intentForConnector = (
	input: Pick<ConnectorDraftRunRecordInput, "connectorId">,
	response: ConnectorDraftRunResponseV1,
) => `connector.${input.connectorId}.${response.status}`;

const blockedReasonsForResponse = (response: ConnectorDraftRunResponseV1) => {
	const statusReasons =
		response.status === "draft_created" ? [] : [`status_${response.status}`];
	// `human_review` now persists a draft row, so `missing_draft` no longer
	// applies to it. Other non-draft statuses (no_reply, or a draft_created
	// without a body) keep `missing_draft` so consumers can still query for
	// "this run did not produce a sendable draft".
	const missingDraftReasons =
		response.status === "human_review" || response.draft
			? []
			: ["missing_draft"];
	return [...statusReasons, ...missingDraftReasons] as const;
};

const buildMetadata = (input: {
	readonly idempotencyKey: string;
	readonly connectorVersion: string;
	readonly connectorRun: ConnectorDraftRunRecordInput;
	readonly response: ConnectorDraftRunResponseV1;
	readonly blockedBy: readonly string[];
}) => ({
	finalizerVersion: CONNECTOR_DRAFT_RUN_FINALIZER_VERSION,
	connectorResponseVersion: CONNECTOR_DRAFT_RUN_RESPONSE_V1_VERSION,
	idempotencyKey: input.idempotencyKey,
	connector: {
		id: input.connectorRun.connectorId,
		runId: input.connectorRun.connectorRunId,
		version: input.connectorVersion,
	},
	status: input.response.status,
	draft: input.response.draft ?? null,
	evidence: input.response.evidence,
	proposedActions: input.response.proposedActions ?? [],
	connectorResponse: input.response,
	policyDecisions: {
		draftOnly: true,
		externalSendQueued: false,
		requiresHumanApproval: true,
		blockedBy: input.blockedBy,
		idempotency: "unique_index",
	},
});

const recordConnectorResponderRun = async (
	admin: SupabaseClient<Database>,
	input: ConnectorDraftRunRecordInput,
	args: {
		readonly idempotencyKey: string;
		readonly connectorVersion: string;
		readonly response: ConnectorDraftRunResponseV1;
		readonly draftId: string | null;
		readonly finalizerAction:
			| "created_draft"
			| "duplicate_skipped"
			| "skipped_no_draft";
		readonly blockedBy: readonly string[];
	},
) => {
	const route = routeForResponse(args.response);
	await recordResponderRunProposalInSupabase(admin, {
		workspaceId: input.workspaceId,
		conversationId: input.conversationId,
		inboundMessageId: input.inboundMessageId,
		idempotencyKey: args.idempotencyKey,
		responderType: "response_ai",
		finalizerVersion: CONNECTOR_DRAFT_RUN_FINALIZER_VERSION,
		responderOutputVersion: CONNECTOR_DRAFT_RUN_RESPONSE_V1_VERSION,
		agentExecutionId: null,
		draftId: args.draftId,
		agentVersion: args.connectorVersion,
		triggerSource: `connector:${input.connectorId}`,
		finalizerAction: args.finalizerAction,
		route,
		intent: intentForConnector(input, args.response),
		confidence: null,
		provider: "connector",
		model: input.connectorId,
		configFingerprint: input.connectorId,
		attribution: {
			kind: "connector",
			connectorId: input.connectorId,
			connectorRunId: input.connectorRunId,
			inboundMessageId: input.inboundMessageId,
		},
		policyDecisions: {
			draftOnly: true,
			externalSendQueued: false,
			blockedBy: args.blockedBy,
		},
		blockedReasons: args.blockedBy,
		handoffRequired: args.response.status === "human_review",
		handoffReason:
			args.response.status === "human_review" ? "needs_human" : null,
		latencyMs: input.latencyMs ?? null,
		metadata: {
			connectorId: input.connectorId,
			connectorRunId: input.connectorRunId,
			connectorResponse: args.response,
		},
	});
};

export const recordConnectorDraftRunInSupabase = async (
	admin: SupabaseClient<Database>,
	input: ConnectorDraftRunRecordInput,
): Promise<ConnectorDraftRunRecordResult> => {
	const response = parseConnectorResponse(input.response);
	if (response.connectorId !== input.connectorId) {
		throw new Error(
			`connector draft: response connectorId ${response.connectorId} does not match input ${input.connectorId}`,
		);
	}
	if (response.runId !== input.connectorRunId) {
		throw new Error(
			`connector draft: response runId ${response.runId} does not match input ${input.connectorRunId}`,
		);
	}

	const connectorVersion =
		input.connectorVersion ?? DEFAULT_CONNECTOR_DRAFT_RUN_VERSION;
	const idempotencyKey = createIdempotencyKey(input);
	const route = routeForResponse(response);

	const existingRun = await findExistingResponderRunByIdempotencyKey(admin, {
		workspaceId: input.workspaceId,
		idempotencyKey,
	});
	if (existingRun) {
		return {
			action: "duplicate_skipped",
			draftId: existingRun.draft_id,
			idempotencyKey,
			route:
				(existingRun.route as ConnectorDraftRunRecordResult["route"] | null) ??
				route,
			...(existingRun.blocked_reasons?.length
				? { blockedBy: existingRun.blocked_reasons }
				: {}),
		};
	}

	const existingDraft = await findExistingDraftByIdempotencyKey(admin, {
		workspaceId: input.workspaceId,
		idempotencyKey,
	});
	if (existingDraft) {
		await recordConnectorResponderRun(admin, input, {
			idempotencyKey,
			connectorVersion,
			response,
			draftId: existingDraft.id,
			finalizerAction: "duplicate_skipped",
			blockedBy: [],
		});
		return {
			action: "duplicate_skipped",
			draftId: existingDraft.id,
			idempotencyKey,
			route,
		};
	}

	const blockedBy = blockedReasonsForResponse(response);
	const metadata = buildMetadata({
		idempotencyKey,
		connectorVersion,
		connectorRun: input,
		response,
		blockedBy,
	});

	const persistRoute = persistableDraftRoute(response);

	if (!persistRoute) {
		// `no_reply`, or `draft_created` without a body. Record the responder
		// run audit row and exit without manufacturing a customer-visible
		// draft. This preserves the historical `skipped_no_draft` contract.
		await recordConnectorResponderRun(admin, input, {
			idempotencyKey,
			connectorVersion,
			response,
			draftId: null,
			finalizerAction: "skipped_no_draft",
			blockedBy,
		});
		return {
			action: "skipped_no_draft",
			draftId: null,
			idempotencyKey,
			route,
			blockedBy,
		};
	}

	const body =
		persistRoute === "human_review"
			? HUMAN_REVIEW_PLACEHOLDER_CONTENT
			: // biome-ignore lint/style/noNonNullAssertion: persistableDraftRoute guarantees `response.draft` for `draft_reply`.
				response.draft!.body;

	const insertPayload: TablesInsert<"message_drafts"> = {
		workspace_id: input.workspaceId,
		conversation_id: input.conversationId,
		source: "ai_agent",
		agent_id: null,
		content: body,
		status: "pending",
		metadata: metadata as unknown as Json,
	};

	// At-most-one-live-draft invariant: before landing this new pending draft,
	// supersede any prior pending draft(s) for the same conversation (regardless
	// of route) so the inbox never accumulates a stack of amber drafts. The new
	// row is inserted immediately below and stays pending. Best-effort — a
	// supersession failure must never block draft creation.
	try {
		await expirePendingConversationDraftsInSupabase(admin, {
			workspaceId: input.workspaceId,
			conversationId: input.conversationId,
			reason: "superseded_by_newer_draft",
		});
	} catch (supersedeError) {
		console.warn(
			`[recordConnectorDraftRunInSupabase] supersede pending drafts failed for conversation ${input.conversationId}: ${
				supersedeError instanceof Error
					? supersedeError.message
					: String(supersedeError)
			}`,
		);
	}

	const draftInsertPayload: Record<string, unknown> = {
		...insertPayload,
		idempotency_key: idempotencyKey,
		inbound_message_id: input.inboundMessageId,
		agent_execution_id: null,
		route: persistRoute,
		intent: intentForConnector(input, response),
		confidence: null,
		handoff_reason: null,
	};

	const runDraftInsert = () =>
		// biome-ignore lint/suspicious/noExplicitAny: message_drafts connector columns pending generated types refresh.
		(admin as any)
			.from("message_drafts")
			.insert(draftInsertPayload)
			.select("id")
			.single();

	let insertResult = await runDraftInsert();

	// BORD-944 Defect A: the partial unique index
	// `ux_message_drafts_one_pending_per_conversation` makes "at most one pending
	// draft per conversation" a hard invariant. If a PARALLEL worker lane committed
	// a pending draft for this conversation between our supersede SELECT and this
	// INSERT, the index rejects our row with 23505. That's the race we are closing:
	// re-run the supersede (it now sees the just-committed sibling), then retry the
	// insert once so the NEWEST draft wins and exactly one pending row survives.
	if (
		insertResult.error &&
		isUniqueConstraintViolation(insertResult.error) &&
		isOnePendingPerConversationViolation(insertResult.error)
	) {
		try {
			await expirePendingConversationDraftsInSupabase(admin, {
				workspaceId: input.workspaceId,
				conversationId: input.conversationId,
				reason: "superseded_by_newer_draft",
			});
		} catch (supersedeError) {
			console.warn(
				`[recordConnectorDraftRunInSupabase] race-resolve supersede failed for conversation ${input.conversationId}: ${
					supersedeError instanceof Error
						? supersedeError.message
						: String(supersedeError)
				}`,
			);
		}
		insertResult = await runDraftInsert();
	}

	if (insertResult.error) {
		if (isUniqueConstraintViolation(insertResult.error)) {
			const raceExisting = await findExistingDraftByIdempotencyKey(admin, {
				workspaceId: input.workspaceId,
				idempotencyKey,
			});
			if (raceExisting) {
				return {
					action: "duplicate_skipped",
					draftId: raceExisting.id,
					idempotencyKey,
					route,
				};
			}
		}
		throw new Error(
			`connector draft: insert message draft: ${insertResult.error.message}`,
		);
	}

	const draftId = insertResult.data?.id ?? null;
	await recordConnectorResponderRun(admin, input, {
		idempotencyKey,
		connectorVersion,
		response,
		draftId,
		finalizerAction: "created_draft",
		blockedBy,
	});

	return {
		action: "created_draft",
		draftId,
		idempotencyKey,
		route,
		...(blockedBy.length ? { blockedBy } : {}),
	};
};

/**
 * BORD-738: Record a connector draft run that reached a NON-success terminal
 * state (worker failure, connector error, or client-observed timeout) for
 * telemetry. The inbox learns the outcome from the realtime broadcast; this
 * row is the durable audit/telemetry counterpart so failure & timeout rates
 * are queryable alongside successful runs.
 *
 * No migration required — we reuse the existing `responder_runs` columns:
 *   - `run_status = 'failed'`            (already an allowed check value)
 *   - `finalizer_action = 'skipped_no_draft'` (the only non-success value the
 *     existing check constraint allows; the real outcome is carried below)
 *   - `blocked_reasons = ['connector_run_failed' | 'connector_run_timeout']`
 *   - `metadata.outcome = 'failed' | 'timeout'` plus the redacted reason
 *
 * Idempotent on the connector idempotency key: a duplicate failure record
 * (e.g. retry then permanent fail, or a client timeout that races a worker
 * failure) is a soft no-op.
 */
export type ConnectorDraftRunFailureOutcome = "failed" | "timeout";

export type ConnectorDraftRunFailureInput = {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly connectorId: string;
	readonly connectorRunId: string;
	readonly connectorVersion?: string;
	readonly outcome: ConnectorDraftRunFailureOutcome;
	readonly reason?: string | null;
	readonly latencyMs?: number | null;
};

export type ConnectorDraftRunFailureResult = {
	readonly action: "recorded" | "duplicate_skipped";
	readonly runId: string | null;
	readonly idempotencyKey: string;
	readonly outcome: ConnectorDraftRunFailureOutcome;
};

const FAILURE_BLOCKED_REASON: Record<ConnectorDraftRunFailureOutcome, string> =
	{
		failed: "connector_run_failed",
		timeout: "connector_run_timeout",
	};

// ── BORD-740: Draft-with-me (Mode B) artifact persistence ──────────────────
// The interactive "Draft with me" streaming panel produces reasoning/trace
// artifacts + a streamed final draft that the operator can choose to drop into
// the composer. These are NOT message_drafts (Mode B never auto-inserts), so we
// persist them as a workspace-scoped, audit-safe `responder_runs` row for the
// INITIATING operator. No migration is required — every column already exists:
//   - responder_type   = 'response_ai'
//   - trigger_source   = 'draft_with_me'
//   - finalizer_action = 'skipped_no_draft' (Mode B produces no draft row)
//   - route            = 'no_reply'         (no customer-visible draft created)
//   - reviewed_by      = the initiating operator's auth user id (operator-private)
//   - metadata.draftWithMe = { trace, finalDraft, handoffReason, status }
// Idempotent on a per-session key so a double-submit (e.g. unmount + final)
// is a soft no-op.
export const DRAFT_WITH_ME_FINALIZER_VERSION =
	"draft_with_me_panel_v1" as const;
export const DRAFT_WITH_ME_TRIGGER_SOURCE = "draft_with_me" as const;

export type DraftWithMeTraceArtifact = {
	readonly label: string;
	readonly detailType: "event" | "decision";
	readonly status?: "ok" | "warn";
};

export type DraftWithMeArtifactInput = {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	/** Initiating operator's auth user id — keeps the artifacts operator-private. */
	readonly operatorUserId: string;
	/** Stable per-session id so re-posting the same session is idempotent. */
	readonly sessionId: string;
	readonly status: "final" | "error" | "cancelled";
	readonly trace: readonly DraftWithMeTraceArtifact[];
	readonly finalDraft?: string | null;
	readonly handoffReason?: string | null;
	readonly latencyMs?: number | null;
};

export type DraftWithMeArtifactResult = {
	readonly action: "created" | "duplicate_skipped";
	readonly runId: string | null;
	readonly idempotencyKey: string;
};

const createDraftWithMeIdempotencyKey = (input: {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly operatorUserId: string;
	readonly sessionId: string;
}) => {
	const payload = JSON.stringify([
		DRAFT_WITH_ME_FINALIZER_VERSION,
		input.workspaceId,
		input.conversationId,
		input.inboundMessageId,
		input.operatorUserId,
		input.sessionId,
	]);
	return `${DRAFT_WITH_ME_FINALIZER_VERSION}:${createHash("sha256")
		.update(payload)
		.digest("hex")}`;
};

export const recordDraftWithMeArtifactsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: DraftWithMeArtifactInput,
): Promise<DraftWithMeArtifactResult> => {
	const idempotencyKey = createDraftWithMeIdempotencyKey(input);
	const trimmedFinal =
		typeof input.finalDraft === "string" && input.finalDraft.trim()
			? input.finalDraft
			: null;
	const handoffReason =
		typeof input.handoffReason === "string" && input.handoffReason.trim()
			? input.handoffReason
			: null;

	// Use upsert(ignoreDuplicates) on the (workspace_id, idempotency_key)
	// unique constraint instead of a plain INSERT. A double-submit (e.g. the
	// persistence effect firing twice — StrictMode double-invoke, a fast
	// re-render, or two tabs on the same session) is an expected, harmless
	// race here: both requests carry the identical idempotency key, so we
	// only ever want the FIRST one to create a row. A plain INSERT makes
	// Postgres log an ERROR-severity 23505 for the loser before our
	// try/catch below can swallow it — the same class of noisy-but-healthy
	// log line fixed for conversation_label_links / outbox_jobs /
	// webhook_events in #1370. ON CONFLICT DO NOTHING keeps the outcome
	// identical (duplicate_skipped) with zero Postgres-level ERROR log.
	// biome-ignore lint/suspicious/noExplicitAny: responder_runs columns pending generated types refresh.
	const upsertResult = await (admin as any)
		.from("responder_runs")
		.upsert(
			{
				workspace_id: input.workspaceId,
				conversation_id: input.conversationId,
				inbound_message_id: input.inboundMessageId,
				idempotency_key: idempotencyKey,
				responder_type: "response_ai",
				trigger_source: DRAFT_WITH_ME_TRIGGER_SOURCE,
				finalizer_version: DRAFT_WITH_ME_FINALIZER_VERSION,
				provider: "connector",
				run_status: input.status === "error" ? "failed" : "completed",
				// Mode B never manufactures a customer-visible draft row.
				finalizer_action: "skipped_no_draft",
				route: "no_reply",
				intent: `draft_with_me.${input.status}`,
				// Operator-private: only the initiating operator is recorded as the
				// reviewer/owner of these reasoning artifacts.
				reviewed_by: input.operatorUserId,
				handoff_required: Boolean(handoffReason),
				handoff_reason: handoffReason,
				latency_ms: input.latencyMs ?? null,
				metadata: {
					draftWithMe: {
						mode: "draft_with_me",
						status: input.status,
						operatorUserId: input.operatorUserId,
						sessionId: input.sessionId,
						trace: input.trace,
						finalDraft: trimmedFinal,
						handoffReason,
					},
				} as unknown as Json,
				completed_at: new Date().toISOString(),
			},
			{ onConflict: "workspace_id,idempotency_key", ignoreDuplicates: true },
		)
		.select("id");

	if (upsertResult.error) {
		if (isUniqueConstraintViolation(upsertResult.error)) {
			const existing = await findExistingResponderRunByIdempotencyKey(admin, {
				workspaceId: input.workspaceId,
				idempotencyKey,
			});
			return {
				action: "duplicate_skipped",
				runId: existing?.id ?? null,
				idempotencyKey,
			};
		}
		throw new Error(
			`draft-with-me: persist artifacts: ${upsertResult.error.message}`,
		);
	}

	const insertedRow = (upsertResult.data ?? [])[0] as
		| { id?: string }
		| undefined;
	if (insertedRow) {
		return {
			action: "created",
			runId: insertedRow.id ?? null,
			idempotencyKey,
		};
	}

	// ignoreDuplicates hit a conflict: the row exists (this call, or the
	// concurrent one that won the race) but PostgREST's upsert-with-
	// ignoreDuplicates returns an empty body on conflict, so load it back.
	const existing = await findExistingResponderRunByIdempotencyKey(admin, {
		workspaceId: input.workspaceId,
		idempotencyKey,
	});
	return {
		action: "duplicate_skipped",
		runId: existing?.id ?? null,
		idempotencyKey,
	};
};

export const recordConnectorDraftRunFailureInSupabase = async (
	admin: SupabaseClient<Database>,
	input: ConnectorDraftRunFailureInput,
): Promise<ConnectorDraftRunFailureResult> => {
	const connectorVersion =
		input.connectorVersion ?? DEFAULT_CONNECTOR_DRAFT_RUN_VERSION;
	const idempotencyKey = createIdempotencyKey(input);

	const existingRun = await findExistingResponderRunByIdempotencyKey(admin, {
		workspaceId: input.workspaceId,
		idempotencyKey,
	});
	if (existingRun) {
		return {
			action: "duplicate_skipped",
			runId: existingRun.id,
			idempotencyKey,
			outcome: input.outcome,
		};
	}

	const blockedReason = FAILURE_BLOCKED_REASON[input.outcome];
	// biome-ignore lint/suspicious/noExplicitAny: responder_runs connector idempotency columns pending generated types refresh.
	const insertResult = await (admin as any)
		.from("responder_runs")
		.insert({
			workspace_id: input.workspaceId,
			conversation_id: input.conversationId,
			inbound_message_id: input.inboundMessageId,
			idempotency_key: idempotencyKey,
			responder_type: "response_ai",
			trigger_source: `connector:${input.connectorId}`,
			finalizer_version: CONNECTOR_DRAFT_RUN_FINALIZER_VERSION,
			responder_output_version: CONNECTOR_DRAFT_RUN_RESPONSE_V1_VERSION,
			agent_version: connectorVersion,
			provider: "connector",
			model: input.connectorId,
			config_fingerprint: input.connectorId,
			run_status: "failed",
			// `skipped_no_draft` is the only non-success value the existing
			// finalizer_action check constraint allows. The authoritative
			// outcome lives in run_status/blocked_reasons/metadata.
			finalizer_action: "skipped_no_draft",
			route: "no_reply",
			intent: `connector.${input.connectorId}.${input.outcome}`,
			blocked_reasons: [blockedReason],
			handoff_required: false,
			latency_ms: input.latencyMs ?? null,
			error_type: input.outcome ?? null,
			error_message: input.reason ?? null,
			attribution: {
				kind: "connector",
				connectorId: input.connectorId,
				connectorRunId: input.connectorRunId,
				inboundMessageId: input.inboundMessageId,
			} as Json,
			metadata: {
				connectorId: input.connectorId,
				connectorRunId: input.connectorRunId,
				outcome: input.outcome,
				reason: input.reason ?? null,
			} as Json,
			completed_at: new Date().toISOString(),
		})
		.select("id")
		.single();

	if (insertResult.error) {
		if (isUniqueConstraintViolation(insertResult.error)) {
			const raceExisting = await findExistingResponderRunByIdempotencyKey(
				admin,
				{ workspaceId: input.workspaceId, idempotencyKey },
			);
			return {
				action: "duplicate_skipped",
				runId: raceExisting?.id ?? null,
				idempotencyKey,
				outcome: input.outcome,
			};
		}
		throw new Error(
			`connector draft: record failure outcome: ${insertResult.error.message}`,
		);
	}

	return {
		action: "recorded",
		runId: (insertResult.data?.id as string | undefined) ?? null,
		idempotencyKey,
		outcome: input.outcome,
	};
};
