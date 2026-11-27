import {
	boundedKnownPhoneDisplay,
	hasPartialKnownPhoneEvidence,
	knownPhoneContinuation,
} from "@repo/whatsapp/known-phone";
import { appSecretProof } from "@repo/whatsapp/onboarding";
import { classifyPhoneDiscoveryFailure } from "@repo/whatsapp/phone-discovery-failure";
import {
	type MetaPhoneNumberStatus,
	normalizePhoneNumberStatus,
	PHONE_NUMBER_STATUS_FIELDS,
} from "@repo/whatsapp/phone-numbers";
import { suppressTracing } from "@sentry/nextjs";
import { phoneDiscoveryDiagnostics } from "@/lib/phone-discovery-diagnostics";
import { GRAPH_ORIGIN, signedGraphRead } from "./signed-graph-read";

// Use the basic WABA edge fields. Registration status belongs to the phone node
// and is advisory during discovery; saving still uses the existing preflight.
const LIST_FIELDS = "id,display_phone_number,verified_name,quality_rating";
const MAX_EDGE_PAGES = 16;
const MAX_EDGE_ROWS = 1_000;
const MAX_STATUS_LOOKUPS = 8;
const DISCOVERY_TIMEOUT_MS = 10_000;
const STATUS_TIMEOUT_MS = 2_000;

const record = (value: unknown): Record<string, unknown> | undefined =>
	value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;

const text = (value: unknown) =>
	typeof value === "string" ? value.trim() || undefined : undefined;

export const isGraphId = (value: unknown): value is string =>
	typeof value === "string" && /^\d+$/.test(value);

const discoveryErrorCodes = {
	request_failed: "meta_phone_list_failed",
	incomplete: "meta_phone_list_incomplete",
	token_rejected: "meta_phone_token_rejected",
	access_denied: "meta_phone_access_denied",
	appsecret_proof_required: "meta_phone_app_proof",
	appsecret_proof_invalid: "meta_phone_app_proof",
	waba_unavailable: "meta_phone_waba_unavailable",
	retry: "meta_phone_retry",
} as const;

type DiscoveryErrorCode =
	(typeof discoveryErrorCodes)[keyof typeof discoveryErrorCodes];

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
	const diagnostics = phoneDiscoveryDiagnostics({
		httpStatus: status,
		metaCode: provider?.code,
		metaSubcode: provider?.error_subcode,
	});
	const failure = classifyPhoneDiscoveryFailure(
		status,
		diagnostics.metaCode,
		provider,
	);
	return new PhoneDiscoveryError(discoveryErrorCodes[failure], diagnostics);
};

// Preserve the empty picker's tolerance for unused terminal metadata. Once any
// row could be offered (or absence is being verified), validate paging strictly.
const listContinuation = (value: unknown, emptyPicker: boolean) => {
	if (emptyPicker) {
		const paging = record(value);
		if (value === null || (paging && paging.next == null)) return null;
	}
	return knownPhoneContinuation(value);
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
	(signal: AbortSignal, proof?: string): typeof fetch =>
	async (input, init) => {
		signal.throwIfAborted();
		const url = new URL(String(input));
		if (
			url.origin !== GRAPH_ORIGIN ||
			url.username ||
			url.password ||
			(init?.method ?? "GET") !== "GET"
		) {
			throw new Error("invalid_discovery_read");
		}
		if (proof) {
			url.searchParams.set("appsecret_proof", proof);
			return suppressTracing(() =>
				signedGraphRead(
					url,
					new Headers(init?.headers).get("authorization"),
					signal,
				),
			);
		}
		// Bearer-only reads retain their existing Next/Undici transport.
		const next: NonNullable<RequestInit["next"]> & { internal: true } = {
			internal: true,
		};
		const response = await suppressTracing(() =>
			fetch(url.href, {
				...init,
				next,
				signal,
				cache: "no-store",
				redirect: "error",
			}),
		);
		signal.throwIfAborted();
		return response;
	};

// Unlike registration preflight, discovery must check completeness on the
// original node response, before normalization drops provider evidence markers.
const readDiscoveryStatus = async (
	fetchStatus: typeof fetch,
	id: string,
	apiVersion: string,
	accessToken: string,
) => {
	const url = new URL(`${GRAPH_ORIGIN}/${apiVersion}/${id}`);
	url.searchParams.set("fields", PHONE_NUMBER_STATUS_FIELDS.join(","));
	const response = await fetchStatus(url.href, {
		method: "GET",
		headers: { Authorization: `Bearer ${accessToken.trim()}` },
	});
	if (response.status !== 200) {
		await response.body?.cancel();
		return null;
	}
	const body = record(await response.json());
	if (
		!body ||
		body.id !== id ||
		Object.hasOwn(body, "error") ||
		hasPartialKnownPhoneEvidence(body)
	)
		return null;
	return normalizePhoneNumberStatus(body);
};

export const discoverWelcomePhones = async (input: {
	accessToken: string;
	appSecret?: string;
	apiVersion: string;
	wabaId: string | undefined;
	identityOnly?: boolean;
}) => {
	const { accessToken, apiVersion } = input;
	const proof = input.appSecret
		? appSecretProof(accessToken, input.appSecret)
		: undefined;
	let requiredHttpStatus: number | undefined;
	let readingContinuation = false;
	const list = await withDeadline(DISCOVERY_TIMEOUT_MS, async (signal) => {
		const fetchRequired = graphFetch(signal, proof);
		const identityPhones: { id: string; displayPhoneNumber: string }[] = [];
		const readEdge = async (path: string, firstOnly = false) => {
			const url = new URL(`${GRAPH_ORIGIN}/${apiVersion}/${path}`);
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
					response.ok &&
					(response.status !== 200 ||
						hasPartialKnownPhoneEvidence(body) ||
						(body && Object.hasOwn(body, "error") && body.error == null))
				)
					throw incomplete();
				if (!response.ok || body?.error != null || !Array.isArray(body?.data)) {
					const failure = classifyFailure(response.status, body?.error);
					throw cursors.size && failure.code !== "meta_phone_app_proof"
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
					if (!row || !isGraphId(row.id) || (!firstOnly && row.id.length > 32))
						throw incomplete();
					// The caller alone knows the target. Keep only bounded identity
					// fields, including duplicates, for its exact matcher.
					if (input.identityOnly && !firstOnly) {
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
				const after = listContinuation(
					body.paging,
					!input.identityOnly && rowCount === 0,
				);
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
	const completed = new Map<number, MetaPhoneNumberStatus>();
	await withDeadline(STATUS_TIMEOUT_MS, async (signal) => {
		const fetchStatus = graphFetch(signal, proof);
		await Promise.all(
			members.slice(0, MAX_STATUS_LOOKUPS).map(async ({ id }, index) => {
				const meta = await readDiscoveryStatus(
					fetchStatus,
					id,
					apiVersion,
					accessToken,
				).catch(() => null);
				// Late results must not enrich the completed list.
				if (!signal.aborted && meta) completed.set(index, meta);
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
