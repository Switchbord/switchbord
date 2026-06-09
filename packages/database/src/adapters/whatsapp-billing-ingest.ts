import { META_API_VERSION_DEFAULT } from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { keys } from "../../keys";
import type { Database } from "../../types";
import { readWorkspaceSecret } from "../vault-store";

/**
 * BORD-852 — WhatsApp billing / charges ingestion (Meta WABA analytics).
 *
 * Resolves the workspace's active WhatsApp channel(s) that carry a `waba_id`,
 * reads the Meta token from Vault (kind `meta-ads-token`, falling back to
 * `meta-access-token` — GB's `meta-access-token` already carries
 * read_insights + whatsapp_business_management scopes so the reuse works),
 * reads the WABA native currency, then pulls:
 *
 *   - pricing_analytics  (authoritative charges: volume + cost by
 *                         PRICING_CATEGORY × PRICING_TYPE, in WABA currency)
 *   - analytics (legacy)  (sent / delivered message counts)
 *
 * for the requested window, and idempotently upserts the results into
 * `whatsapp_billing_daily` and `whatsapp_messaging_daily`.
 *
 * Failure semantics: FAIL-OPEN. Every Graph failure is logged with a COARSE
 * error code only (never the token, never the full body) and folded into the
 * returned summary's `error` field; we never throw on a Graph failure so the
 * cron / manual refresh can't storm Meta on a token outage.
 *
 * SECURITY: the Meta token only ever travels in the Authorization header —
 * never in the URL, never in logs. Error bodies from Meta are sliced.
 */

const GRAPH_BASE = "https://graph.facebook.com";

// Day in seconds; pricing_analytics + analytics take a unix start/end window.
const DAY_SECONDS = 24 * 60 * 60;

export type SyncBillingOptions = {
	readonly sinceDays?: number;
};

export type SyncBillingSummary = {
	/** True when at least one channel had a waba_id AND a token was resolved. */
	readonly configured: boolean;
	/** Number of distinct dates with at least one upserted row. */
	readonly daysIngested: number;
	/** Number of channels (waba_ids) processed. */
	readonly channelsProcessed: number;
	/** Coarse error code when a Graph / write step failed (fail-open). */
	readonly error?: string;
};

type ChannelRow = {
	readonly id: string;
	readonly waba_id: string | null;
};

type WabaBaseNode = {
	readonly id?: string;
	readonly name?: string;
	readonly currency?: string;
	readonly timezone_id?: string;
};

type PricingDataPoint = {
	readonly start?: number;
	readonly end?: number;
	readonly pricing_type?: string;
	readonly pricing_category?: string;
	readonly volume?: number;
	readonly cost?: number;
};

type PricingAnalyticsNode = {
	readonly pricing_analytics?: {
		readonly data?: ReadonlyArray<{
			readonly data_points?: ReadonlyArray<PricingDataPoint>;
		}>;
	};
};

type AnalyticsDataPoint = {
	readonly start?: number;
	readonly end?: number;
	readonly sent?: number;
	readonly delivered?: number;
};

type AnalyticsNode = {
	readonly analytics?: {
		readonly data_points?: ReadonlyArray<AnalyticsDataPoint>;
	};
};

type MetaErrorBody = {
	readonly error?: {
		readonly code?: number;
		readonly type?: string;
		readonly message?: string;
	};
};

const parseMetaError = (body: string): MetaErrorBody | null => {
	if (!body) return null;
	try {
		return JSON.parse(body) as MetaErrorBody;
	} catch {
		return null;
	}
};

/** Coarse error code from a non-ok Graph response (never echoes the body). */
const coarseGraphError = (status: number, body: string): string => {
	const parsed = parseMetaError(body);
	const code = parsed?.error?.code;
	if (typeof code === "number") return `meta_graph_${code}`;
	return `meta_graph_http_${status}`;
};

/**
 * GET a Graph node with `fields`. Token in the Authorization header only.
 * Returns the parsed JSON on success or a coarse error otherwise (fail-open).
 */
const fetchGraph = async <T>(
	node: string,
	fields: string,
	accessToken: string,
): Promise<
	{ ok: true; data: T } | { ok: false; status: number; errorCode: string }
> => {
	const url = `${GRAPH_BASE}/${META_API_VERSION_DEFAULT}/${encodeURIComponent(
		node,
	)}?fields=${encodeURIComponent(fields)}`;
	let response: Response;
	try {
		response = await fetch(url, {
			cache: "no-store",
			headers: { Authorization: `Bearer ${accessToken}` },
		});
	} catch {
		return { ok: false, status: 0, errorCode: "meta_graph_network_error" };
	}
	const text = await response.text();
	if (!response.ok) {
		return {
			ok: false,
			status: response.status,
			errorCode: coarseGraphError(response.status, text.slice(0, 1000)),
		};
	}
	try {
		return { ok: true, data: JSON.parse(text) as T };
	} catch {
		return {
			ok: false,
			status: response.status,
			errorCode: "meta_graph_parse_error",
		};
	}
};

/** Convert a unix-seconds timestamp to a UTC date string (YYYY-MM-DD). */
const unixToDateStr = (unixSeconds: number): string =>
	new Date(unixSeconds * 1000).toISOString().slice(0, 10);

const toInt = (value: number | undefined): number =>
	typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;

const toNumber = (value: number | undefined): number =>
	typeof value === "number" && Number.isFinite(value) ? value : 0;

const isNumericWabaId = (value: string | null | undefined): value is string =>
	typeof value === "string" && /^\d{5,}$/.test(value.trim());

/**
 * Sync billing + messaging metrics for a workspace. Fail-open: returns a
 * summary instead of throwing on any Graph / token failure.
 */
export const syncWorkspaceBillingMetrics = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	options: SyncBillingOptions = {},
): Promise<SyncBillingSummary> => {
	const sinceDays = Math.max(1, Math.min(365, options.sinceDays ?? 30));

	// 1. Resolve active WhatsApp channels that carry a waba_id.
	// biome-ignore lint/suspicious/noExplicitAny: waba_id may lag generated types.
	const channelLookup = await (admin as any)
		.from("channels")
		.select("id, waba_id")
		.eq("workspace_id", workspaceId)
		.eq("is_active", true)
		.not("waba_id", "is", null);
	if (channelLookup.error) {
		console.warn(
			`[whatsapp-billing] resolve channels failed for ws=${workspaceId}: ${channelLookup.error.message}`,
		);
		return {
			configured: false,
			daysIngested: 0,
			channelsProcessed: 0,
			error: "resolve_channels_failed",
		};
	}
	// Only real Meta WABA ids are numeric. Local seed/test rows can carry
	// placeholders like `waba-1` or `0`; skip them so the cron doesn't spam Meta
	// with guaranteed 100/33 errors or mark an otherwise valid workspace as errored.
	const channels = ((channelLookup.data ?? []) as ChannelRow[]).filter((c) =>
		isNumericWabaId(c.waba_id),
	);
	if (channels.length === 0) {
		return { configured: false, daysIngested: 0, channelsProcessed: 0 };
	}

	// 2. Resolve the Meta token (meta-ads-token -> meta-access-token fallback).
	const env = keys();
	const fallbackValue =
		process.env.NODE_ENV === "production"
			? undefined
			: env.WHATSAPP_META_ACCESS_TOKEN;
	let accessToken = await readWorkspaceSecret({
		workspaceId,
		kind: "meta-ads-token",
		allowMissing: true,
	});
	if (!accessToken?.trim()) {
		accessToken = await readWorkspaceSecret({
			workspaceId,
			kind: "meta-access-token",
			allowMissing: true,
			fallbackValue,
		});
	}
	if (!accessToken?.trim()) {
		return { configured: false, daysIngested: 0, channelsProcessed: 0 };
	}
	const token = accessToken.trim();

	// Window: [now - sinceDays, now], unix seconds.
	const endUnix = Math.floor(Date.now() / 1000);
	const startUnix = endUnix - sinceDays * DAY_SECONDS;

	const ingestedDates = new Set<string>();
	let channelsProcessed = 0;
	let firstError: string | undefined;

	for (const channel of channels) {
		const wabaId = (channel.waba_id as string).trim();

		// 2a. WABA base node -> native currency.
		const baseResult = await fetchGraph<WabaBaseNode>(
			wabaId,
			"id,name,currency,timezone_id",
			token,
		);
		if (!baseResult.ok) {
			firstError ??= baseResult.errorCode;
			console.warn(
				`[whatsapp-billing] base node failed waba=${wabaId} ws=${workspaceId}: ${baseResult.errorCode}`,
			);
			continue;
		}
		const currency = baseResult.data.currency?.trim() || "USD";
		channelsProcessed += 1;

		// 2b. pricing_analytics (authoritative charges).
		// Pass raw Graph field syntax here; fetchGraph URL-encodes the full
		// `fields` value exactly once. Pre-encoding the dimensions payload would
		// double-encode `%5B` -> `%255B` and Meta rejects/ignores the dimensions.
		const pricingFields = `pricing_analytics.start(${startUnix}).end(${endUnix}).granularity(DAILY).dimensions(["PRICING_CATEGORY","PRICING_TYPE"])`;
		const pricingResult = await fetchGraph<PricingAnalyticsNode>(
			wabaId,
			pricingFields,
			token,
		);
		if (pricingResult.ok) {
			const billingRows: Record<string, unknown>[] = [];
			const dataSets = pricingResult.data.pricing_analytics?.data ?? [];
			for (const dataSet of dataSets) {
				for (const point of dataSet.data_points ?? []) {
					if (typeof point.start !== "number") continue;
					const date = unixToDateStr(point.start);
					const category = point.pricing_category ?? "UNKNOWN";
					const type = point.pricing_type ?? "UNKNOWN";
					ingestedDates.add(date);
					billingRows.push({
						workspace_id: workspaceId,
						channel_id: channel.id,
						waba_id: wabaId,
						date,
						pricing_category: category,
						pricing_type: type,
						currency,
						message_volume: toInt(point.volume),
						charge_amount: toNumber(point.cost),
						synced_at: new Date().toISOString(),
					});
				}
			}
			if (billingRows.length > 0) {
				// biome-ignore lint/suspicious/noExplicitAny: new table lags generated types.
				const upsert = await (admin as any)
					.from("whatsapp_billing_daily")
					.upsert(billingRows, {
						onConflict:
							"workspace_id,waba_id,date,pricing_category,pricing_type",
					});
				if (upsert.error) {
					firstError ??= "billing_upsert_failed";
					console.warn(
						`[whatsapp-billing] billing upsert failed waba=${wabaId} ws=${workspaceId}: ${upsert.error.message}`,
					);
				}
			}
		} else {
			firstError ??= pricingResult.errorCode;
			console.warn(
				`[whatsapp-billing] pricing_analytics failed waba=${wabaId} ws=${workspaceId}: ${pricingResult.errorCode}`,
			);
		}

		// 2c. analytics (legacy sent/delivered counts).
		const analyticsFields = `analytics.start(${startUnix}).end(${endUnix}).granularity(DAY)`;
		const analyticsResult = await fetchGraph<AnalyticsNode>(
			wabaId,
			analyticsFields,
			token,
		);
		if (analyticsResult.ok) {
			const messagingRows: Record<string, unknown>[] = [];
			for (const point of analyticsResult.data.analytics?.data_points ?? []) {
				if (typeof point.start !== "number") continue;
				const date = unixToDateStr(point.start);
				ingestedDates.add(date);
				messagingRows.push({
					workspace_id: workspaceId,
					channel_id: channel.id,
					waba_id: wabaId,
					date,
					sent: toInt(point.sent),
					delivered: toInt(point.delivered),
					synced_at: new Date().toISOString(),
				});
			}
			if (messagingRows.length > 0) {
				// biome-ignore lint/suspicious/noExplicitAny: new table lags generated types.
				const upsert = await (admin as any)
					.from("whatsapp_messaging_daily")
					.upsert(messagingRows, { onConflict: "workspace_id,waba_id,date" });
				if (upsert.error) {
					firstError ??= "messaging_upsert_failed";
					console.warn(
						`[whatsapp-billing] messaging upsert failed waba=${wabaId} ws=${workspaceId}: ${upsert.error.message}`,
					);
				}
			}
		} else {
			firstError ??= analyticsResult.errorCode;
			console.warn(
				`[whatsapp-billing] analytics failed waba=${wabaId} ws=${workspaceId}: ${analyticsResult.errorCode}`,
			);
		}
	}

	return {
		configured: true,
		daysIngested: ingestedDates.size,
		channelsProcessed,
		error: firstError,
	};
};

/**
 * Cron entry point: sync billing metrics for every workspace that has at least
 * one active WhatsApp channel carrying a waba_id. Fail-open per workspace —
 * one workspace's Graph outage never aborts the rest.
 */
export const syncAllWorkspacesBillingMetrics = async (
	admin: SupabaseClient<Database>,
	options: SyncBillingOptions = {},
): Promise<{ workspacesProcessed: number; totalDaysIngested: number }> => {
	// biome-ignore lint/suspicious/noExplicitAny: waba_id may lag generated types.
	const lookup = await (admin as any)
		.from("channels")
		.select("workspace_id, waba_id")
		.eq("is_active", true)
		.not("waba_id", "is", null);
	if (lookup.error) {
		console.warn(
			`[whatsapp-billing] resolve workspaces failed: ${lookup.error.message}`,
		);
		return { workspacesProcessed: 0, totalDaysIngested: 0 };
	}
	const workspaceIds = new Set<string>();
	for (const row of (lookup.data ?? []) as Array<{
		workspace_id?: string;
		waba_id?: string | null;
	}>) {
		if (row.workspace_id && isNumericWabaId(row.waba_id)) {
			workspaceIds.add(row.workspace_id);
		}
	}

	let workspacesProcessed = 0;
	let totalDaysIngested = 0;
	for (const workspaceId of workspaceIds) {
		const summary = await syncWorkspaceBillingMetrics(
			admin,
			workspaceId,
			options,
		);
		if (summary.configured) workspacesProcessed += 1;
		totalDaysIngested += summary.daysIngested;
	}
	return { workspacesProcessed, totalDaysIngested };
};
