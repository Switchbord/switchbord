import { getPhoneNumberStatus } from "@repo/whatsapp/phone-numbers";

// Use the basic WABA edge fields. Registration status belongs to the phone node
// and is advisory during discovery; saving still uses the existing preflight.
const LIST_FIELDS = "id,display_phone_number,verified_name,quality_rating";
const MAX_STATUS_LOOKUPS = 8;
const DISCOVERY_TIMEOUT_MS = 10_000;
const STATUS_TIMEOUT_MS = 2_000;
const RETRY_GRAPH_CODES = new Set([1, 2, 4, 17, 32, 613, 80007]);

const record = (value: unknown): Record<string, unknown> | undefined =>
	value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;

const text = (value: unknown) =>
	typeof value === "string" ? value.trim() || undefined : undefined;

export const isGraphId = (value: unknown): value is string =>
	typeof value === "string" && /^\d+$/.test(value);

const graphCode = (value: unknown) =>
	typeof value === "number" &&
	Number.isInteger(value) &&
	value > 0 &&
	value <= 9_999_999
		? value
		: undefined;

type DiscoveryErrorCode =
	| "meta_phone_list_failed"
	| "meta_phone_token_rejected"
	| "meta_phone_access_denied"
	| "meta_phone_waba_unavailable"
	| "meta_phone_retry";

export class PhoneDiscoveryError extends Error {
	constructor(
		readonly code: DiscoveryErrorCode,
		readonly diagnostics: {
			httpStatus?: number;
			metaCode?: number;
			metaSubcode?: number;
		} = {},
	) {
		super(code);
	}
}

const classifyFailure = (status: number, error: unknown) => {
	const provider = record(error);
	const metaCode = graphCode(provider?.code);
	const metaSubcode = graphCode(provider?.error_subcode);
	const diagnostics = { httpStatus: status, metaCode, metaSubcode };
	let code: DiscoveryErrorCode = "meta_phone_list_failed";
	if (
		status >= 500 ||
		status === 429 ||
		provider?.is_transient === true ||
		(metaCode !== undefined && RETRY_GRAPH_CODES.has(metaCode))
	) {
		code = "meta_phone_retry";
	} else if (metaCode === 190 || metaCode === 102 || status === 401) {
		code = "meta_phone_token_rejected";
	} else if (
		metaCode === 10 ||
		(metaCode !== undefined && metaCode >= 200 && metaCode <= 299) ||
		status === 403
	) {
		code = "meta_phone_access_denied";
	} else if (metaCode === 100 || status === 404) {
		// Graph 100 may be a missing/inaccessible object or a bad request; it
		// does not by itself mean the token is invalid or the WABA is absent.
		code = "meta_phone_waba_unavailable";
	}
	return new PhoneDiscoveryError(code, diagnostics);
};

const DEADLINE = Symbol("phone_discovery_deadline");

// Fetch's abort signal requests cancellation; the race settles the caller even
// if the transport or a pending body reader does not honor cancellation.
const withDeadline = async <T>(
	timeoutMs: number,
	run: (signal: AbortSignal) => Promise<T>,
): Promise<T | typeof DEADLINE> => {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<typeof DEADLINE>((resolve) => {
		timer = setTimeout(() => {
			resolve(DEADLINE);
			controller.abort();
		}, timeoutMs);
	});
	try {
		return await Promise.race([deadline, run(controller.signal)]);
	} finally {
		clearTimeout(timer);
	}
};

const graphFetch =
	(signal: AbortSignal): typeof fetch =>
	async (input, init) => {
		signal.throwIfAborted();
		const response = await fetch(input, {
			...init,
			signal,
			cache: "no-store",
			redirect: "error",
		});
		signal.throwIfAborted();
		return response;
	};

export const discoverWelcomePhones = async (input: {
	accessToken: string;
	apiVersion: string;
	wabaId: string | undefined;
}) => {
	const { accessToken, apiVersion } = input;
	let requiredHttpStatus: number | undefined;
	const list = await withDeadline(DISCOVERY_TIMEOUT_MS, async (signal) => {
		const fetchRequired = graphFetch(signal);
		const readEdge = async (path: string) => {
			requiredHttpStatus = undefined;
			let response: Response;
			try {
				response = await fetchRequired(
					`https://graph.facebook.com/${apiVersion}/${path}`,
					{ headers: { Authorization: `Bearer ${accessToken}` } },
				);
			} catch {
				throw new PhoneDiscoveryError("meta_phone_retry");
			}
			requiredHttpStatus = response.status;
			const body: unknown = await response.json().catch(() => undefined);
			// Do not let a late body start another step of WABA discovery.
			signal.throwIfAborted();
			const error = record(body)?.error;
			if (!response.ok || error != null)
				throw classifyFailure(response.status, error);
			const data = record(body)?.data;
			if (!Array.isArray(data))
				throw classifyFailure(response.status, undefined);
			return { data: data as unknown[], status: response.status };
		};

		// Preserve the existing explicit → configured → first-business discovery
		// order. This never selects a new credential or follows a paging URL.
		let wabaId = input.wabaId ?? process.env.DEFAULT_CHANNEL_WABA_ID?.trim();
		if (!wabaId) {
			const businesses = await readEdge("me/businesses");
			const businessId = record(businesses.data[0])?.id;
			if (!isGraphId(businessId)) return null;
			const accounts = await readEdge(
				`${businessId}/owned_whatsapp_business_accounts`,
			);
			const accountId = record(accounts.data[0])?.id;
			if (!isGraphId(accountId)) return null;
			wabaId = accountId;
		}

		const { data, status } = await readEdge(
			`${encodeURIComponent(wabaId)}/phone_numbers?fields=${encodeURIComponent(LIST_FIELDS)}`,
		);
		const members = data.map((value) => {
			const row = record(value);
			if (!row || !isGraphId(row.id)) throw classifyFailure(status, undefined);
			return { row, id: row.id };
		});
		return { wabaId, members };
	});
	if (list === DEADLINE) {
		throw new PhoneDiscoveryError(
			"meta_phone_retry",
			requiredHttpStatus === undefined
				? {}
				: { httpStatus: requiredHttpStatus },
		);
	}
	if (!list) return null;

	const { wabaId, members } = list;
	const completed = new Map<
		number,
		Awaited<ReturnType<typeof getPhoneNumberStatus>>
	>();
	await withDeadline(STATUS_TIMEOUT_MS, async (signal) => {
		const fetchStatus = graphFetch(signal);
		await Promise.all(
			members.slice(0, MAX_STATUS_LOOKUPS).map(async ({ id }, index) => {
				const meta = await getPhoneNumberStatus({
					phoneNumberId: id,
					accessToken,
					apiVersion,
					fetchFn: fetchStatus,
				}).catch(() => null);
				// Late results must not enrich the completed list.
				if (!signal.aborted && meta?.id === id) completed.set(index, meta);
			}),
		);
	});
	const phones = members.map(({ row, id }, index) => {
		const meta = completed.get(index);
		return {
			id,
			displayPhoneNumber: text(row.display_phone_number) ?? "",
			verifiedName: text(row.verified_name) ?? "",
			qualityRating: text(row.quality_rating) ?? "UNKNOWN",
			codeVerificationStatus: meta?.codeVerificationStatus ?? null,
			status: meta?.status ?? null,
			platformType: meta?.platformType ?? null,
			nameStatus: meta?.nameStatus ?? null,
			isOnBizApp: meta?.isOnBizApp ?? null,
		};
	});
	return { wabaId, phones };
};
