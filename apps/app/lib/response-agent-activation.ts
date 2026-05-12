import type { AgentRow } from "@/app/agents/page";

export type AgentAutomationMode =
	| "off"
	| "draft_only"
	| "after_hours"
	| "campaign_replies";
export type AgentRuntimeKind = "internal" | "external_switchbot";

export type ResponseAgentSettings = {
	readonly runtimeKind: AgentRuntimeKind;
	readonly endpointUrl: string;
	readonly healthPath: string;
	readonly mode: AgentAutomationMode;
	readonly campaignResponderEnabled: boolean;
	readonly afterHoursEnabled: boolean;
	readonly draftOnly: true;
};

export const DEFAULT_GB_AGENT_HEALTH_PATH = "/api/healthz";

export const DEFAULT_RESPONSE_AGENT_SETTINGS: ResponseAgentSettings = {
	runtimeKind: "internal",
	endpointUrl: "",
	healthPath: DEFAULT_GB_AGENT_HEALTH_PATH,
	mode: "off",
	campaignResponderEnabled: false,
	afterHoursEnabled: false,
	draftOnly: true,
};

export const isResponseAgentRecord = (
	value: unknown,
): value is Record<string, unknown> =>
	Boolean(value) && typeof value === "object" && !Array.isArray(value);

const normalizeMode = (value: unknown): AgentAutomationMode =>
	value === "draft_only" ||
	value === "after_hours" ||
	value === "campaign_replies"
		? value
		: "off";

const normalizeRuntimeKind = (value: unknown): AgentRuntimeKind =>
	value === "external_switchbot" ? "external_switchbot" : "internal";

const normalizePath = (value: unknown): string => {
	if (typeof value !== "string") return DEFAULT_GB_AGENT_HEALTH_PATH;
	const trimmed = value.trim();
	if (!trimmed) return DEFAULT_GB_AGENT_HEALTH_PATH;
	return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
};

const normalizeEndpoint = (value: unknown): string =>
	typeof value === "string" ? value.trim() : "";

export const normalizeResponseAgentSettings = (
	value: unknown,
): ResponseAgentSettings => {
	const record = isResponseAgentRecord(value) ? value : {};
	const mode = normalizeMode(record.mode);
	return {
		runtimeKind: normalizeRuntimeKind(record.runtimeKind),
		endpointUrl: normalizeEndpoint(record.endpointUrl),
		healthPath: normalizePath(record.healthPath),
		mode,
		campaignResponderEnabled:
			record.campaignResponderEnabled === true || mode === "campaign_replies",
		afterHoursEnabled:
			record.afterHoursEnabled === true || mode === "after_hours",
		draftOnly: true,
	};
};

export const metadataRecordFromAgent = (
	agent: Pick<AgentRow, "metadata">,
): Record<string, unknown> =>
	isResponseAgentRecord(agent.metadata) ? agent.metadata : {};

export const responseAgentSettingsFromAgent = (
	agent: Pick<AgentRow, "metadata">,
): ResponseAgentSettings =>
	normalizeResponseAgentSettings(metadataRecordFromAgent(agent).responseAgent);

export const withResponseAgentSettings = <T extends { metadata?: unknown }>(
	payload: T,
	settings: ResponseAgentSettings,
): T & { metadata: Record<string, unknown> } => {
	const metadata = isResponseAgentRecord(payload.metadata)
		? { ...payload.metadata }
		: {};
	return {
		...payload,
		metadata: {
			...metadata,
			responseAgent: settings,
		},
	};
};
