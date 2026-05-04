import { resolveProviderApiVersion } from "./index";

const META_GRAPH_BASE = "https://graph.facebook.com";
const DEFAULT_PHONE_NUMBER_CAP = 2;

const WABA_PHONE_NUMBER_FIELDS = [
	"id",
	"display_phone_number",
	"verified_name",
	"quality_rating",
	"code_verification_status",
	"name_status",
	"messaging_limit_tier",
	"throughput",
] as const;

type FetchFn = typeof globalThis.fetch;

type JsonRecord = Record<string, unknown>;

export interface MetaWabaPhoneNumber {
	readonly id: string;
	readonly display_phone_number?: string;
	readonly verified_name?: string;
	readonly quality_rating?: string;
	readonly code_verification_status?: string;
	readonly name_status?: string;
	readonly messaging_limit_tier?: string;
	readonly throughput?: string | JsonRecord;
}

export interface MetaWabaPhoneNumberListResponse {
	readonly data: readonly MetaWabaPhoneNumber[];
	readonly paging?: unknown;
}

type RawMetaWabaPhoneNumberListResponse = {
	readonly data?: readonly unknown[];
	readonly paging?: { readonly next?: unknown };
};

export interface MetaWabaPhoneNumberAddInput {
	readonly wabaId: string;
	readonly accessToken: string;
	readonly cc: string;
	readonly phoneNumber: string;
	readonly verifiedName?: string;
	readonly migratePhoneNumber?: boolean;
	readonly apiVersion?: string;
	readonly fetchFn?: FetchFn;
}

export interface MetaWabaPhoneNumberAddResult {
	readonly id?: string;
	readonly success?: boolean;
	readonly [key: string]: unknown;
}

export interface MetaPhoneNumberCodeRequestInput {
	readonly phoneNumberId: string;
	readonly accessToken: string;
	readonly codeMethod: "SMS" | "VOICE" | string;
	readonly language?: string;
	readonly apiVersion?: string;
	readonly fetchFn?: FetchFn;
}

export interface MetaPhoneNumberCodeVerifyInput {
	readonly phoneNumberId: string;
	readonly accessToken: string;
	readonly code: string;
	readonly apiVersion?: string;
	readonly fetchFn?: FetchFn;
}

export interface MetaPhoneNumberRegisterInput {
	readonly phoneNumberId: string;
	readonly accessToken: string;
	readonly pin?: string;
	readonly apiVersion?: string;
	readonly fetchFn?: FetchFn;
}

export interface MetaPhoneNumberOperationResult {
	readonly success?: boolean;
	readonly [key: string]: unknown;
}

export interface MetaPhoneNumberCapLimits {
	readonly perBusiness?: number;
	readonly perWaba?: number;
}

export type MetaPhoneNumberCapSource =
	| "business_capability_update"
	| "assumed_default";

export type MetaPhoneNumberCapAppliesTo =
	| "business"
	| "waba"
	| "assumed_default";

export interface MetaPhoneNumberCapAwareness {
	readonly currentCount: number;
	readonly knownLimit?: number;
	readonly assumedDefaultLimit?: number;
	readonly nearLimit: boolean;
	readonly atOrAboveLimit: boolean;
	readonly source: MetaPhoneNumberCapSource;
	readonly appliesTo: MetaPhoneNumberCapAppliesTo;
	readonly limits?: MetaPhoneNumberCapLimits;
	readonly warning?: string;
}

export class MetaPhoneNumberApiError extends Error {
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
		this.name = "MetaPhoneNumberApiError";
		this.httpStatus = input.httpStatus;
		this.code = input.code;
		this.subcode = input.subcode;
		this.fbtraceId = input.fbtraceId;
		this.raw = input.raw;
	}
}

const asRecord = (value: unknown): JsonRecord | null =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as JsonRecord)
		: null;

const asString = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim().length > 0
		? value.trim()
		: undefined;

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

const normalizeThroughput = (
	value: unknown,
): string | JsonRecord | undefined => {
	const throughputString = asString(value);
	if (throughputString) return throughputString;
	const throughputRecord = asRecord(value);
	return throughputRecord ?? undefined;
};

const normalizePhoneNumberRecord = (
	record: unknown,
): MetaWabaPhoneNumber | null => {
	const raw = asRecord(record);
	const id = asString(raw?.id);
	if (!raw || !id) return null;

	return {
		id,
		display_phone_number: asString(raw.display_phone_number),
		verified_name: asString(raw.verified_name),
		quality_rating: asString(raw.quality_rating),
		code_verification_status: asString(raw.code_verification_status),
		name_status: asString(raw.name_status),
		messaging_limit_tier: asString(raw.messaging_limit_tier),
		throughput: normalizeThroughput(raw.throughput),
	};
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

const throwMetaPhoneNumberError = async (
	response: Response,
): Promise<never> => {
	const raw = await readJsonSafely(response);
	const error = asRecord(raw)?.error;
	const errorRecord = asRecord(error) ?? asRecord(raw);
	const message =
		asString(errorRecord?.message) ??
		`Meta phone number API error (HTTP ${response.status})`;

	throw new MetaPhoneNumberApiError({
		message,
		httpStatus: response.status,
		code: asPositiveInteger(errorRecord?.code),
		subcode: asPositiveInteger(errorRecord?.error_subcode),
		fbtraceId: asString(errorRecord?.fbtrace_id),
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
		await throwMetaPhoneNumberError(response);
	}
	const body = await readJsonSafely(response);
	const bodyError = asRecord(body)?.error;
	if (bodyError) {
		throw new MetaPhoneNumberApiError({
			message:
				asString(asRecord(bodyError)?.message) ??
				`Meta phone number API error (HTTP ${response.status})`,
			httpStatus: response.status,
			code: asPositiveInteger(asRecord(bodyError)?.code),
			subcode: asPositiveInteger(asRecord(bodyError)?.error_subcode),
			fbtraceId: asString(asRecord(bodyError)?.fbtrace_id),
			raw: body,
		});
	}
	return body as T;
};

const assertRequired = (value: string, errorCode: string): string => {
	const normalized = value.trim();
	if (!normalized) throw new Error(errorCode);
	return normalized;
};

export const listWabaPhoneNumbers = async (input: {
	readonly wabaId: string;
	readonly accessToken: string;
	readonly apiVersion?: string;
	readonly fetchFn?: FetchFn;
}): Promise<readonly MetaWabaPhoneNumber[]> => {
	const wabaId = assertRequired(input.wabaId, "waba_id_required");
	const accessToken = assertRequired(
		input.accessToken,
		"access_token_required",
	);
	const fetchFn = input.fetchFn ?? globalThis.fetch;
	const allPhoneNumbers: MetaWabaPhoneNumber[] = [];
	const params = new URLSearchParams({
		fields: WABA_PHONE_NUMBER_FIELDS.join(","),
		limit: "100",
	});
	let url: string | null = `${graphUrl(
		`${encodeURIComponent(wabaId)}/phone_numbers`,
		input.apiVersion,
	)}?${params.toString()}`;

	while (url !== null) {
		const pageUrl: string = url;
		const response: RawMetaWabaPhoneNumberListResponse =
			await requestJson<RawMetaWabaPhoneNumberListResponse>(
				pageUrl,
				{
					method: "GET",
					headers: authHeaders(accessToken),
				},
				fetchFn,
			);

		for (const item of response.data ?? []) {
			const normalized = normalizePhoneNumberRecord(item);
			if (normalized) allPhoneNumbers.push(normalized);
		}

		url = asString(response.paging?.next) ?? null;
	}

	return allPhoneNumbers;
};

export const addWabaPhoneNumber = async (
	input: MetaWabaPhoneNumberAddInput,
): Promise<MetaWabaPhoneNumberAddResult> => {
	const wabaId = assertRequired(input.wabaId, "waba_id_required");
	const accessToken = assertRequired(
		input.accessToken,
		"access_token_required",
	);
	const cc = assertRequired(input.cc, "country_code_required");
	const phoneNumber = assertRequired(
		input.phoneNumber,
		"phone_number_required",
	);
	const fetchFn = input.fetchFn ?? globalThis.fetch;

	return requestJson<MetaWabaPhoneNumberAddResult>(
		graphUrl(`${encodeURIComponent(wabaId)}/phone_numbers`, input.apiVersion),
		{
			method: "POST",
			headers: jsonHeaders(accessToken),
			body: JSON.stringify({
				cc,
				phone_number: phoneNumber,
				...(input.verifiedName?.trim()
					? { verified_name: input.verifiedName.trim() }
					: {}),
				...(input.migratePhoneNumber !== undefined
					? { migrate_phone_number: input.migratePhoneNumber }
					: {}),
			}),
		},
		fetchFn,
	);
};

export const requestPhoneNumberVerificationCode = async (
	input: MetaPhoneNumberCodeRequestInput,
): Promise<MetaPhoneNumberOperationResult> => {
	const phoneNumberId = assertRequired(
		input.phoneNumberId,
		"phone_number_id_required",
	);
	const accessToken = assertRequired(
		input.accessToken,
		"access_token_required",
	);
	const codeMethod = assertRequired(input.codeMethod, "code_method_required");
	const fetchFn = input.fetchFn ?? globalThis.fetch;

	return requestJson<MetaPhoneNumberOperationResult>(
		graphUrl(
			`${encodeURIComponent(phoneNumberId)}/request_code`,
			input.apiVersion,
		),
		{
			method: "POST",
			headers: jsonHeaders(accessToken),
			body: JSON.stringify({
				code_method: codeMethod,
				language: input.language?.trim() || "en_US",
			}),
		},
		fetchFn,
	);
};

export const verifyPhoneNumberCode = async (
	input: MetaPhoneNumberCodeVerifyInput,
): Promise<MetaPhoneNumberOperationResult> => {
	const phoneNumberId = assertRequired(
		input.phoneNumberId,
		"phone_number_id_required",
	);
	const accessToken = assertRequired(
		input.accessToken,
		"access_token_required",
	);
	const code = assertRequired(input.code, "verification_code_required");
	const fetchFn = input.fetchFn ?? globalThis.fetch;

	return requestJson<MetaPhoneNumberOperationResult>(
		graphUrl(
			`${encodeURIComponent(phoneNumberId)}/verify_code`,
			input.apiVersion,
		),
		{
			method: "POST",
			headers: jsonHeaders(accessToken),
			body: JSON.stringify({ code }),
		},
		fetchFn,
	);
};

export const registerPhoneNumberForCloudApi = async (
	input: MetaPhoneNumberRegisterInput,
): Promise<MetaPhoneNumberOperationResult> => {
	const phoneNumberId = assertRequired(
		input.phoneNumberId,
		"phone_number_id_required",
	);
	const accessToken = assertRequired(
		input.accessToken,
		"access_token_required",
	);
	const fetchFn = input.fetchFn ?? globalThis.fetch;

	return requestJson<MetaPhoneNumberOperationResult>(
		graphUrl(`${encodeURIComponent(phoneNumberId)}/register`, input.apiVersion),
		{
			method: "POST",
			headers: jsonHeaders(accessToken),
			body: JSON.stringify({
				messaging_product: "whatsapp",
				...(input.pin?.trim() ? { pin: input.pin.trim() } : {}),
			}),
		},
		fetchFn,
	);
};

export const extractPhoneNumberCapLimits = (
	payload: unknown,
): MetaPhoneNumberCapLimits => {
	let perBusiness: number | undefined;
	let perWaba: number | undefined;
	const seen = new WeakSet<object>();

	const visit = (value: unknown) => {
		if (perBusiness !== undefined && perWaba !== undefined) return;
		if (Array.isArray(value)) {
			for (const item of value) visit(item);
			return;
		}
		const record = asRecord(value);
		if (!record) return;
		if (seen.has(record)) return;
		seen.add(record);

		perBusiness ??= asPositiveInteger(record.max_phone_numbers_per_business);
		perWaba ??= asPositiveInteger(record.max_phone_numbers_per_waba);

		for (const nested of Object.values(record)) visit(nested);
	};

	visit(payload);
	return { perBusiness, perWaba };
};

export const resolvePhoneNumberCapAwareness = (input: {
	readonly currentCount: number;
	readonly capabilityUpdate?: unknown;
	readonly assumedDefaultLimit?: number;
}): MetaPhoneNumberCapAwareness => {
	const currentCount = Math.max(0, Math.floor(input.currentCount));
	const assumedDefaultLimit = Math.max(
		1,
		Math.floor(input.assumedDefaultLimit ?? DEFAULT_PHONE_NUMBER_CAP),
	);
	const limits = extractPhoneNumberCapLimits(input.capabilityUpdate);
	const knownLimit = limits.perWaba ?? limits.perBusiness;

	if (knownLimit) {
		const appliesTo: MetaPhoneNumberCapAppliesTo = limits.perWaba
			? "waba"
			: "business";
		const nearLimit = currentCount >= Math.max(0, knownLimit - 1);
		const atOrAboveLimit = currentCount >= knownLimit;
		return {
			currentCount,
			knownLimit,
			nearLimit,
			atOrAboveLimit,
			source: "business_capability_update",
			appliesTo,
			limits,
			warning: atOrAboveLimit
				? `Meta reported a ${appliesTo} phone-number cap of ${knownLimit}; this WABA currently lists ${currentCount}. Imports are not blocked, but adding another number may require a cap increase.`
				: undefined,
		};
	}

	const nearLimit = currentCount >= Math.max(0, assumedDefaultLimit - 1);
	const atOrAboveLimit = currentCount >= assumedDefaultLimit;
	return {
		currentCount,
		assumedDefaultLimit,
		nearLimit,
		atOrAboveLimit,
		source: "assumed_default",
		appliesTo: "assumed_default",
		warning: atOrAboveLimit
			? `Meta often caps new business portfolios at ${assumedDefaultLimit} registered business phone numbers. This is an assumed warning, not a hard block for verified or upgraded accounts.`
			: undefined,
	};
};
