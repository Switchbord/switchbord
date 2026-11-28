import {
	createAdminClient,
	listChannels,
	readWorkspaceSecret,
	resolveWabaManagementAccessToken,
} from "@repo/database";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import { appSecretProof } from "@repo/whatsapp/onboarding";

// Webhook delivery prerequisites that live on Meta's side, for one channel:
//  1. the WABA is subscribed to the app that issued the token
//     (GET/POST /{waba}/subscribed_apps). The manual own-app path never did
//     this, so Meta delivered nothing for a tenant (2026-11-27);
//  2. the callback Meta uses for the number (GET /{phone}?fields=
//     webhook_configuration) is Switchbord's `…/webhooks/meta?w=<workspace>`.
// The workspace's own management token is used, never a hosted env token.
// Calls are unsigned first; only if Meta demands `appsecret_proof` (the app
// has "Require App Secret" on) are they retried, signed with the workspace's
// saved App Secret ("Webhook Signing Secret"). The token never leaves here.

const REAL_META_ID = /^\d{5,30}$/;
const META_WHATSAPP_CLOUD = "meta_whatsapp_cloud";

type GraphError = {
	readonly code?: number;
	readonly message?: string;
	readonly fbtrace_id?: string;
};
type GraphResult<T> =
	| { readonly ok: true; readonly data: T }
	| { readonly ok: false; readonly error: GraphError };

export type WebhookSubscriptionContext = {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly wabaId: string;
	readonly phoneNumberId: string | null;
	readonly accessToken: string;
	readonly appSecret?: string;
};

export type WebhookSubscriptionState = {
	readonly wabaId: string;
	readonly tokenApp: {
		readonly id: string;
		readonly name: string | null;
	} | null;
	readonly subscribedApps: ReadonlyArray<{
		readonly id: string;
		readonly name: string | null;
	}>;
	/** The token's app is subscribed to this WABA (null when unknown). */
	readonly subscribed: boolean | null;
	readonly expectedCallbackUrl: string;
	/** Callback URLs Meta reports for this number, by level. */
	readonly callback: {
		readonly application: string | null;
		readonly whatsappBusinessAccount: string | null;
		readonly phoneNumber: string | null;
	} | null;
	/**
	 * The callback Meta uses (most specific level) reaches Switchbord's ingest:
	 * true for `matches` and `no_workspace_hint`, false for `mismatch` and
	 * `missing`, null when unknown (not read, or another workspace's hint).
	 */
	readonly callbackMatches: boolean | null;
	/** How the effective callback compares with ingest (null when not read). */
	readonly callbackStatus: CallbackStatus | null;
	readonly errors: ReadonlyArray<{
		readonly step: "subscribed_apps" | "app" | "webhook_configuration";
		readonly code?: number;
		readonly message?: string;
	}>;
};

type ContextResult =
	| { readonly ok: true; readonly context: WebhookSubscriptionContext }
	| { readonly ok: false; readonly status: number; readonly error: string };

export const expectedCallbackUrl = (workspaceId: string) =>
	`${(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3002").replace(/\/$/, "")}/webhooks/meta?w=${workspaceId}`;

/**
 * matches            – Switchbord's ingest with this workspace's `?w=`
 * no_workspace_hint  – Switchbord's ingest without `?w=`: delivery works (GET
 *                      verify finds the workspace by token, POST routes by
 *                      phone / WABA); the hint only makes routing faster
 * other_workspace_hint – Switchbord's ingest naming another workspace
 * mismatch           – another host, another path, or not a URL
 * missing            – Meta reports no callback at any level
 */
export type CallbackStatus =
	| "matches"
	| "no_workspace_hint"
	| "other_workspace_hint"
	| "mismatch"
	| "missing";

/** The ingest paths apps/api serves for Meta (both run the same pipeline). */
const META_INGEST_PATHS = new Set(["/webhooks/meta", "/webhooks/whatsapp"]);

export const classifyCallback = (
	effective: string | null,
	workspaceId: string,
): CallbackStatus => {
	if (!effective) return "missing";
	let actual: URL;
	try {
		actual = new URL(effective);
	} catch {
		return "mismatch";
	}
	const expected = new URL(expectedCallbackUrl(workspaceId));
	if (
		actual.origin !== expected.origin ||
		!META_INGEST_PATHS.has(actual.pathname)
	) {
		return "mismatch";
	}
	const hint = actual.searchParams.get("w");
	if (!hint) return "no_workspace_hint";
	return hint === workspaceId ? "matches" : "other_workspace_hint";
};

export const callbackReachesSwitchbord = (
	status: CallbackStatus,
): boolean | null =>
	status === "matches" || status === "no_workspace_hint"
		? true
		: status === "other_workspace_hint"
			? null
			: false;

export const resolveWebhookSubscriptionContext = async (
	workspaceId: string,
	channelId: string,
): Promise<ContextResult> => {
	// Workspace-scoped list: another workspace's channel is simply not found.
	const channels = await listChannels(workspaceId);
	const channel = channels.find((item) => item.id === channelId);
	if (!channel) return { ok: false, status: 404, error: "channel_not_found" };
	const wabaId = channel.wabaId?.trim() ?? "";
	if (channel.provider !== META_WHATSAPP_CLOUD || !REAL_META_ID.test(wabaId)) {
		return { ok: false, status: 409, error: "channel_missing_waba" };
	}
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
	const phoneNumberId = channel.phoneNumberId?.trim() ?? "";
	return {
		ok: true,
		context: {
			workspaceId,
			channelId,
			wabaId,
			phoneNumberId: REAL_META_ID.test(phoneNumberId) ? phoneNumberId : null,
			accessToken,
			appSecret: appSecret || undefined,
		},
	};
};

const needsProof = (error: GraphError) =>
	typeof error.message === "string" && /appsecret_proof/i.test(error.message);

/** Credentials for one Graph call: the token and, optionally, its app's secret. */
export type MetaGraphCredentials = {
	readonly accessToken: string;
	readonly appSecret?: string;
};

/**
 * One Graph request with the workspace's token. Unsigned first; retried once,
 * signed with `appsecret_proof`, only when Meta says the proof is required and
 * an App Secret is saved. Errors carry Meta's code/message (300 chars), never
 * the token, secret or request URL.
 */
export const metaGraphRequest = async <T>(
	context: MetaGraphCredentials,
	method: "GET" | "POST",
	path: string,
	query: Record<string, string> = {},
	fetchFn: typeof fetch = fetch,
): Promise<GraphResult<T>> => {
	const attempt = async (signed: boolean): Promise<GraphResult<T>> => {
		const params = new URLSearchParams(query);
		if (signed && context.appSecret) {
			params.set(
				"appsecret_proof",
				appSecretProof(context.accessToken, context.appSecret),
			);
		}
		const qs = params.toString();
		try {
			const res = await fetchFn(
				`https://graph.facebook.com/${resolveProviderApiVersion()}/${path}${qs ? `?${qs}` : ""}`,
				{
					method,
					headers: {
						Authorization: `Bearer ${context.accessToken}`,
						...(method === "POST"
							? { "Content-Type": "application/json" }
							: {}),
					},
					...(method === "POST" ? { body: "{}" } : {}),
					cache: "no-store",
					signal: AbortSignal.timeout(10_000),
				},
			);
			const body = (await res.json().catch(() => ({}))) as T & {
				error?: GraphError;
			};
			if (!res.ok || body.error) {
				const e = body.error ?? {};
				return {
					ok: false,
					error: {
						code: typeof e.code === "number" ? e.code : res.status,
						message:
							typeof e.message === "string"
								? e.message.slice(0, 300)
								: undefined,
						fbtrace_id: e.fbtrace_id,
					},
				};
			}
			return { ok: true, data: body };
		} catch {
			return { ok: false, error: { message: "graph_request_failed" } };
		}
	};
	const unsigned = await attempt(false);
	if (unsigned.ok || !context.appSecret || !needsProof(unsigned.error)) {
		return unsigned;
	}
	return attempt(true);
};

const str = (value: unknown) =>
	typeof value === "string" && value ? value : null;

export const readWebhookSubscription = async (
	context: WebhookSubscriptionContext,
	fetchFn: typeof fetch = fetch,
): Promise<WebhookSubscriptionState> => {
	const [apps, app, config] = await Promise.all([
		metaGraphRequest<{
			data?: Array<{ whatsapp_business_api_data?: Record<string, unknown> }>;
		}>(
			context,
			"GET",
			`${encodeURIComponent(context.wabaId)}/subscribed_apps`,
			{},
			fetchFn,
		),
		metaGraphRequest<{ id?: string; name?: string }>(
			context,
			"GET",
			"app",
			{ fields: "id,name" },
			fetchFn,
		),
		context.phoneNumberId
			? metaGraphRequest<{ webhook_configuration?: Record<string, unknown> }>(
					context,
					"GET",
					encodeURIComponent(context.phoneNumberId),
					{ fields: "webhook_configuration" },
					fetchFn,
				)
			: Promise.resolve(null),
	]);

	const errors: Array<WebhookSubscriptionState["errors"][number]> = [];
	const subscribedApps = apps.ok
		? (apps.data.data ?? []).flatMap((item) => {
				const id = str(item.whatsapp_business_api_data?.id);
				return id
					? [{ id, name: str(item.whatsapp_business_api_data?.name) }]
					: [];
			})
		: [];
	if (!apps.ok) errors.push({ step: "subscribed_apps", ...apps.error });
	const tokenApp =
		app.ok && str(app.data.id)
			? { id: app.data.id as string, name: str(app.data.name) }
			: null;
	if (!app.ok) errors.push({ step: "app", ...app.error });

	let callback: WebhookSubscriptionState["callback"] = null;
	if (config?.ok) {
		const wc = config.data.webhook_configuration ?? {};
		callback = {
			application: str(wc.application),
			whatsappBusinessAccount: str(wc.whatsapp_business_account),
			phoneNumber: str(wc.phone_number),
		};
	} else if (config && !config.ok) {
		errors.push({ step: "webhook_configuration", ...config.error });
	}

	const expected = expectedCallbackUrl(context.workspaceId);
	const effective =
		callback?.phoneNumber ??
		callback?.whatsappBusinessAccount ??
		callback?.application ??
		null;
	const callbackStatus = callback
		? classifyCallback(effective, context.workspaceId)
		: null;
	return {
		wabaId: context.wabaId,
		tokenApp,
		subscribedApps,
		// Unknown (null) unless both the list and the token's app were read: any
		// other app on the list (e.g. a previous provider's) is not our delivery.
		subscribed:
			apps.ok && tokenApp
				? subscribedApps.some((item) => item.id === tokenApp.id)
				: null,
		expectedCallbackUrl: expected,
		callback,
		callbackMatches: callbackStatus
			? callbackReachesSwitchbord(callbackStatus)
			: null,
		callbackStatus,
		errors,
	};
};

/** Subscribe the token's app to the channel's WABA (no callback override). */
export const subscribeWebhook = async (
	context: WebhookSubscriptionContext,
	fetchFn: typeof fetch = fetch,
): Promise<GraphResult<{ success?: boolean }>> =>
	metaGraphRequest<{ success?: boolean }>(
		context,
		"POST",
		`${encodeURIComponent(context.wabaId)}/subscribed_apps`,
		{},
		fetchFn,
	);
