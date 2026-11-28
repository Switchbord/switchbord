import {
	createAdminClient,
	readWorkspaceSecret,
	resolveWabaManagementAccessToken,
	type VerifiedPhoneOwnership,
} from "@repo/database";
import {
	type MetaGraphCredentials,
	metaGraphRequest,
} from "@/lib/meta-webhook-subscription";

// Before a workspace saves a WhatsApp phone_number_id (or WABA id), prove with
// ITS OWN Meta credentials that the number belongs to the channel's WABA:
// GET /{waba_id}/phone_numbers must list it. The workspace's management token
// is used (WABA slot token, else the workspace default; the env token only
// when SELF_HOSTED=true), never the platform WHATSAPP_META_ACCESS_TOKEN, which
// can read every onboarded tenant's numbers and so proves nothing. Requests
// are retried with appsecret_proof only if Meta requires it (metaGraphRequest).
// Without this check any workspace admin could type another tenant's number
// and take over its inbound webhook routing.

const REAL_META_ID = /^\d{5,30}$/;
const PAGE_SIZE = "100";
/** 20 × 100 numbers; Meta caps a WABA far below this. */
const MAX_PAGES = 20;

export const isRealMetaId = (value: string | null | undefined) =>
	Boolean(value && REAL_META_ID.test(value.trim()));

export type MetaIdVerificationError =
	| "missing_access_token"
	| "waba_id_required"
	| "waba_not_accessible"
	| "phone_number_not_in_waba"
	| "meta_verification_failed";

export type MetaIdVerificationFailure = {
	readonly ok: false;
	readonly status: 400 | 422 | 502;
	readonly error: MetaIdVerificationError;
	/** Meta's code and (sanitized, 300 chars) message, when Meta answered. */
	readonly meta?: { readonly code?: number; readonly message?: string };
};

export type WabaPhoneNumber = {
	readonly id: string;
	readonly displayPhoneNumber: string | null;
	readonly verifiedName: string | null;
};

export type WabaAccessResult =
	| {
			readonly ok: true;
			readonly phoneNumbers: readonly WabaPhoneNumber[];
	  }
	| MetaIdVerificationFailure;

export type PhoneOwnershipResult =
	| {
			readonly ok: true;
			readonly phone: WabaPhoneNumber;
			readonly verifiedPhoneOwnership: VerifiedPhoneOwnership;
	  }
	| MetaIdVerificationFailure;

type WabaPhoneListResponse = {
	readonly data?: ReadonlyArray<{
		readonly id?: unknown;
		readonly display_phone_number?: unknown;
		readonly verified_name?: unknown;
	}>;
	readonly paging?: {
		readonly next?: unknown;
		readonly cursors?: { readonly after?: unknown };
	};
};

const str = (value: unknown) =>
	typeof value === "string" && value ? value : null;

/** The workspace's own Graph credentials for this WABA, or undefined. */
export const resolveWorkspaceMetaCredentials = async (
	workspaceId: string,
	wabaId: string,
): Promise<MetaGraphCredentials | undefined> => {
	const accessToken = (
		await resolveWabaManagementAccessToken(createAdminClient(), {
			workspaceId,
			wabaId,
		})
	)?.trim();
	if (!accessToken) return undefined;
	const appSecret = (
		await readWorkspaceSecret({
			workspaceId,
			kind: "webhook-signing-secret",
			allowMissing: true,
		}).catch(() => undefined)
	)?.trim();
	return { accessToken, appSecret: appSecret || undefined };
};

const failure = (
	status: MetaIdVerificationFailure["status"],
	error: MetaIdVerificationError,
	meta?: { readonly code?: number; readonly message?: string },
): MetaIdVerificationFailure => ({
	ok: false,
	status,
	error,
	...(meta && (meta.code !== undefined || meta.message)
		? { meta: { code: meta.code, message: meta.message } }
		: {}),
});

// Graph: 100 = unknown object or no permission on it, 10 / 200-299 = missing
// permission. Anything else (expired token, rate limit, network) means the
// check could not run, which never counts as a pass.
const isAccessDenied = (code: number | undefined) =>
	code === 100 ||
	code === 10 ||
	(code !== undefined && code >= 200 && code < 300);

/** Every number Meta lists under the WABA for these credentials. */
export const listWabaPhoneNumbersWithCredentials = async (
	credentials: MetaGraphCredentials,
	wabaId: string,
	fetchFn: typeof fetch = fetch,
): Promise<WabaAccessResult> => {
	const phoneNumbers: WabaPhoneNumber[] = [];
	let after: string | undefined;
	for (let page = 0; page < MAX_PAGES; page += 1) {
		const result = await metaGraphRequest<WabaPhoneListResponse>(
			credentials,
			"GET",
			`${encodeURIComponent(wabaId)}/phone_numbers`,
			{
				fields: "id,display_phone_number,verified_name",
				limit: PAGE_SIZE,
				...(after ? { after } : {}),
			},
			fetchFn,
		);
		if (!result.ok) {
			return isAccessDenied(result.error.code)
				? failure(422, "waba_not_accessible", result.error)
				: failure(502, "meta_verification_failed", result.error);
		}
		for (const item of result.data.data ?? []) {
			const id = str(item.id);
			if (!id) continue;
			phoneNumbers.push({
				id,
				displayPhoneNumber: str(item.display_phone_number),
				verifiedName: str(item.verified_name),
			});
		}
		const cursor = str(result.data.paging?.cursors?.after);
		if (!str(result.data.paging?.next) || !cursor) {
			return { ok: true, phoneNumbers };
		}
		after = cursor;
	}
	// An incomplete list cannot prove a number is (or is not) in the WABA.
	return failure(502, "meta_verification_failed");
};

/** The WABA is readable with the workspace's own token. */
export const verifyWorkspaceWabaAccess = async (
	input: { readonly workspaceId: string; readonly wabaId: string },
	fetchFn: typeof fetch = fetch,
): Promise<WabaAccessResult> => {
	const wabaId = input.wabaId.trim();
	if (!isRealMetaId(wabaId)) return failure(400, "waba_id_required");
	const credentials = await resolveWorkspaceMetaCredentials(
		input.workspaceId,
		wabaId,
	);
	if (!credentials) return failure(400, "missing_access_token");
	return listWabaPhoneNumbersWithCredentials(credentials, wabaId, fetchFn);
};

/** The number is listed under the WABA for the workspace's own token. */
export const verifyWorkspacePhoneOwnership = async (
	input: {
		readonly workspaceId: string;
		readonly wabaId: string;
		readonly phoneNumberId: string;
	},
	fetchFn: typeof fetch = fetch,
): Promise<PhoneOwnershipResult> => {
	const phoneNumberId = input.phoneNumberId.trim();
	const wabaId = input.wabaId.trim();
	const listed = await verifyWorkspaceWabaAccess(
		{ workspaceId: input.workspaceId, wabaId },
		fetchFn,
	);
	if (!listed.ok) return listed;
	const phone = listed.phoneNumbers.find((item) => item.id === phoneNumberId);
	if (!phone) return failure(422, "phone_number_not_in_waba");
	return {
		ok: true,
		phone,
		verifiedPhoneOwnership: { phoneNumberId, wabaId },
	};
};

export type ChannelIdentity = {
	readonly phoneNumberId: string;
	readonly wabaId: string;
};

export type ChannelIdentityCheck =
	| {
			readonly ok: true;
			readonly verifiedPhoneOwnership?: VerifiedPhoneOwnership;
	  }
	| MetaIdVerificationFailure;

/**
 * The Graph check for a channel identity change, before anything is saved.
 *  - a new real phone id: it must be listed under the (new) WABA;
 *  - a new real WABA id with the same phone: the WABA must be readable (the
 *    phone is not required to be in it, so both ids can be changed one after
 *    the other; it is proven only if it is listed);
 *  - unchanged ids, or ids that can never route a webhook: nothing to check.
 */
export const verifyChannelIdentityChange = async (
	input: {
		readonly workspaceId: string;
		readonly current: ChannelIdentity;
		readonly next: ChannelIdentity;
	},
	fetchFn: typeof fetch = fetch,
): Promise<ChannelIdentityCheck> => {
	const nextPhone = input.next.phoneNumberId.trim();
	const nextWaba = input.next.wabaId.trim();
	const phoneChanged = nextPhone !== input.current.phoneNumberId.trim();
	const wabaChanged = nextWaba !== input.current.wabaId.trim();

	if (phoneChanged && isRealMetaId(nextPhone)) {
		const owned = await verifyWorkspacePhoneOwnership(
			{
				workspaceId: input.workspaceId,
				wabaId: nextWaba,
				phoneNumberId: nextPhone,
			},
			fetchFn,
		);
		return owned.ok
			? { ok: true, verifiedPhoneOwnership: owned.verifiedPhoneOwnership }
			: owned;
	}
	if (wabaChanged && isRealMetaId(nextWaba)) {
		const access = await verifyWorkspaceWabaAccess(
			{ workspaceId: input.workspaceId, wabaId: nextWaba },
			fetchFn,
		);
		if (!access.ok) return access;
		return access.phoneNumbers.some((item) => item.id === nextPhone)
			? {
					ok: true,
					verifiedPhoneOwnership: {
						phoneNumberId: nextPhone,
						wabaId: nextWaba,
					},
				}
			: { ok: true };
	}
	return { ok: true };
};

/** Mirrors PHONE_OWNERSHIP_UNVERIFIED_ERROR in @repo/database. */
export const PHONE_OWNERSHIP_UNVERIFIED = "phone_number_ownership_unverified";

export type OwnershipSaveResult<T> =
	| { readonly ok: true; readonly value: T }
	| MetaIdVerificationFailure;

/**
 * Run a channel save. In hosted mode the adapter refuses any claim of a number
 * the workspace does not route yet without a Meta proof
 * (`phone_number_ownership_unverified`): a display-name save on an old channel
 * that never had a route, or reactivating a channel whose number moved away
 * and back. Then run the Graph ownership check for the number and WABA being
 * saved, and retry once with the proof. A failed check saves nothing.
 */
export const saveWithOwnershipProof = async <T>(
	input: {
		readonly workspaceId: string;
		readonly identity: ChannelIdentity;
		readonly proof?: VerifiedPhoneOwnership;
		readonly save: (proof?: VerifiedPhoneOwnership) => Promise<T>;
	},
	fetchFn: typeof fetch = fetch,
): Promise<OwnershipSaveResult<T>> => {
	try {
		return { ok: true, value: await input.save(input.proof) };
	} catch (error) {
		if (
			!(error instanceof Error && error.message === PHONE_OWNERSHIP_UNVERIFIED)
		) {
			throw error;
		}
	}
	const owned = await verifyWorkspacePhoneOwnership(
		{
			workspaceId: input.workspaceId,
			wabaId: input.identity.wabaId,
			phoneNumberId: input.identity.phoneNumberId,
		},
		fetchFn,
	);
	if (!owned.ok) return owned;
	return {
		ok: true,
		value: await input.save(owned.verifiedPhoneOwnership),
	};
};
