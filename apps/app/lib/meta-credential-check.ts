// SERVER-ONLY. A zero-write check of a channel's Meta credentials:
//  1. does Meta accept the access token?           GET /app
//  2. which app was the token issued for?          GET /app?fields=id,name
//  3. can the token read the channel's WABA?       GET /{waba}?fields=id,name
//  4. the WABA's numbers, with Meta's live quality
//     rating and throughput level                  GET /{waba}/phone_numbers
// The token is the workspace's own management token for that WABA (the same
// one the webhook delivery checks use), never a hosted environment token.
// The token and App Secret never appear in a response, an error or a log.
import {
	createAdminClient,
	listChannels,
	readWorkspaceSecret,
	resolveWabaManagementAccessToken,
} from "@repo/database";
import {
	type MetaGraphCredentials,
	metaGraphRequest,
} from "./meta-webhook-subscription";

const REAL_META_ID = /^\d{5,30}$/;
const META_WHATSAPP_CLOUD = "meta_whatsapp_cloud";
/** Meta's "invalid or expired access token" (OAuthException). */
const INVALID_TOKEN_CODE = 190;
/**
 * Meta's answers when a valid token cannot read an object: 100 (object does
 * not exist or cannot be loaded, e.g. subcode 33), 10 / 200 (permission).
 */
const NOT_VISIBLE_CODES = new Set([10, 100, 200]);

export type CredentialCheckContext = MetaGraphCredentials & {
	readonly workspaceId: string;
	readonly channelId: string;
	/** Null when the channel has no real WABA id yet (token and app only). */
	readonly wabaId: string | null;
};

export type CredentialCheckStep = "app" | "waba" | "phone_numbers";

export type CredentialCheckState = {
	readonly wabaId: string | null;
	/** Meta accepted the token (null = Meta's answer did not tell). */
	readonly tokenValid: boolean | null;
	readonly app: { readonly id: string; readonly name: string | null } | null;
	/** The token can read the WABA (null = unknown, or no WABA saved). */
	readonly wabaVisible: boolean | null;
	readonly waba: { readonly id: string; readonly name: string | null } | null;
	readonly numbers: ReadonlyArray<{
		readonly id: string;
		readonly displayPhoneNumber: string | null;
		readonly qualityRating: string | null;
		readonly throughputLevel: string | null;
	}>;
	readonly errors: ReadonlyArray<{
		readonly step: CredentialCheckStep;
		readonly code?: number;
		readonly message?: string;
	}>;
};

type ContextResult =
	| { readonly ok: true; readonly context: CredentialCheckContext }
	| { readonly ok: false; readonly status: number; readonly error: string };

export const resolveCredentialCheckContext = async (
	workspaceId: string,
	channelId: string,
): Promise<ContextResult> => {
	// Workspace-scoped list: another workspace's channel is simply not found.
	const channels = await listChannels(workspaceId);
	const channel = channels.find((item) => item.id === channelId);
	if (!channel) return { ok: false, status: 404, error: "channel_not_found" };
	if (channel.provider !== META_WHATSAPP_CLOUD) {
		return { ok: false, status: 409, error: "channel_not_whatsapp" };
	}
	const rawWabaId = channel.wabaId?.trim() ?? "";
	const wabaId = REAL_META_ID.test(rawWabaId) ? rawWabaId : null;
	const accessToken = (
		await resolveWabaManagementAccessToken(createAdminClient(), {
			workspaceId,
			wabaId,
		})
	)?.trim();
	if (!accessToken) {
		return { ok: false, status: 400, error: "missing_access_token" };
	}
	const appSecret = (
		await readWorkspaceSecret({
			workspaceId,
			kind: "webhook-signing-secret",
			allowMissing: true,
		}).catch(() => undefined)
	)?.trim();
	return {
		ok: true,
		context: {
			workspaceId,
			channelId,
			wabaId,
			accessToken,
			appSecret: appSecret || undefined,
		},
	};
};

const str = (value: unknown) =>
	typeof value === "string" && value ? value : null;

const throughputLevel = (value: unknown): string | null => {
	if (typeof value === "string") return str(value);
	if (value && typeof value === "object" && !Array.isArray(value)) {
		return str((value as Record<string, unknown>).level);
	}
	return null;
};

type PhoneRow = {
	id?: unknown;
	display_phone_number?: unknown;
	quality_rating?: unknown;
	throughput?: unknown;
};

export const readCredentialCheck = async (
	context: CredentialCheckContext,
	fetchFn: typeof fetch = fetch,
): Promise<CredentialCheckState> => {
	const { wabaId } = context;
	const [app, waba, phones] = await Promise.all([
		metaGraphRequest<{ id?: string; name?: string }>(
			context,
			"GET",
			"app",
			{ fields: "id,name" },
			fetchFn,
		),
		wabaId
			? metaGraphRequest<{ id?: string; name?: string }>(
					context,
					"GET",
					encodeURIComponent(wabaId),
					{ fields: "id,name" },
					fetchFn,
				)
			: Promise.resolve(null),
		wabaId
			? metaGraphRequest<{ data?: PhoneRow[] }>(
					context,
					"GET",
					`${encodeURIComponent(wabaId)}/phone_numbers`,
					{
						fields: "id,display_phone_number,quality_rating,throughput",
						limit: "100",
					},
					fetchFn,
				)
			: Promise.resolve(null),
	]);

	const errors: Array<CredentialCheckState["errors"][number]> = [];
	if (!app.ok) errors.push({ step: "app", ...app.error });
	if (waba && !waba.ok) errors.push({ step: "waba", ...waba.error });
	if (phones && !phones.ok) {
		errors.push({ step: "phone_numbers", ...phones.error });
	}

	const anyOk = app.ok || waba?.ok === true || phones?.ok === true;
	const rejected = [app, waba, phones].some(
		(result) =>
			result && !result.ok && result.error.code === INVALID_TOKEN_CODE,
	);
	const tokenValid = anyOk ? true : rejected ? false : null;

	let wabaVisible: boolean | null = null;
	if (waba?.ok) wabaVisible = true;
	else if (
		waba &&
		!waba.ok &&
		tokenValid === true &&
		typeof waba.error.code === "number" &&
		NOT_VISIBLE_CODES.has(waba.error.code)
	) {
		wabaVisible = false;
	}

	const numbers = phones?.ok
		? (phones.data.data ?? []).flatMap((row) => {
				const id = str(row.id);
				return id
					? [
							{
								id,
								displayPhoneNumber: str(row.display_phone_number),
								qualityRating: str(row.quality_rating),
								throughputLevel: throughputLevel(row.throughput),
							},
						]
					: [];
			})
		: [];

	return {
		wabaId,
		tokenValid,
		app:
			app.ok && str(app.data.id)
				? { id: app.data.id as string, name: str(app.data.name) }
				: null,
		wabaVisible,
		waba:
			waba?.ok && str(waba.data.id)
				? { id: waba.data.id as string, name: str(waba.data.name) }
				: null,
		numbers,
		errors,
	};
};
