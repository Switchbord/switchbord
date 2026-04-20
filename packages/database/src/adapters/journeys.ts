import type { Journey } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row } from "../../types";

import { expectData } from "./shared";
import { resolveWorkspaceContext } from "./workspaces";

// ─── JOURNEYS domain ───

export const mapJourneyStatus = (
	status: Row<"journeys">["status"],
): Journey["status"] => {
	switch (status) {
		case "active":
			return "active";
		case "paused":
			return "paused";
		default:
			return "draft";
	}
};

export const listJourneysFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<Journey[]> => {
	const { workspaceId: _resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const journeysResult = await admin
		.from("journeys")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("updated_at", { ascending: false });
	const journeyRows = expectData(
		journeysResult.data,
		journeysResult.error,
		"list journeys",
	);

	return journeyRows.map((journey) => ({
		id: journey.id,
		name: journey.name,
		trigger: journey.trigger,
		version: journey.version,
		status: mapJourneyStatus(journey.status),
		lastPublishedAt: journey.last_published_at ?? undefined,
	}));
};
