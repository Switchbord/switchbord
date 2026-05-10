import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

export type MetaUsageCategory =
	| "authentication"
	| "marketing"
	| "service"
	| "utility";

export type MetaUsageWindow = "7d" | "30d" | "mtd";

export interface MetaUsageTotals {
	readonly sent: number;
	readonly deliveredTemplates: number;
	readonly read: number;
	readonly failed: number;
	readonly inboundFreeform: number;
	readonly freeServiceMessages: number;
	readonly estimatedCostUsd: number;
}

type MutableMetaUsageTotals = {
	sent: number;
	deliveredTemplates: number;
	read: number;
	failed: number;
	inboundFreeform: number;
	freeServiceMessages: number;
	estimatedCostUsd: number;
};

export interface MetaUsageSeriesPoint extends MetaUsageTotals {
	readonly date: string;
}

export interface MetaUsageCategoryRow extends MetaUsageTotals {
	readonly category: MetaUsageCategory;
}

export interface MetaUsageCountryRow extends MetaUsageTotals {
	readonly countryCode: string;
}

export interface MetaUsageCampaignRow extends MetaUsageTotals {
	readonly campaignId: string;
	readonly campaignName: string;
	readonly campaignStatus: string;
}

export interface MetaUsageOverview {
	readonly window: MetaUsageWindow;
	readonly generatedAt: string;
	readonly pricingModel: "meta_delivered_template_per_message_july_2025";
	readonly currency: "USD";
	readonly totals: MetaUsageTotals;
	readonly byDay: readonly MetaUsageSeriesPoint[];
	readonly byCategory: readonly MetaUsageCategoryRow[];
	readonly byCountry: readonly MetaUsageCountryRow[];
}

export const META_USAGE_CATEGORY_RATES_USD = {
	marketing: { default: 0.0625, it: 0.0572 },
	utility: { default: 0.01, it: 0.0061 },
	authentication: { default: 0.035, it: 0.0315 },
	service: { default: 0 },
} as const satisfies Record<MetaUsageCategory, Record<string, number>>;

const CHARGEABLE_TEMPLATE_CATEGORIES = new Set<MetaUsageCategory>([
	"authentication",
	"marketing",
	"utility",
]);

const parsePayload = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

const normalizeCategory = (value: unknown): MetaUsageCategory => {
	const raw = typeof value === "string" ? value.toLowerCase() : "";
	if (raw === "authentication" || raw === "marketing" || raw === "utility") {
		return raw;
	}
	return "service";
};

const normalizeCountry = (value: unknown): string => {
	const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
	return raw.length >= 2 ? raw : "unknown";
};

const roundCurrency = (value: number): number =>
	Math.round(value * 1_000_000) / 1_000_000;

export const calculateEstimatedMetaCost = (
	category: MetaUsageCategory,
	deliveredTemplateMessages: number,
	countryCode = "default",
): number => {
	if (!CHARGEABLE_TEMPLATE_CATEGORIES.has(category)) return 0;
	const rates: Record<string, number> = META_USAGE_CATEGORY_RATES_USD[category];
	const rate = rates[countryCode.toLowerCase()] ?? rates.default ?? 0;
	return roundCurrency(rate * deliveredTemplateMessages);
};

const windowStart = (window: MetaUsageWindow, now = new Date()): string => {
	if (window === "mtd") {
		return new Date(
			Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
		).toISOString();
	}
	const days = window === "30d" ? 30 : 7;
	return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
};

const emptyTotals = (): MutableMetaUsageTotals => ({
	sent: 0,
	deliveredTemplates: 0,
	read: 0,
	failed: 0,
	inboundFreeform: 0,
	freeServiceMessages: 0,
	estimatedCostUsd: 0,
});

const addTotals = (
	target: MetaUsageTotals,
	source: MetaUsageTotals,
): MutableMetaUsageTotals => ({
	sent: target.sent + source.sent,
	deliveredTemplates: target.deliveredTemplates + source.deliveredTemplates,
	read: target.read + source.read,
	failed: target.failed + source.failed,
	inboundFreeform: target.inboundFreeform + source.inboundFreeform,
	freeServiceMessages: target.freeServiceMessages + source.freeServiceMessages,
	estimatedCostUsd: roundCurrency(
		target.estimatedCostUsd + source.estimatedCostUsd,
	),
});

type MetaUsageEventRow = {
	readonly campaign_id?: string | null;
	readonly created_at: string;
	readonly entity_id: string;
	readonly event_type: string;
	readonly payload: unknown;
};

type RawMessageRow = {
	readonly id: string;
	readonly created_at: string;
	readonly status: string;
	readonly send_mode: string;
	readonly template_name: string | null;
	readonly payload: unknown;
	readonly contacts?: { readonly locale?: string | null } | null;
	templates?: { readonly category?: string | null } | null;
	campaign_recipients?: Array<{ readonly campaign_id?: string | null }> | null;
};

const eventFromMessageRow = (row: RawMessageRow): MetaUsageEventRow | null => {
	const payload = parsePayload(row.payload);
	const status = row.status;
	const templateCategory =
		typeof row.templates?.category === "string"
			? row.templates.category
			: payload.templateCategory;
	const countryCode =
		payload.countryCode ??
		payload.country ??
		payload.recipientCountry ??
		row.contacts?.locale;
	const campaignId = row.campaign_recipients?.find(
		(r) => r.campaign_id,
	)?.campaign_id;
	if (status === "failed") {
		return {
			campaign_id: campaignId ?? null,
			created_at: row.created_at,
			entity_id: row.id,
			event_type: "message.status_updated",
			payload: { category: templateCategory, countryCode, status: "failed" },
		};
	}
	if (
		row.send_mode === "template" &&
		(status === "delivered" ||
			status === "read" ||
			status === "sent" ||
			status === "queued")
	) {
		return {
			campaign_id: campaignId ?? null,
			created_at: row.created_at,
			entity_id: row.id,
			event_type: status === "read" ? "message.status_updated" : "delivered",
			payload: {
				category: templateCategory,
				countryCode,
				status: status === "read" ? "read" : "delivered",
			},
		};
	}
	return {
		campaign_id: campaignId ?? null,
		created_at: row.created_at,
		entity_id: row.id,
		event_type: "message.sent",
		payload: { category: "service", countryCode },
	};
};

const costKey = (messageId: string): string => messageId;

const aggregateEvents = (rows: readonly MetaUsageEventRow[]) => {
	let totals = emptyTotals();
	const byDay = new Map<string, MetaUsageTotals>();
	const byCategory = new Map<MetaUsageCategory, MetaUsageTotals>();
	const byCountry = new Map<string, MetaUsageTotals>();
	const byCampaign = new Map<string, MetaUsageTotals>();
	const chargedStatusKeys = new Set<string>();

	const apply = (
		row: MetaUsageEventRow,
		category: MetaUsageCategory,
		countryCode: string,
		delta: MetaUsageTotals,
	) => {
		const date = row.created_at.slice(0, 10);
		totals = addTotals(totals, delta);
		byDay.set(date, addTotals(byDay.get(date) ?? emptyTotals(), delta));
		byCategory.set(
			category,
			addTotals(byCategory.get(category) ?? emptyTotals(), delta),
		);
		byCountry.set(
			countryCode,
			addTotals(byCountry.get(countryCode) ?? emptyTotals(), delta),
		);
		if (row.campaign_id) {
			byCampaign.set(
				row.campaign_id,
				addTotals(byCampaign.get(row.campaign_id) ?? emptyTotals(), delta),
			);
		}
	};

	for (const row of rows) {
		const payload = parsePayload(row.payload);
		const category = normalizeCategory(
			payload.category ?? payload.templateCategory,
		);
		const countryCode = normalizeCountry(
			payload.countryCode ?? payload.country ?? payload.recipientCountry,
		);
		const status =
			typeof payload.status === "string" ? payload.status : undefined;
		const isDelivered = status === "delivered";
		const isRead = status === "read";
		const isFailed = status === "failed";
		const delta = emptyTotals();

		if (row.event_type === "message.sent" || row.event_type === "sent") {
			delta.sent = 1;
			if (category === "service") delta.freeServiceMessages = 1;
		} else if (
			row.event_type === "message.inbound_received" ||
			row.event_type === "received"
		) {
			delta.inboundFreeform = 1;
		} else if (row.event_type === "message.status_updated") {
			if (isFailed) delta.failed = 1;
			if (isRead) delta.read = 1;
			if (isDelivered || isRead) {
				const key = costKey(row.entity_id);
				if (!chargedStatusKeys.has(key)) {
					chargedStatusKeys.add(key);
					if (CHARGEABLE_TEMPLATE_CATEGORIES.has(category)) {
						delta.deliveredTemplates = 1;
						delta.estimatedCostUsd = calculateEstimatedMetaCost(
							category,
							1,
							countryCode,
						);
					} else {
						delta.freeServiceMessages = 1;
					}
				}
			}
		} else if (row.event_type === "delivered" || row.event_type === "read") {
			const key = costKey(row.entity_id);
			if (!chargedStatusKeys.has(key)) {
				chargedStatusKeys.add(key);
				delta.deliveredTemplates = CHARGEABLE_TEMPLATE_CATEGORIES.has(category)
					? 1
					: 0;
				delta.freeServiceMessages = category === "service" ? 1 : 0;
				delta.estimatedCostUsd = calculateEstimatedMetaCost(
					category,
					delta.deliveredTemplates,
					countryCode,
				);
			}
			if (row.event_type === "read") delta.read = 1;
		} else if (row.event_type === "failed") {
			delta.failed = 1;
		}

		apply(row, category, countryCode, delta);
	}

	return { totals, byDay, byCategory, byCountry, byCampaign };
};

const mapTotals = (totals: MetaUsageTotals): MetaUsageTotals => ({
	...totals,
	estimatedCostUsd: roundCurrency(totals.estimatedCostUsd),
});

export async function getMetaUsageOverview(
	admin: SupabaseClient<Database>,
	workspaceId: string,
	options?: { readonly now?: Date; readonly window?: MetaUsageWindow },
): Promise<MetaUsageOverview> {
	const window = options?.window ?? "7d";
	const since = windowStart(window, options?.now ?? new Date());
	try {
		const [
			{ data: eventRows, error: eventError },
			{ data: messageRows, error: messageError },
		] = await Promise.all([
			admin
				.from("messaging_events")
				.select("entity_id, event_type, payload, created_at, campaign_id")
				.eq("workspace_id", workspaceId)
				.gte("created_at", since)
				.in("event_type", [
					"message.sent",
					"message.status_updated",
					"message.inbound_received",
					"sent",
					"delivered",
					"read",
					"failed",
					"received",
				])
				.order("created_at", { ascending: true })
				.limit(100000),
			admin
				.from("messages")
				.select(
					"id, created_at, status, send_mode, template_name, payload, contacts(locale), templates(category), campaign_recipients(campaign_id)",
				)
				.eq("workspace_id", workspaceId)
				.eq("direction", "outbound")
				.gte("created_at", since)
				.order("created_at", { ascending: true })
				.limit(100000),
		]);

		if (eventError) throw eventError;
		if (messageError) throw messageError;
		const syntheticRows = (
			(messageRows ?? []) as unknown as RawMessageRow[]
		).flatMap((row) => {
			const mapped = eventFromMessageRow(row);
			return mapped ? [mapped] : [];
		});
		const aggregate = aggregateEvents([
			...((eventRows ?? []) as MetaUsageEventRow[]),
			...syntheticRows,
		]);
		return {
			window,
			generatedAt: (options?.now ?? new Date()).toISOString(),
			pricingModel: "meta_delivered_template_per_message_july_2025",
			currency: "USD",
			totals: mapTotals(aggregate.totals),
			byDay: Array.from(aggregate.byDay.entries())
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([date, totals]) => ({ date, ...mapTotals(totals) })),
			byCategory: Array.from(aggregate.byCategory.entries())
				.map(([category, totals]) => ({ category, ...mapTotals(totals) }))
				.sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd),
			byCountry: Array.from(aggregate.byCountry.entries())
				.map(([countryCode, totals]) => ({ countryCode, ...mapTotals(totals) }))
				.sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd),
		};
	} catch (error) {
		console.warn(
			`[observability] getMetaUsageOverview failed: ${error instanceof Error ? error.message : String(error)}`,
		);
		return {
			window,
			generatedAt: (options?.now ?? new Date()).toISOString(),
			pricingModel: "meta_delivered_template_per_message_july_2025",
			currency: "USD",
			totals: emptyTotals(),
			byDay: [],
			byCategory: [],
			byCountry: [],
		};
	}
}

export async function getMetaUsageByCampaign(
	admin: SupabaseClient<Database>,
	workspaceId: string,
	options?: { readonly now?: Date; readonly window?: MetaUsageWindow },
): Promise<readonly MetaUsageCampaignRow[]> {
	const window = options?.window ?? "7d";
	const since = windowStart(window, options?.now ?? new Date());
	try {
		const [
			{ data: eventRows, error: eventError },
			{ data: messageRows, error: messageError },
			{ data: campaignRows, error: campaignError },
		] = await Promise.all([
			admin
				.from("messaging_events")
				.select("entity_id, event_type, payload, created_at, campaign_id")
				.eq("workspace_id", workspaceId)
				.gte("created_at", since)
				.in("event_type", [
					"message.sent",
					"message.status_updated",
					"sent",
					"delivered",
					"read",
					"failed",
				])
				.order("created_at", { ascending: true })
				.limit(100000),
			admin
				.from("messages")
				.select(
					"id, created_at, status, send_mode, template_name, payload, contacts(locale), templates(category), campaign_recipients(campaign_id)",
				)
				.eq("workspace_id", workspaceId)
				.eq("direction", "outbound")
				.gte("created_at", since)
				.order("created_at", { ascending: true })
				.limit(100000),
			admin
				.from("campaigns")
				.select("id, name, status")
				.eq("workspace_id", workspaceId)
				.limit(1000),
		]);
		if (eventError) throw eventError;
		if (messageError) throw messageError;
		if (campaignError) throw campaignError;
		const aggregate = aggregateEvents([
			...((eventRows ?? []) as MetaUsageEventRow[]),
			...((messageRows ?? []) as unknown as RawMessageRow[]).flatMap((row) => {
				const mapped = eventFromMessageRow(row);
				return mapped ? [mapped] : [];
			}),
		]);
		const names = new Map(
			(
				(campaignRows ?? []) as Array<{
					id: string;
					name: string;
					status: string;
				}>
			).map((row) => [row.id, { name: row.name, status: row.status }]),
		);
		return Array.from(aggregate.byCampaign.entries())
			.map(([campaignId, totals]) => ({
				campaignId,
				campaignName: names.get(campaignId)?.name ?? "Unknown campaign",
				campaignStatus: names.get(campaignId)?.status ?? "unknown",
				...mapTotals(totals),
			}))
			.filter((row) => row.deliveredTemplates > 0 || row.failed > 0)
			.sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd);
	} catch (error) {
		console.warn(
			`[observability] getMetaUsageByCampaign failed: ${error instanceof Error ? error.message : String(error)}`,
		);
		return [];
	}
}
