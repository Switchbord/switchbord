import { resolveProviderApiVersion } from "./index";

const META_GRAPH_BASE = "https://graph.facebook.com";

type FetchFn = typeof globalThis.fetch;

export type MetaFlowCategory =
	| "SIGN_UP"
	| "SIGN_IN"
	| "APPOINTMENT_BOOKING"
	| "LEAD_GENERATION"
	| "CONTACT_US"
	| "CUSTOMER_SUPPORT"
	| "SURVEY"
	| "OTHER"
	| string;

export interface MetaFlowRecord {
	readonly id: string;
	readonly name?: string;
	readonly status?: string;
	readonly categories?: readonly string[];
	readonly validation_errors?: unknown;
	readonly preview_url?: string;
	readonly [key: string]: unknown;
}

export interface MetaFlowListResponse {
	readonly data: readonly MetaFlowRecord[];
	readonly paging?: unknown;
}

export class MetaFlowApiError extends Error {
	readonly code?: number;
	readonly subcode?: number;
	readonly fbtraceId?: string;
	readonly raw: unknown;

	constructor(input: {
		readonly message: string;
		readonly code?: number;
		readonly subcode?: number;
		readonly fbtraceId?: string;
		readonly raw: unknown;
	}) {
		super(input.message);
		this.name = "MetaFlowApiError";
		this.code = input.code;
		this.subcode = input.subcode;
		this.fbtraceId = input.fbtraceId;
		this.raw = input.raw;
	}
}

const metaUrl = (path: string) =>
	`${META_GRAPH_BASE}/${resolveProviderApiVersion()}/${path}`;

const authHeaders = (token: string) => ({ Authorization: `Bearer ${token}` });

const jsonHeaders = (token: string) => ({
	...authHeaders(token),
	"Content-Type": "application/json",
});

const asRecord = (value: unknown): Record<string, unknown> | null =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const readJsonSafely = async (response: Response): Promise<unknown> => {
	try {
		return await response.json();
	} catch {
		return await response.text().catch(() => undefined);
	}
};

const throwMetaFlowError = async (response: Response): Promise<never> => {
	const raw = await readJsonSafely(response);
	const error = asRecord(raw)?.error;
	const errorRecord = asRecord(error) ?? asRecord(raw);
	const message =
		(typeof errorRecord?.message === "string" && errorRecord.message) ||
		`Meta Flow API error (HTTP ${response.status})`;

	throw new MetaFlowApiError({
		message,
		code: typeof errorRecord?.code === "number" ? errorRecord.code : undefined,
		subcode:
			typeof errorRecord?.error_subcode === "number"
				? errorRecord.error_subcode
				: undefined,
		fbtraceId:
			typeof errorRecord?.fbtrace_id === "string"
				? errorRecord.fbtrace_id
				: undefined,
		raw,
	});
};

const requestJson = async <T>(
	url: string,
	init: RequestInit,
	fetchFn: FetchFn,
): Promise<T> => {
	const response = await fetchFn(url, init);
	if (!response.ok) {
		await throwMetaFlowError(response);
	}
	return (await readJsonSafely(response)) as T;
};

export const createMetaFlow = async (input: {
	readonly wabaId: string;
	readonly token: string;
	readonly name: string;
	readonly categories: readonly MetaFlowCategory[];
	readonly flowJson?: unknown;
	readonly publish?: boolean;
	readonly endpointUri?: string;
	readonly cloneFlowId?: string;
	readonly fetchFn?: FetchFn;
}): Promise<MetaFlowRecord> => {
	const fetchFn = input.fetchFn ?? globalThis.fetch;
	return requestJson<MetaFlowRecord>(
		metaUrl(`${input.wabaId}/flows`),
		{
			method: "POST",
			headers: jsonHeaders(input.token),
			body: JSON.stringify({
				name: input.name,
				categories: input.categories,
				...(input.flowJson ? { flow_json: input.flowJson } : {}),
				...(input.publish !== undefined ? { publish: input.publish } : {}),
				...(input.endpointUri ? { endpoint_uri: input.endpointUri } : {}),
				...(input.cloneFlowId ? { clone_flow_id: input.cloneFlowId } : {}),
			}),
		},
		fetchFn,
	);
};

export const listMetaFlows = async (input: {
	readonly wabaId: string;
	readonly token: string;
	readonly fetchFn?: FetchFn;
}): Promise<MetaFlowListResponse> => {
	const fetchFn = input.fetchFn ?? globalThis.fetch;
	const params = new URLSearchParams({
		fields: "id,name,status,categories,validation_errors,preview_url",
		limit: "100",
	});
	return requestJson<MetaFlowListResponse>(
		`${metaUrl(`${input.wabaId}/flows`)}?${params.toString()}`,
		{ method: "GET", headers: authHeaders(input.token) },
		fetchFn,
	);
};

export const getMetaFlow = async (input: {
	readonly flowId: string;
	readonly token: string;
	readonly fetchFn?: FetchFn;
}): Promise<MetaFlowRecord> => {
	const fetchFn = input.fetchFn ?? globalThis.fetch;
	const params = new URLSearchParams({
		fields:
			"id,name,status,categories,validation_errors,preview_url,flow_json,updated_time",
	});
	return requestJson<MetaFlowRecord>(
		`${metaUrl(input.flowId)}?${params.toString()}`,
		{ method: "GET", headers: authHeaders(input.token) },
		fetchFn,
	);
};

export const updateMetaFlow = async (input: {
	readonly flowId: string;
	readonly token: string;
	readonly name?: string;
	readonly categories?: readonly MetaFlowCategory[];
	readonly endpointUri?: string | null;
	readonly applicationId?: string | null;
	readonly fetchFn?: FetchFn;
}): Promise<unknown> => {
	const fetchFn = input.fetchFn ?? globalThis.fetch;
	return requestJson<unknown>(
		metaUrl(input.flowId),
		{
			method: "POST",
			headers: jsonHeaders(input.token),
			body: JSON.stringify({
				...(input.name ? { name: input.name } : {}),
				...(input.categories ? { categories: input.categories } : {}),
				...(input.endpointUri !== undefined
					? { endpoint_uri: input.endpointUri }
					: {}),
				...(input.applicationId !== undefined
					? { application_id: input.applicationId }
					: {}),
			}),
		},
		fetchFn,
	);
};

export const uploadMetaFlowJson = async (input: {
	readonly flowId: string;
	readonly token: string;
	readonly flowJson: unknown;
	readonly fetchFn?: FetchFn;
}): Promise<unknown> => {
	const fetchFn = input.fetchFn ?? globalThis.fetch;
	const formData = new FormData();
	const flowJsonBlob = new Blob([JSON.stringify(input.flowJson)], {
		type: "application/json",
	});
	formData.append("file", flowJsonBlob, "flow.json");
	formData.append("name", "flow.json");
	formData.append("asset_type", "FLOW_JSON");

	return requestJson<unknown>(
		metaUrl(`${input.flowId}/assets`),
		{
			method: "POST",
			headers: authHeaders(input.token),
			body: formData,
		},
		fetchFn,
	);
};

export const publishMetaFlow = async (input: {
	readonly flowId: string;
	readonly token: string;
	readonly fetchFn?: FetchFn;
}): Promise<unknown> => {
	const fetchFn = input.fetchFn ?? globalThis.fetch;
	return requestJson<unknown>(
		metaUrl(`${input.flowId}/publish`),
		{ method: "POST", headers: authHeaders(input.token) },
		fetchFn,
	);
};

export const getMetaFlowPreview = async (input: {
	readonly flowId: string;
	readonly token: string;
	readonly invalidate?: boolean;
	readonly fetchFn?: FetchFn;
}): Promise<MetaFlowRecord> => {
	const fetchFn = input.fetchFn ?? globalThis.fetch;
	const params = new URLSearchParams({
		fields: `preview.invalidate(${input.invalidate === true ? "true" : "false"})`,
	});
	return requestJson<MetaFlowRecord>(
		`${metaUrl(input.flowId)}?${params.toString()}`,
		{ method: "GET", headers: authHeaders(input.token) },
		fetchFn,
	);
};

export const deleteMetaFlow = async (input: {
	readonly flowId: string;
	readonly token: string;
	readonly fetchFn?: FetchFn;
}): Promise<unknown> => {
	const fetchFn = input.fetchFn ?? globalThis.fetch;
	return requestJson<unknown>(
		metaUrl(input.flowId),
		{ method: "DELETE", headers: authHeaders(input.token) },
		fetchFn,
	);
};

export const deprecateMetaFlow = async (input: {
	readonly flowId: string;
	readonly token: string;
	readonly fetchFn?: FetchFn;
}): Promise<unknown> => {
	const fetchFn = input.fetchFn ?? globalThis.fetch;
	return requestJson<unknown>(
		metaUrl(`${input.flowId}/deprecate`),
		{ method: "POST", headers: authHeaders(input.token) },
		fetchFn,
	);
};
