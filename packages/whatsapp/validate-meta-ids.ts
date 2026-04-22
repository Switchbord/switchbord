/**
 * Meta Graph API validators for Phone Number ID and WABA ID.
 *
 * BORD-179: Live-check the Phone Number ID and WhatsApp Business Account ID
 * against Meta's Graph API so operators get an immediate pass/fail signal
 * when they configure credentials.
 *
 * The functions return a tagged union instead of throwing so callers can
 * render inline errors without `try`/`catch` noise.
 */

export const META_GRAPH_API_VERSION = "v25.0";

/** Pattern: Meta IDs are numeric strings, typically 14–17 digits. */
const META_ID_PATTERN = /^\d{10,20}$/;

const PLACEHOLDER_IDS = new Set<string>([
	"",
	"0",
	"12345",
	"123456123",
	"123456789012345",
	"default-phone",
	"pnid-live-1",
	"waba-1",
	"waba-default",
	"waba-test-live",
]);

/**
 * Reject IDs that are empty, pure placeholders, or not numeric.
 * Additionally rejects `{workspaceId}-*` and `default-*` shapes which
 * some legacy seed data used.
 */
export const isPlaceholderMetaId = (
	value: string | null | undefined,
): boolean => {
	if (value == null) return true;
	const trimmed = value.trim();
	if (trimmed.length === 0) return true;
	if (PLACEHOLDER_IDS.has(trimmed)) return true;
	if (trimmed.startsWith("default-")) return true;
	if (trimmed.includes("{") || trimmed.includes("}")) return true;
	// Must be digits-only once leading/trailing whitespace is gone.
	if (!META_ID_PATTERN.test(trimmed)) return true;
	return false;
};

export type ValidateMetaIdResult =
	| {
			readonly ok: true;
			readonly displayName?: string;
			readonly phoneNumber?: string;
			readonly verifiedName?: string;
	  }
	| {
			readonly ok: false;
			readonly error: string;
			readonly errorCode?: string;
	  };

interface ValidateOptions {
	readonly accessToken: string;
	readonly apiVersion?: string;
	readonly fetchImpl?: typeof fetch;
}

const graphBase = (apiVersion: string) =>
	`https://graph.facebook.com/${apiVersion}`;

/**
 * Validate a Phone Number ID by calling
 * `GET /v25.0/{phone_number_id}?fields=display_phone_number,verified_name`.
 */
export const validatePhoneNumberId = async (
	phoneNumberId: string,
	opts: ValidateOptions,
): Promise<ValidateMetaIdResult> => {
	if (isPlaceholderMetaId(phoneNumberId)) {
		return { ok: false, error: "placeholder_or_invalid_id" };
	}
	if (!opts.accessToken) {
		return { ok: false, error: "missing_access_token" };
	}
	const apiVersion = opts.apiVersion ?? META_GRAPH_API_VERSION;
	const f = opts.fetchImpl ?? fetch;
	const url = `${graphBase(apiVersion)}/${encodeURIComponent(
		phoneNumberId.trim(),
	)}?fields=display_phone_number,verified_name,id`;
	let response: Response;
	try {
		response = await f(url, {
			headers: { Authorization: `Bearer ${opts.accessToken}` },
		});
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : "network_error",
		};
	}
	const body = (await response.json().catch(() => ({}))) as {
		id?: string;
		display_phone_number?: string;
		verified_name?: string;
		error?: { code?: number; message?: string };
	};
	if (!response.ok || body.error) {
		return {
			ok: false,
			error: body.error?.message ?? `http_${response.status}`,
			errorCode: body.error?.code ? `meta_graph_${body.error.code}` : undefined,
		};
	}
	return {
		ok: true,
		displayName: body.verified_name,
		phoneNumber: body.display_phone_number,
		verifiedName: body.verified_name,
	};
};

/**
 * Validate a WABA ID by calling
 * `GET /v25.0/{waba_id}?fields=name,id,currency`.
 */
export const validateWabaId = async (
	wabaId: string,
	opts: ValidateOptions,
): Promise<ValidateMetaIdResult> => {
	if (isPlaceholderMetaId(wabaId)) {
		return { ok: false, error: "placeholder_or_invalid_id" };
	}
	if (!opts.accessToken) {
		return { ok: false, error: "missing_access_token" };
	}
	const apiVersion = opts.apiVersion ?? META_GRAPH_API_VERSION;
	const f = opts.fetchImpl ?? fetch;
	const url = `${graphBase(apiVersion)}/${encodeURIComponent(
		wabaId.trim(),
	)}?fields=id,name,currency,timezone_id`;
	let response: Response;
	try {
		response = await f(url, {
			headers: { Authorization: `Bearer ${opts.accessToken}` },
		});
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : "network_error",
		};
	}
	const body = (await response.json().catch(() => ({}))) as {
		id?: string;
		name?: string;
		currency?: string;
		error?: { code?: number; message?: string };
	};
	if (!response.ok || body.error) {
		return {
			ok: false,
			error: body.error?.message ?? `http_${response.status}`,
			errorCode: body.error?.code ? `meta_graph_${body.error.code}` : undefined,
		};
	}
	return {
		ok: true,
		displayName: body.name,
	};
};
