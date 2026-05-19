import {
	type createAdminClient,
	readWorkspaceSecret,
	recordConnectorDraftRunInSupabase,
} from "@repo/database";
import {
	CONNECTOR_DRAFT_RUN_REQUEST_V1_VERSION,
	type ConnectorDraftRunRequestV1,
	connectorDraftRunRequestV1Schema,
	connectorDraftRunResponseV1Schema,
	type OutboxJob,
} from "@repo/domain";

const DEFAULT_CONNECTOR_DRAFT_RUN_VERSION = "connector:draft-run:v1" as const;
const GB_AGENT_SECRET_KIND = "gb-agent-tool-surface-token" as const;

type AdminClient = ReturnType<typeof createAdminClient>;

export type ConnectorDraftRunJobPayload = {
	readonly enabled: boolean;
	readonly connectorId: string;
	readonly connectorRunId: string;
	readonly actionId: string;
	readonly endpointUrl?: string;
	readonly expectedEndpointHost: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly channelId?: string | null;
	readonly locale?: string | null;
	readonly labelIds?: readonly string[];
	readonly contact?: {
		readonly id: string;
		readonly displayName?: string;
		readonly phoneE164Redacted?: string;
		readonly locale?: string;
	};
	readonly messages: ReadonlyArray<{
		readonly id: string;
		readonly direction: "inbound" | "outbound" | "internal";
		readonly body: string;
		readonly createdAt: string;
		readonly templateName?: string;
		readonly mediaSummary?: string;
	}>;
	readonly context: {
		readonly campaignId?: string;
		readonly campaignRecipientId?: string;
		readonly allowedActions: ReadonlyArray<"draft_reply" | "human_review">;
		readonly operatorInstructions?: string;
	};
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value && typeof value === "object" && !Array.isArray(value));

const optionalString = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() ? value : undefined;

const parseContact = (
	value: unknown,
): ConnectorDraftRunJobPayload["contact"] | undefined => {
	if (!isRecord(value) || typeof value.id !== "string") return undefined;
	return {
		id: value.id,
		...(optionalString(value.displayName)
			? { displayName: optionalString(value.displayName) }
			: {}),
		...(optionalString(value.phoneE164Redacted)
			? { phoneE164Redacted: optionalString(value.phoneE164Redacted) }
			: {}),
		...(optionalString(value.locale)
			? { locale: optionalString(value.locale) }
			: {}),
	};
};

const parseMessages = (
	value: unknown,
): ConnectorDraftRunJobPayload["messages"] =>
	Array.isArray(value)
		? value.flatMap((message) => {
				if (!isRecord(message)) return [];
				if (
					typeof message.id !== "string" ||
					typeof message.body !== "string" ||
					typeof message.createdAt !== "string" ||
					(message.direction !== "inbound" &&
						message.direction !== "outbound" &&
						message.direction !== "internal")
				) {
					return [];
				}
				return [
					{
						id: message.id,
						direction: message.direction,
						body: message.body,
						createdAt: message.createdAt,
						...(optionalString(message.templateName)
							? { templateName: optionalString(message.templateName) }
							: {}),
						...(optionalString(message.mediaSummary)
							? { mediaSummary: optionalString(message.mediaSummary) }
							: {}),
					},
				];
			})
		: [];

const allowedAction = (
	value: unknown,
): value is "draft_reply" | "human_review" =>
	value === "draft_reply" || value === "human_review";

const parseContext = (
	value: unknown,
): ConnectorDraftRunJobPayload["context"] => {
	const record = isRecord(value) ? value : {};
	const allowedActions = Array.isArray(record.allowedActions)
		? record.allowedActions.filter(allowedAction)
		: [];
	return {
		...(optionalString(record.campaignId)
			? { campaignId: optionalString(record.campaignId) }
			: {}),
		...(optionalString(record.campaignRecipientId)
			? { campaignRecipientId: optionalString(record.campaignRecipientId) }
			: {}),
		allowedActions:
			allowedActions.length > 0 ? allowedActions : ["draft_reply"],
		...(optionalString(record.operatorInstructions)
			? { operatorInstructions: optionalString(record.operatorInstructions) }
			: {}),
	};
};

export const parseConnectorDraftRunJobPayload = (
	payload: unknown,
): ConnectorDraftRunJobPayload => {
	const record = isRecord(payload) ? payload : {};
	return {
		enabled: record.enabled === true,
		connectorId: optionalString(record.connectorId) ?? "",
		connectorRunId: optionalString(record.connectorRunId) ?? "",
		actionId: optionalString(record.actionId) ?? "draft.run",
		...(optionalString(record.endpointUrl)
			? { endpointUrl: optionalString(record.endpointUrl) }
			: {}),
		expectedEndpointHost: optionalString(record.expectedEndpointHost) ?? "",
		conversationId: optionalString(record.conversationId) ?? "",
		inboundMessageId: optionalString(record.inboundMessageId) ?? "",
		...(optionalString(record.channelId)
			? { channelId: optionalString(record.channelId) }
			: {}),
		...(optionalString(record.locale)
			? { locale: optionalString(record.locale) }
			: {}),
		...(Array.isArray(record.labelIds)
			? {
					labelIds: record.labelIds.filter(
						(id): id is string => typeof id === "string",
					),
				}
			: {}),
		...(parseContact(record.contact)
			? { contact: parseContact(record.contact) }
			: {}),
		messages: parseMessages(record.messages),
		context: parseContext(record.context),
	};
};

const isMaskedPhone = (value: string | undefined) =>
	value === undefined ||
	(/[*•xX]/.test(value) && value.replace(/\D/g, "").length <= 6);

const safeContact = (contact: ConnectorDraftRunJobPayload["contact"]) =>
	contact && isMaskedPhone(contact.phoneE164Redacted) ? contact : undefined;

const validateEndpoint = (payload: ConnectorDraftRunJobPayload) => {
	if (!payload.expectedEndpointHost) {
		throw new Error("connector.draft_run missing trusted endpoint host");
	}
	let url: URL;
	try {
		url = new URL(
			payload.endpointUrl ??
				`https://${payload.expectedEndpointHost}/api/agent/draft-run`,
		);
	} catch {
		throw new Error("connector.draft_run invalid endpointUrl");
	}
	if (
		url.protocol !== "https:" ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	) {
		throw new Error("connector.draft_run invalid endpointUrl");
	}
	if (url.host !== payload.expectedEndpointHost) {
		throw new Error("connector.draft_run endpoint host mismatch");
	}
	return url.toString();
};

const validatePayloadBeforeSecretRead = (
	payload: ConnectorDraftRunJobPayload,
) => {
	validateEndpoint(payload);
	if (
		!payload.connectorId ||
		!payload.connectorRunId ||
		!payload.conversationId ||
		!payload.inboundMessageId
	) {
		throw new Error("connector.draft_run missing required identifiers");
	}
	if (
		payload.contact?.phoneE164Redacted &&
		!isMaskedPhone(payload.contact.phoneE164Redacted)
	) {
		throw new Error("connector.draft_run raw phone context rejected");
	}
};

const buildRequest = (
	job: OutboxJob,
	payload: ConnectorDraftRunJobPayload,
): ConnectorDraftRunRequestV1 =>
	connectorDraftRunRequestV1Schema.parse({
		version: CONNECTOR_DRAFT_RUN_REQUEST_V1_VERSION,
		connectorId: payload.connectorId,
		actionId: payload.actionId,
		runId: payload.connectorRunId,
		workspaceId: job.workspaceId,
		conversation: {
			id: payload.conversationId,
			channel: {
				provider: "whatsapp",
				...(payload.channelId ? { id: payload.channelId } : {}),
			},
			...(payload.locale ? { locale: payload.locale } : {}),
			...(payload.labelIds ? { labelIds: payload.labelIds } : {}),
		},
		...(safeContact(payload.contact)
			? { contact: safeContact(payload.contact) }
			: {}),
		messages: payload.messages,
		context: {
			...payload.context,
			allowedActions: payload.context.allowedActions.filter(
				(action) => action === "draft_reply" || action === "human_review",
			),
		},
	});

export const runConnectorDraftRunJob = async (input: {
	readonly admin: AdminClient;
	readonly job: OutboxJob;
	readonly payload: ConnectorDraftRunJobPayload;
	readonly signal?: AbortSignal;
}): Promise<{ readonly jobType: string; readonly summary: string }> => {
	const { admin, job, payload } = input;
	if (payload.enabled !== true) {
		return {
			jobType: job.jobType,
			summary: `connector.draft_run disabled for job ${job.id}`,
		};
	}
	validatePayloadBeforeSecretRead(payload);
	const endpointUrl = validateEndpoint(payload);
	const token = await readWorkspaceSecret({
		workspaceId: job.workspaceId,
		kind: GB_AGENT_SECRET_KIND,
	});
	if (!token) {
		throw new Error(
			`connector.draft_run job ${job.id}: missing connector token for ${payload.connectorId}`,
		);
	}

	const request = buildRequest(job, payload);
	const started = Date.now();
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 30_000);
	input.signal?.addEventListener("abort", () => controller.abort(), {
		once: true,
	});
	let connectorResponse: ReturnType<
		typeof connectorDraftRunResponseV1Schema.parse
	>;
	try {
		const response = await fetch(endpointUrl, {
			method: "POST",
			redirect: "error",
			signal: controller.signal,
			headers: {
				Authorization: `Bearer ${token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(request),
		});
		if (!response.ok) {
			throw new Error(
				`connector.draft_run job ${job.id}: connector responded ${response.status}`,
			);
		}
		connectorResponse = connectorDraftRunResponseV1Schema.parse(
			await response.json(),
		);
	} finally {
		clearTimeout(timeout);
	}

	if (connectorResponse.connectorId !== payload.connectorId) {
		throw new Error(
			`connector.draft_run job ${job.id}: response connectorId mismatch`,
		);
	}
	if (connectorResponse.runId !== payload.connectorRunId) {
		throw new Error(
			`connector.draft_run job ${job.id}: response runId mismatch`,
		);
	}
	if (input.signal?.aborted) {
		throw new Error(
			`connector.draft_run job ${job.id}: aborted before persistence`,
		);
	}

	const result = await recordConnectorDraftRunInSupabase(admin, {
		workspaceId: job.workspaceId,
		conversationId: payload.conversationId,
		inboundMessageId: payload.inboundMessageId,
		connectorId: payload.connectorId,
		connectorRunId: payload.connectorRunId,
		connectorVersion: DEFAULT_CONNECTOR_DRAFT_RUN_VERSION,
		response: connectorResponse,
		latencyMs: Date.now() - started,
	});

	return {
		jobType: job.jobType,
		summary: `connector.draft_run ${result.action} connector=${payload.connectorId} inbound=${payload.inboundMessageId} draft=${result.draftId ?? "none"}`,
	};
};
