import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { Constants, type Database } from "../../types";

// Compare JSON strings on the server, not via a batch key in a logged REST URL.
// Fetch only the membership index, never campaign payloads or recipient rows.
const INDEX = "id,workspace_id,family:metadata->batchKey";
const PAGE_SIZE = 1000;
const RUN_CHUNK = 15; // Keep filters + encoded UUIDs under 2 KiB.
// Hint the original FK column, not response_inbound_message_id. The empty
// embeds filter without returning messages: !inner counts valid outbound
// links and m=is.null counts their absence, even for a non-null message_id.
const MESSAGE = "m:messages!message_id";
const RUNS = `${INDEX},name,status,micro:metadata->microTag,
	total:campaign_recipients(count),
	queued:campaign_recipients(count,${MESSAGE}()),
	accepted:campaign_recipients(count,${MESSAGE}()),
	linked:campaign_recipients(count,${MESSAGE}!inner()),
	provider:campaign_recipients(count,${MESSAGE}!inner())`;

const count = z
	.tuple([z.object({ count: z.int().nonnegative() })])
	.transform(([row]) => row.count);
const member = z.object({
	id: z.uuid(),
	workspace_id: z.uuid(),
	family: z
		.unknown()
		.transform((value) =>
			typeof value === "string" && value.trim() ? value : null,
		),
});
const run = member.extend({
	name: z.string(),
	status: z.enum(Constants.public.Enums.campaign_status),
	micro: z.unknown(),
	total: count,
	queued: count,
	accepted: count,
	linked: count,
	provider: count,
});

const displayLabel = (label: unknown, family: string | null) => {
	if (
		typeof label !== "string" ||
		!label.trim() ||
		label.length > 200 ||
		(family && label.includes(family))
	)
		return null;
	return label;
};

function project(row: z.output<typeof run>) {
	if (
		row.queued + row.accepted + row.linked > row.total ||
		row.provider > row.linked
	)
		throw new Error("Invalid wave counts");
	return {
		id: row.id,
		name: displayLabel(row.name, row.family),
		status: row.status,
		microTag: displayLabel(row.micro, row.family),
		recipients: row.total,
		queuedUnsent: row.queued,
		acceptedUnlinked: row.accepted,
		linked: row.linked,
		withProviderId: row.provider,
	};
}

export interface CampaignWave {
	readonly hasFamily: boolean;
	readonly checkedAt: string;
	readonly runs: ReturnType<typeof project>[];
}

export async function getCampaignWaveFromSupabase(
	admin: SupabaseClient<Database>,
	workspaceId: string,
	campaignId: string,
): Promise<CampaignWave | null> {
	const deadline = AbortSignal.timeout(15000);
	const families = new Map<string, string | null>();
	let total: number | undefined;
	do {
		const offset = families.size;
		const result = await admin
			.from("campaigns")
			.select(INDEX, { count: "exact" })
			.eq("workspace_id", workspaceId)
			.order("id")
			.range(offset, offset + PAGE_SIZE - 1)
			.abortSignal(deadline);
		const page = z.array(member).safeParse(result.data);
		if (
			result.error ||
			!page.success ||
			result.count === null ||
			(total !== undefined && total !== result.count) ||
			page.data.length !== Math.min(PAGE_SIZE, result.count - offset)
		)
			throw new Error("Incomplete wave index");
		total = result.count;
		for (const row of page.data) {
			if (row.workspace_id !== workspaceId || families.has(row.id))
				throw new Error("Invalid wave member");
			families.set(row.id, row.family);
		}
	} while (families.size < total);

	const family = families.get(campaignId);
	if (family === undefined) return null;
	const ids = family
		? [...families.keys()].filter((id) => families.get(id) === family)
		: [campaignId];
	const runs: CampaignWave["runs"] = [];
	for (let i = 0; i < ids.length; i += RUN_CHUNK) {
		const pending = new Set(ids.slice(i, i + RUN_CHUNK));
		const result = await admin
			.from("campaigns")
			.select(RUNS)
			.eq("workspace_id", workspaceId)
			.in("id", [...pending])
			.eq("total.workspace_id", workspaceId)
			.eq("queued.workspace_id", workspaceId)
			.eq("queued.status", "queued")
			.eq("queued.m.workspace_id", workspaceId)
			.eq("queued.m.direction", "outbound")
			.is("queued.m", null)
			.eq("accepted.workspace_id", workspaceId)
			.eq("accepted.status", "accepted")
			.eq("accepted.m.workspace_id", workspaceId)
			.eq("accepted.m.direction", "outbound")
			.is("accepted.m", null)
			.eq("linked.workspace_id", workspaceId)
			.eq("linked.m.workspace_id", workspaceId)
			.eq("linked.m.direction", "outbound")
			.eq("provider.workspace_id", workspaceId)
			.eq("provider.m.workspace_id", workspaceId)
			.eq("provider.m.direction", "outbound")
			.filter("provider.m.provider_message_id", "match", "\\S")
			.order("id")
			.abortSignal(deadline);
		const page = z.array(run).safeParse(result.data);
		if (result.error || !page.success || page.data.length !== pending.size)
			throw new Error("Incomplete wave counts");
		for (const row of page.data) {
			if (
				row.workspace_id !== workspaceId ||
				row.family !== family ||
				!pending.delete(row.id)
			)
				throw new Error("Wave membership changed");
			// Keep the selected run visible even in a long, scrollable family.
			if (row.id === campaignId) runs.unshift(project(row));
			else runs.push(project(row));
		}
	}
	return {
		hasFamily: family !== null,
		checkedAt: new Date().toISOString(),
		runs,
	};
}
