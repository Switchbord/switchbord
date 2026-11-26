import {
	boundedKnownPhoneDisplay,
	hasPartialKnownPhoneEvidence,
	knownPhoneContinuation,
} from "@repo/whatsapp/known-phone";
import { getPhoneNumberStatus } from "@repo/whatsapp/phone-numbers";
import { phoneDiscoveryDiagnostics } from "@/lib/phone-discovery-diagnostics";

// Use the basic WABA edge fields. Registration status belongs to the phone node
// and is advisory during discovery; saving still uses the existing preflight.
const LIST_FIELDS = "id,display_phone_number,verified_name,quality_rating";
const MAX_EDGE_PAGES = 16;
const MAX_EDGE_ROWS = 1_000;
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

type DiscoveryErrorCode =
	| "meta_phone_list_failed"
	| "meta_phone_list_incomplete"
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

const classifyFailure = (
	status: number,
	error: unknown,
	identityOnly = false,
) => {
	const provider = record(error);
	const diagnostics = phoneDiscoveryDiagnostics({
		httpStatus: status,
		metaCode: provider?.code,
		metaSubcode: provider?.error_subcode,
	});
	const { metaCode } = diagnostics;
	let code: DiscoveryErrorCode = "meta_phone_list_failed";
	if (
		(identityOnly && status === 408) ||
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

// The picker ignores unused cursors on a terminal page. Identity reads instead
// require structurally valid paging before allowing a membership decision.
const pickerContinuation = (value: unknown) => {
	const paging = record(value);
	if (value != null && !paging) return undefined;
	if (paging?.next == null) return null;
	const after = record(paging.cursors)?.after;
	return typeof paging.next === "string" &&
		paging.next &&
		typeof after === "string" &&
		after.length <= 2_048 &&
		/^[!-~]+$/.test(after)
		? after
		: undefined;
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
	identityOnly?: boolean;
}) => {
	const { accessToken, apiVersion } = input;
	let requiredHttpStatus: number | undefined;
	let readingContinuation = false;
	const list = await withDeadline(DISCOVERY_TIMEOUT_MS, async (signal) => {
		const fetchRequired = graphFetch(signal);
		const identityPhones: { id: string; displayPhoneNumber: string }[] = [];
		const readEdge = async (path: string, firstOnly = false) => {
			const url = new URL(`https://graph.facebook.com/${apiVersion}/${path}`);
			const cursors = new Set<string>();
			const members = new Map<
				string,
				{ id: string; row: Record<string, unknown> }
			>();
			let rowCount = 0;
			for (;;) {
				readingContinuation = cursors.size > 0;
				requiredHttpStatus = undefined;
				const incomplete = () =>
					new PhoneDiscoveryError("meta_phone_list_incomplete", {
						httpStatus: requiredHttpStatus,
					});
				let response: Response;
				try {
					response = await fetchRequired(url.href, {
						headers: { Authorization: `Bearer ${accessToken}` },
					});
				} catch {
					throw cursors.size
						? incomplete()
						: new PhoneDiscoveryError("meta_phone_retry");
				}
				requiredHttpStatus = response.status;
				const body = record(await response.json().catch(() => undefined));
				signal.throwIfAborted();
				if (
					input.identityOnly &&
					response.ok &&
					(response.status !== 200 ||
						hasPartialKnownPhoneEvidence(body) ||
						(body && Object.hasOwn(body, "error") && body.error == null))
				)
					throw incomplete();
				if (!response.ok || body?.error != null || !Array.isArray(body?.data)) {
					const failure = classifyFailure(
						response.status,
						body?.error,
						input.identityOnly,
					);
					throw cursors.size
						? new PhoneDiscoveryError(
								"meta_phone_list_incomplete",
								failure.diagnostics,
							)
						: failure;
				}
				rowCount += body.data.length;
				if (rowCount > MAX_EDGE_ROWS) throw incomplete();
				for (const value of body.data) {
					const row = record(value);
					if (!row || !isGraphId(row.id)) throw incomplete();
					// The caller alone knows the target. Keep only bounded identity
					// fields, including duplicates, for its exact matcher.
					if (input.identityOnly && !firstOnly) {
						if (row.id.length > 32) throw incomplete();
						identityPhones.push({
							id: row.id,
							displayPhoneNumber: boundedKnownPhoneDisplay(
								row.display_phone_number,
							),
						});
						continue;
					}
					if (!members.has(row.id)) members.set(row.id, { id: row.id, row });
					if (firstOnly) return [...members.values()];
				}
				// Meta can return cursors on the last page. Only next signals more
				// data; it is never parsed or used as a request destination.
				const after = input.identityOnly
					? knownPhoneContinuation(body.paging)
					: pickerContinuation(body.paging);
				if (after === null) return [...members.values()];
				if (
					after === undefined ||
					cursors.has(after) ||
					cursors.size + 1 >= MAX_EDGE_PAGES
				)
					throw incomplete();
				cursors.add(after);
				url.searchParams.set("after", after);
			}
		};

		// Preserve the existing explicit → configured → first-business discovery
		// order. This never selects a new credential or follows a paging URL.
		let wabaId = input.wabaId ?? process.env.DEFAULT_CHANNEL_WABA_ID?.trim();
		if (!wabaId) {
			const [business] = await readEdge("me/businesses", true);
			if (!business) return null;
			const [account] = await readEdge(
				`${business.id}/owned_whatsapp_business_accounts`,
				true,
			);
			if (!account) return null;
			wabaId = account.id;
		}

		if (!isGraphId(wabaId))
			throw new PhoneDiscoveryError("meta_phone_waba_unavailable");
		const members = await readEdge(
			`${wabaId}/phone_numbers?fields=${encodeURIComponent(input.identityOnly ? "id,display_phone_number" : LIST_FIELDS)}`,
		);
		return { wabaId, members, identityPhones };
	});
	if (list === DEADLINE) {
		throw new PhoneDiscoveryError(
			readingContinuation ? "meta_phone_list_incomplete" : "meta_phone_retry",
			requiredHttpStatus === undefined
				? {}
				: { httpStatus: requiredHttpStatus },
		);
	}
	if (!list) return null;

	const { wabaId, members } = list;
	if (input.identityOnly) return { wabaId, phones: list.identityPhones };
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
