import { createHmac } from "node:crypto";

import { resolveProviderApiVersion } from "./index";

const META_GRAPH_BASE = "https://graph.facebook.com";

const WABA_DETAIL_FIELDS = [
	"id",
	"name",
	"currency",
	"timezone_id",
	"message_template_namespace",
	"owner_business_info",
] as const;

const WHATSAPP_BUSINESS_MANAGEMENT_SCOPE = "whatsapp_business_management";

type FetchFn = typeof globalThis.fetch;

type JsonRecord = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ExchangeEmbeddedSignupCodeInput {
	readonly code: string;
	readonly appId: string;
	readonly appSecret: string;
	readonly apiVersion?: string;
	readonly fetchFn?: FetchFn;
}

export interface ExchangeEmbeddedSignupCodeResult {
	readonly accessToken: string;
	readonly tokenType?: string;
	readonly expiresIn?: number;
}

export interface DebugTokenInput {
	readonly inputToken: string;
	readonly appId: string;
	readonly appSecret: string;
	readonly apiVersion?: string;
	readonly fetchFn?: FetchFn;
}

export interface DebugTokenGranularScope {
	readonly scope: string;
	readonly targetIds: readonly string[];
}

export interface DebugTokenResult {
	readonly isValid: boolean;
	readonly appId?: string;
	readonly scopes: readonly string[];
	readonly granularScopes: readonly DebugTokenGranularScope[];
	readonly expiresAt?: number;
	readonly dataAccessExpiresAt?: number;
	readonly grantedWabaIds: readonly string[];
}

export interface GetWabaDetailsInput {
	readonly wabaId: string;
	readonly accessToken: string;
	readonly appSecret: string;
	readonly apiVersion?: string;
	readonly fetchFn?: FetchFn;
}

export interface MetaWabaDetails {
	readonly id: string;
	readonly name?: string;
	readonly currency?: string;
	readonly timezone_id?: string;
	readonly message_template_namespace?: string;
	readonly owner_business_info?: JsonRecord;
	readonly [key: string]: unknown;
}

export interface SubscribeAppToWabaInput {
	readonly wabaId: string;
	readonly accessToken: string;
	readonly appSecret: string;
	readonly overrideCallbackUri?: string;
	readonly verifyToken?: string;
	readonly apiVersion?: string;
	readonly fetchFn?: FetchFn;
}

export interface MetaSubscribedAppsOperationResult {
	readonly success?: boolean;
	readonly [key: string]: unknown;
}

export interface ListSubscribedAppsInput {
	readonly wabaId: string;
	readonly accessToken: string;
	readonly appSecret: string;
	readonly apiVersion?: string;
	readonly fetchFn?: FetchFn;
}

export interface MetaSubscribedApp {
	readonly whatsapp_business_api_data?: JsonRecord;
	readonly override_callback_uri?: string;
	readonly [key: string]: unknown;
}

export interface MetaSubscribedAppsListResponse {
	readonly data: readonly MetaSubscribedApp[];
	readonly paging?: unknown;
}

// ---------------------------------------------------------------------------
// Error type (mirrors MetaPhoneNumberApiError)
// ---------------------------------------------------------------------------

export class MetaOnboardingApiError extends Error {
	readonly httpStatus: number;
	readonly code?: number;
	readonly subcode?: number;
	readonly fbtraceId?: string;
	readonly raw: unknown;

	constructor(input: {
		readonly message: string;
		readonly httpStatus: number;
		readonly code?: number;
		readonly subcode?: number;
		readonly fbtraceId?: string;
		readonly raw: unknown;
	}) {
		super(input.message);
		this.name = "MetaOnboardingApiError";
		this.httpStatus = input.httpStatus;
		this.code = input.code;
		this.subcode = input.subcode;
		this.fbtraceId = input.fbtraceId;
		this.raw = input.raw;
	}
}

// ---------------------------------------------------------------------------
// Internal helpers (mirror phone-numbers.ts conventions)
// ---------------------------------------------------------------------------

const asRecord = (value: unknown): JsonRecord | null =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as JsonRecord)
		: null;

const asString = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim().length > 0
		? value.trim()
		: undefined;

const asArray = (value: unknown): readonly unknown[] =>
	Array.isArray(value) ? value : [];

const asPositiveInteger = (value: unknown): number | undefined => {
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		return Math.floor(value);
	}
	if (typeof value === "string") {
		const normalized = value.trim();
		if (/^\d+$/.test(normalized)) {
			const parsed = Number(normalized);
			return parsed > 0 ? parsed : undefined;
		}
	}
	return undefined;
};

const asFiniteNumber = (value: unknown): number | undefined => {
	if (typeof value === "number" && Number.isFinite(value)) {
		return value;
	}
	if (typeof value === "string") {
		const normalized = value.trim();
		if (/^-?\d+$/.test(normalized)) {
			const parsed = Number(normalized);
			return Number.isFinite(parsed) ? parsed : undefined;
		}
	}
	return undefined;
};

const graphUrl = (path: string, apiVersion?: string): string =>
	`${META_GRAPH_BASE}/${apiVersion ?? resolveProviderApiVersion()}/${path}`;

const authHeaders = (accessToken: string): HeadersInit => ({
	Authorization: `Bearer ${accessToken}`,
});

const jsonHeaders = (accessToken: string): HeadersInit => ({
	...authHeaders(accessToken),
	"Content-Type": "application/json",
});

const readJsonSafely = async (response: Response): Promise<unknown> => {
	try {
		return await response.json();
	} catch {
		return await response.text().catch(() => undefined);
	}
};

/**
 * Build a MetaOnboardingApiError from a raw error record. Only Meta's own
 * message/code/subcode/fbtrace_id are surfaced — never the token, secret, or
 * appsecret_proof (none of those are present in `errorRecord`).
 */
const toOnboardingError = (
	errorRecord: JsonRecord | null,
	httpStatus: number,
	raw: unknown,
): MetaOnboardingApiError =>
	new MetaOnboardingApiError({
		message:
			asString(errorRecord?.message) ??
			`Meta onboarding API error (HTTP ${httpStatus})`,
		httpStatus,
		code: asPositiveInteger(errorRecord?.code),
		subcode: asPositiveInteger(errorRecord?.error_subcode),
		fbtraceId: asString(errorRecord?.fbtrace_id),
		raw,
	});

const requestJson = async <T>(
	url: string,
	init: RequestInit,
	fetchFn: FetchFn,
): Promise<T> => {
	const response = await fetchFn(url, init);
	if (!response.ok) {
		const raw = await readJsonSafely(response);
		const error = asRecord(raw)?.error;
		const errorRecord = asRecord(error) ?? asRecord(raw);
		throw toOnboardingError(errorRecord, response.status, raw);
	}
	const body = await readJsonSafely(response);
	const bodyError = asRecord(body)?.error;
	if (bodyError) {
		throw toOnboardingError(asRecord(bodyError), response.status, body);
	}
	return body as T;
};

const assertRequired = (value: string, errorCode: string): string => {
	const normalized = value.trim();
	if (!normalized) throw new Error(errorCode);
	return normalized;
};

// ---------------------------------------------------------------------------
// 1. appSecretProof
// ---------------------------------------------------------------------------

/**
 * Compute the Meta `appsecret_proof`: an HMAC-SHA256 (hex) of the access token
 * keyed by the app secret. Deterministic for a given (accessToken, appSecret).
 */
export const appSecretProof = (
	accessToken: string,
	appSecret: string,
): string => createHmac("sha256", appSecret).update(accessToken).digest("hex");

// ---------------------------------------------------------------------------
// 2. exchangeEmbeddedSignupCode
// ---------------------------------------------------------------------------

export const exchangeEmbeddedSignupCode = async (
	input: ExchangeEmbeddedSignupCodeInput,
): Promise<ExchangeEmbeddedSignupCodeResult> => {
	const code = assertRequired(input.code, "code_required");
	const appId = assertRequired(input.appId, "app_id_required");
	const appSecret = assertRequired(input.appSecret, "app_secret_required");
	const fetchFn = input.fetchFn ?? globalThis.fetch;

	const params = new URLSearchParams({
		client_id: appId,
		client_secret: appSecret,
		code,
	});

	const body = await requestJson<JsonRecord>(
		`${graphUrl("oauth/access_token", input.apiVersion)}?${params.toString()}`,
		{ method: "GET" },
		fetchFn,
	);

	const accessToken = asString(body.access_token);
	if (!accessToken) {
		throw new MetaOnboardingApiError({
			message: "Meta did not return an access token",
			httpStatus: 200,
			raw: body,
		});
	}

	return {
		accessToken,
		tokenType: asString(body.token_type),
		expiresIn: asPositiveInteger(body.expires_in),
	};
};

// ---------------------------------------------------------------------------
// 3. debugToken
// ---------------------------------------------------------------------------

const parseGranularScopes = (
	value: unknown,
): readonly DebugTokenGranularScope[] => {
	const result: DebugTokenGranularScope[] = [];
	for (const entry of asArray(value)) {
		const record = asRecord(entry);
		const scope = asString(record?.scope);
		if (!record || !scope) continue;
		const targetIds: string[] = [];
		for (const target of asArray(record.target_ids)) {
			const targetId = asString(target);
			if (targetId) targetIds.push(targetId);
		}
		result.push({ scope, targetIds });
	}
	return result;
};

export const debugToken = async (
	input: DebugTokenInput,
): Promise<DebugTokenResult> => {
	const inputToken = assertRequired(input.inputToken, "input_token_required");
	const appId = assertRequired(input.appId, "app_id_required");
	const appSecret = assertRequired(input.appSecret, "app_secret_required");
	const fetchFn = input.fetchFn ?? globalThis.fetch;

	const params = new URLSearchParams({
		input_token: inputToken,
		access_token: `${appId}|${appSecret}`,
	});

	const body = await requestJson<JsonRecord>(
		`${graphUrl("debug_token", input.apiVersion)}?${params.toString()}`,
		{ method: "GET" },
		fetchFn,
	);

	const data = asRecord(body.data) ?? {};

	const scopes: string[] = [];
	for (const scope of asArray(data.scopes)) {
		const normalized = asString(scope);
		if (normalized) scopes.push(normalized);
	}

	const granularScopes = parseGranularScopes(data.granular_scopes);

	const grantedWabaIds: string[] = [];
	for (const entry of granularScopes) {
		if (entry.scope === WHATSAPP_BUSINESS_MANAGEMENT_SCOPE) {
			for (const targetId of entry.targetIds) {
				if (!grantedWabaIds.includes(targetId)) {
					grantedWabaIds.push(targetId);
				}
			}
		}
	}

	return {
		isValid: data.is_valid === true,
		appId: asString(data.app_id),
		scopes,
		granularScopes,
		expiresAt: asFiniteNumber(data.expires_at),
		dataAccessExpiresAt: asFiniteNumber(data.data_access_expires_at),
		grantedWabaIds,
	};
};

// ---------------------------------------------------------------------------
// 4. getWabaDetails
// ---------------------------------------------------------------------------

export const getWabaDetails = async (
	input: GetWabaDetailsInput,
): Promise<MetaWabaDetails> => {
	const wabaId = assertRequired(input.wabaId, "waba_id_required");
	const accessToken = assertRequired(
		input.accessToken,
		"access_token_required",
	);
	const appSecret = assertRequired(input.appSecret, "app_secret_required");
	const fetchFn = input.fetchFn ?? globalThis.fetch;

	const params = new URLSearchParams({
		fields: WABA_DETAIL_FIELDS.join(","),
		appsecret_proof: appSecretProof(accessToken, appSecret),
	});

	const body = await requestJson<JsonRecord>(
		`${graphUrl(
			encodeURIComponent(wabaId),
			input.apiVersion,
		)}?${params.toString()}`,
		{
			method: "GET",
			headers: authHeaders(accessToken),
		},
		fetchFn,
	);

	return body as MetaWabaDetails;
};

// ---------------------------------------------------------------------------
// 5. subscribeAppToWaba
// ---------------------------------------------------------------------------

export const subscribeAppToWaba = async (
	input: SubscribeAppToWabaInput,
): Promise<MetaSubscribedAppsOperationResult> => {
	const wabaId = assertRequired(input.wabaId, "waba_id_required");
	const accessToken = assertRequired(
		input.accessToken,
		"access_token_required",
	);
	const appSecret = assertRequired(input.appSecret, "app_secret_required");
	const fetchFn = input.fetchFn ?? globalThis.fetch;

	const params = new URLSearchParams({
		appsecret_proof: appSecretProof(accessToken, appSecret),
	});

	const overrideCallbackUri = input.overrideCallbackUri?.trim();
	const verifyToken = input.verifyToken?.trim();
	const includeOverride = Boolean(overrideCallbackUri && verifyToken);

	const requestBody: JsonRecord = includeOverride
		? {
				override_callback_uri: overrideCallbackUri,
				verify_token: verifyToken,
			}
		: {};

	return requestJson<MetaSubscribedAppsOperationResult>(
		`${graphUrl(
			`${encodeURIComponent(wabaId)}/subscribed_apps`,
			input.apiVersion,
		)}?${params.toString()}`,
		{
			method: "POST",
			headers: jsonHeaders(accessToken),
			body: JSON.stringify(requestBody),
		},
		fetchFn,
	);
};

// ---------------------------------------------------------------------------
// 6. listSubscribedApps
// ---------------------------------------------------------------------------

export const listSubscribedApps = async (
	input: ListSubscribedAppsInput,
): Promise<MetaSubscribedAppsListResponse> => {
	const wabaId = assertRequired(input.wabaId, "waba_id_required");
	const accessToken = assertRequired(
		input.accessToken,
		"access_token_required",
	);
	const appSecret = assertRequired(input.appSecret, "app_secret_required");
	const fetchFn = input.fetchFn ?? globalThis.fetch;

	const params = new URLSearchParams({
		appsecret_proof: appSecretProof(accessToken, appSecret),
	});

	const body = await requestJson<JsonRecord>(
		`${graphUrl(
			`${encodeURIComponent(wabaId)}/subscribed_apps`,
			input.apiVersion,
		)}?${params.toString()}`,
		{
			method: "GET",
			headers: authHeaders(accessToken),
		},
		fetchFn,
	);

	const data: MetaSubscribedApp[] = [];
	for (const item of asArray(body.data)) {
		const record = asRecord(item);
		if (record) data.push(record as MetaSubscribedApp);
	}

	return { data, paging: body.paging };
};
