import { createHash } from "node:crypto";
import {
	CONNECTOR_DRAFT_RUN_RESPONSE_V1_VERSION,
	type ConnectorDraftRunResponseV1,
	connectorDraftRunResponseV1Schema,
} from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, TablesInsert } from "../../types";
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

	// biome-ignore lint/suspicious/noExplicitAny: connector draft columns pending generated types refresh.
	const insertResult = await (admin as any)
		.from("message_drafts")
		.insert({
			...insertPayload,
			idempotency_key: idempotencyKey,
			inbound_message_id: input.inboundMessageId,
			agent_execution_id: null,
			route: persistRoute,
			intent: intentForConnector(input, response),
			confidence: null,
			handoff_reason: null,
		})
		.select("id")
		.single();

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
