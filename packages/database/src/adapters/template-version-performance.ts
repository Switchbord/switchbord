import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";

export type TemplateVersionPerformanceEvent = {
	readonly eventType: string;
	readonly field: string | null;
	readonly newValues: Json;
	readonly createdAt: string;
};

export type TemplateVersionPerformanceRollupRpcRow = {
	readonly workspace_id: string;
	readonly template_id: string;
	readonly template_version_id: string;
	readonly template_name: string;
	readonly version_number: number;
	readonly channel_id: string | null;
	readonly campaign_id: string | null;
	readonly rollup_date: string;
	readonly send_count: number;
	readonly delivered_count: number;
	readonly read_count: number;
	readonly failed_count: number;
	readonly replied_count: number;
	readonly conversion_proxy_count: number;
	readonly status_events: Json | null;
	readonly quality_events: Json | null;
};

export type TemplateVersionPerformanceRollup = {
	readonly workspaceId: string;
	readonly templateId: string;
	readonly templateVersionId: string;
	readonly templateName: string;
	readonly versionNumber: number;
	readonly channelId: string | null;
	readonly campaignId: string | null;
	readonly day: string;
	readonly sendCount: number;
	readonly deliveredCount: number;
	readonly readCount: number;
	readonly failedCount: number;
	readonly repliedCount: number;
	readonly conversionProxyCount: number;
	readonly deliveryRate: number;
	readonly readRate: number;
	readonly replyRate: number;
	readonly conversionProxyRate: number;
	readonly statusEvents: readonly TemplateVersionPerformanceEvent[];
	readonly qualityEvents: readonly TemplateVersionPerformanceEvent[];
};

export type TemplatePerformanceRow = TemplateVersionPerformanceRollup & {
	readonly timesUsed: number;
};

export type TemplateVersionPerformanceRollupOptions = {
	readonly startDate?: string | Date | null;
	readonly endDate?: string | Date | null;
};

const asDateParam = (
	value: string | Date | null | undefined,
): string | null => {
	if (!value) return null;
	if (value instanceof Date) return value.toISOString().slice(0, 10);
	return value;
};

const asCount = (value: number | string | null | undefined): number => {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : 0;
	}
	return 0;
};

const rate = (numerator: number, denominator: number): number => {
	if (denominator <= 0) return 0;
	return Math.round((numerator / denominator) * 1000) / 10;
};

const toJson = (value: unknown): Json =>
	(value === undefined ? null : value) as Json;

const asRecord = (value: unknown): Record<string, unknown> | null =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const normalizeEvents = (
	value: Json | null,
): readonly TemplateVersionPerformanceEvent[] => {
	if (!Array.isArray(value)) return [];

	return value.flatMap((entry) => {
		const event = asRecord(entry);
		if (!event) return [];

		return [
			{
				eventType:
					typeof event.event_type === "string"
						? event.event_type
						: typeof event.eventType === "string"
							? event.eventType
							: "unknown",
				field: typeof event.field === "string" ? event.field : null,
				newValues: toJson(event.new_values ?? event.newValues ?? {}),
				createdAt:
					typeof event.created_at === "string"
						? event.created_at
						: typeof event.createdAt === "string"
							? event.createdAt
							: "",
			},
		];
	});
};

export const mapTemplateVersionPerformanceRollup = (
	row: TemplateVersionPerformanceRollupRpcRow,
): TemplatePerformanceRow => {
	const sendCount = asCount(row.send_count);
	const deliveredCount = asCount(row.delivered_count);
	const readCount = asCount(row.read_count);
	const failedCount = asCount(row.failed_count);
	const repliedCount = asCount(row.replied_count);
	const conversionProxyCount = asCount(row.conversion_proxy_count);

	return {
		workspaceId: row.workspace_id,
		templateId: row.template_id,
		templateVersionId: row.template_version_id,
		templateName: row.template_name,
		versionNumber: asCount(row.version_number),
		channelId: row.channel_id,
		campaignId: row.campaign_id,
		day: row.rollup_date,
		timesUsed: sendCount,
		sendCount,
		deliveredCount,
		readCount,
		failedCount,
		repliedCount,
		conversionProxyCount,
		deliveryRate: rate(deliveredCount, sendCount),
		readRate: rate(readCount, sendCount),
		replyRate: rate(repliedCount, sendCount),
		conversionProxyRate: rate(conversionProxyCount, sendCount),
		statusEvents: normalizeEvents(row.status_events),
		qualityEvents: normalizeEvents(row.quality_events),
	};
};

export const getTemplateVersionPerformanceRollupsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	options: TemplateVersionPerformanceRollupOptions = {},
): Promise<TemplatePerformanceRow[]> => {
	// BORD-761: generated Supabase types do not include this new RPC until the
	// migration is applied and types are regenerated.
	// biome-ignore lint/suspicious/noExplicitAny: new RPC awaits generated Supabase types.
	const result = await (admin as any).rpc(
		"get_template_version_performance_rollups",
		{
			p_workspace_id: workspaceId,
			p_start_date: asDateParam(options.startDate),
			p_end_date: asDateParam(options.endDate),
		},
	);

	if (result.error) {
		throw new Error(
			`get template version performance rollups: ${result.error.message}`,
		);
	}

	return ((result.data ?? []) as TemplateVersionPerformanceRollupRpcRow[]).map(
		mapTemplateVersionPerformanceRollup,
	);
};
