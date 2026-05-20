const GB_AGENT_CONNECTOR_ID = "gb-customer-agent" as const;

export type GbAgentDraftGateMode = "draft_reply" | "human_review_preview";

export type GbAgentDraftGateRecord = {
	readonly route?: string | null;
	readonly metadata?: Record<string, unknown> | null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value && typeof value === "object" && !Array.isArray(value));

const hasGbAgentConnectorMarker = (
	metadata: Record<string, unknown> | null,
) => {
	const connector = isRecord(metadata?.connector) ? metadata.connector : null;
	if (connector?.id === GB_AGENT_CONNECTOR_ID) return true;

	const connectorResponse = isRecord(metadata?.connectorResponse)
		? metadata.connectorResponse
		: null;
	return connectorResponse?.connectorId === GB_AGENT_CONNECTOR_ID;
};

/**
 * Resolves the GB-Agent access mode required to view/act on a draft.
 *
 * This intentionally recognizes both the normalized metadata written by the
 * Switchbord connector finalizer (`metadata.connector.id`) and the raw v1
 * connector response (`metadata.connectorResponse.connectorId`). The latter is
 * important for compatibility with older/variant rows and prevents an access
 * bypass where a GB-Agent draft is clearly present but missing the normalized
 * connector wrapper.
 */
export const resolveGbAgentDraftGateMode = (
	draft: GbAgentDraftGateRecord | null,
): GbAgentDraftGateMode | null => {
	const metadata = isRecord(draft?.metadata) ? draft.metadata : null;
	if (!hasGbAgentConnectorMarker(metadata)) return null;

	const status = typeof metadata?.status === "string" ? metadata.status : null;
	if (draft?.route === "human_review" || status === "human_review") {
		return "human_review_preview";
	}
	return "draft_reply";
};
