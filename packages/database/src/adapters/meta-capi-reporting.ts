import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

export interface MetaCapiHealthSummary {
	readonly workspaceId: string;
	readonly channelId?: string;
	readonly pending: number;
	readonly sent: number;
	readonly failed: number;
	readonly dryRun: number;
	readonly suppressed: number;
	readonly lastSentAt: string | null;
	readonly lastError: string | null;
}

type EventRow = {
	readonly status: string;
	readonly sent_at?: string | null;
	readonly created_at?: string | null;
	readonly last_error?: string | null;
};

export async function getMetaCapiHealthSummary(
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly channelId?: string },
): Promise<MetaCapiHealthSummary> {
	// biome-ignore lint/suspicious/noExplicitAny: meta_capi_events pending generated-types refresh.
	let query = (admin as any)
		.from("meta_capi_events")
		.select("status, sent_at, created_at, last_error")
		.eq("workspace_id", input.workspaceId);
	if (input.channelId) query = query.eq("channel_id", input.channelId);
	const result = await query;
	if (result.error) {
		throw new Error(`read meta capi health: ${result.error.message}`);
	}
	const rows = (result.data ?? []) as EventRow[];
	const byStatus = (status: string) =>
		rows.filter((row) => row.status === status).length;
	const sentTimes = rows
		.map((row) => row.sent_at)
		.filter((value): value is string => typeof value === "string")
		.sort();
	const errorRows = rows
		.filter(
			(row) => typeof row.last_error === "string" && row.last_error.length > 0,
		)
		.sort((left, right) =>
			String(left.created_at ?? "").localeCompare(
				String(right.created_at ?? ""),
			),
		);
	return {
		workspaceId: input.workspaceId,
		...(input.channelId ? { channelId: input.channelId } : {}),
		pending: byStatus("pending"),
		sent: byStatus("sent"),
		failed: byStatus("failed"),
		dryRun: byStatus("dry_run"),
		suppressed: byStatus("suppressed"),
		lastSentAt: sentTimes.at(-1) ?? null,
		lastError: errorRows.at(-1)?.last_error ?? null,
	};
}
