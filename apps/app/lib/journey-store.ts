import { createAdminClient } from "@repo/database";
import {
	DEFAULT_NODE_CONFIG,
	type JourneyDetail,
	type JourneyGraph,
	type JourneyGraphStatus,
	type JourneyRecord,
	journeyGraphSchema,
} from "@repo/domain";

// Supabase journey_status enum supports: draft, active, paused, archived,
// and — after 20260417050000_journey_graph — published. The graph editor
// only cares about draft | published | archived.
const toGraphStatus = (status: string | null): JourneyGraphStatus => {
	switch (status) {
		case "published":
			return "published";
		case "archived":
			return "archived";
		default:
			return "draft";
	}
};

const emptyGraph = (): JourneyGraph => {
	const triggerId = "trigger-1";
	const endId = "end-1";
	return {
		nodes: [
			{
				id: triggerId,
				type: "trigger",
				position: { x: 120, y: 120 },
				data: {
					type: "trigger",
					label: "Trigger",
					config: DEFAULT_NODE_CONFIG.trigger,
				},
			},
			{
				id: endId,
				type: "end",
				position: { x: 120, y: 360 },
				data: {
					type: "end",
					label: "End",
					config: DEFAULT_NODE_CONFIG.end,
				},
			},
		],
		edges: [
			{
				id: `${triggerId}->${endId}`,
				source: triggerId,
				target: endId,
			},
		],
	};
};

const parseGraph = (raw: unknown): JourneyGraph => {
	if (!raw || typeof raw !== "object") return emptyGraph();
	const parsed = journeyGraphSchema.safeParse(raw);
	if (parsed.success) return parsed.data;
	return emptyGraph();
};

type JourneyRow = {
	id: string;
	workspace_id: string;
	name: string;
	description: string | null;
	trigger: string;
	version: number;
	status: string;
	definition: unknown;
	last_published_at: string | null;
	created_by: string | null;
	created_at: string;
	updated_at: string;
};

const rowToRecord = (row: JourneyRow): JourneyRecord => ({
	id: row.id,
	workspaceId: row.workspace_id,
	name: row.name,
	description: row.description ?? undefined,
	status: toGraphStatus(row.status),
	version: row.version,
	createdBy: row.created_by,
	createdAt: row.created_at,
	updatedAt: row.updated_at,
	publishedAt: row.last_published_at,
});

export const listJourneysForWorkspace = async (
	workspaceId: string,
): Promise<JourneyRecord[]> => {
	const admin = createAdminClient();
	const { data, error } = await admin
		.from("journeys")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("updated_at", { ascending: false });

	if (error) {
		throw new Error(`list journeys: ${error.message}`);
	}

	return (data ?? []).map((row) => rowToRecord(row as unknown as JourneyRow));
};

export const getJourneyDetail = async (
	workspaceId: string,
	journeyId: string,
): Promise<JourneyDetail | null> => {
	const admin = createAdminClient();
	const { data, error } = await admin
		.from("journeys")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("id", journeyId)
		.maybeSingle();

	if (error) {
		throw new Error(`get journey: ${error.message}`);
	}
	if (!data) return null;

	const row = data as unknown as JourneyRow;
	return {
		...rowToRecord(row),
		graph: parseGraph(row.definition),
	};
};

export const createDraftJourney = async (input: {
	workspaceId: string;
	name: string;
	description?: string;
	trigger?: string;
	userId: string;
	graph?: JourneyGraph;
}): Promise<JourneyDetail> => {
	const admin = createAdminClient();
	const graph = input.graph ?? emptyGraph();
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const { data, error } = await (admin as any)
		.from("journeys")
		.insert({
			workspace_id: input.workspaceId,
			name: input.name,
			description: input.description,
			trigger: input.trigger ?? "message.inbound",
			status: "draft",
			definition: graph,
			created_by: input.userId,
			updated_by: input.userId,
		})
		.select("*")
		.single();

	if (error || !data) {
		throw new Error(`create journey: ${error?.message ?? "no data"}`);
	}

	const row = data as unknown as JourneyRow;
	return { ...rowToRecord(row), graph };
};

export const updateJourneyGraph = async (input: {
	workspaceId: string;
	journeyId: string;
	userId: string;
	graph: JourneyGraph;
	name?: string;
	description?: string;
}): Promise<JourneyDetail> => {
	const admin = createAdminClient();
	const patch: Record<string, unknown> = {
		definition: input.graph,
		updated_by: input.userId,
		updated_at: new Date().toISOString(),
	};
	if (input.name !== undefined) patch.name = input.name;
	if (input.description !== undefined) patch.description = input.description;

	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const { data, error } = await (admin as any)
		.from("journeys")
		.update(patch)
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.journeyId)
		.select("*")
		.single();

	if (error || !data) {
		throw new Error(`update journey: ${error?.message ?? "no data"}`);
	}

	const row = data as unknown as JourneyRow;
	return { ...rowToRecord(row), graph: parseGraph(row.definition) };
};

export const deleteJourney = async (
	workspaceId: string,
	journeyId: string,
): Promise<void> => {
	const admin = createAdminClient();
	const { error } = await admin
		.from("journeys")
		.delete()
		.eq("workspace_id", workspaceId)
		.eq("id", journeyId);

	if (error) {
		throw new Error(`delete journey: ${error.message}`);
	}
};

export const publishJourney = async (input: {
	workspaceId: string;
	journeyId: string;
	userId: string;
	graph: JourneyGraph;
}): Promise<{ versionNumber: number; publishedAt: string }> => {
	const admin = createAdminClient();

	const { data: existing, error: readError } = await admin
		.from("journeys")
		.select("version")
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.journeyId)
		.single();

	if (readError || !existing) {
		throw new Error(`publish journey: ${readError?.message ?? "not found"}`);
	}

	const nextVersion =
		((existing as unknown as { version: number }).version ?? 0) + 1;
	const publishedAt = new Date().toISOString();

	// journey_versions isn't in the generated types yet; cast the client.
	const snapshot = await (
		admin as unknown as {
			from: (t: string) => {
				insert: (payload: Record<string, unknown>) => Promise<{
					error: { message: string } | null;
				}>;
			};
		}
	)
		.from("journey_versions")
		.insert({
			journey_id: input.journeyId,
			version_number: nextVersion,
			graph: input.graph,
			created_by: input.userId,
		});

	if (snapshot.error) {
		throw new Error(`snapshot journey version: ${snapshot.error.message}`);
	}

	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const { error: updateError } = await (admin as any)
		.from("journeys")
		.update({
			status: "published",
			version: nextVersion,
			last_published_at: publishedAt,
			definition: input.graph,
			updated_by: input.userId,
		})
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.journeyId);

	if (updateError) {
		throw new Error(`update journey on publish: ${updateError.message}`);
	}

	return { versionNumber: nextVersion, publishedAt };
};
