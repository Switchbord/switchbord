import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";

export type WorkflowDefinitionStatus =
	| "draft"
	| "active"
	| "paused"
	| "archived";
export type WorkflowTriggerType =
	| "webhook"
	| "button"
	| "message_event"
	| "schedule"
	| "manual";
export type WorkflowRunStatus =
	| "received"
	| "running"
	| "completed"
	| "failed"
	| "skipped"
	| "dry_run";
export type WorkflowRunStepStatus =
	| "pending"
	| "running"
	| "completed"
	| "failed"
	| "skipped";

export interface WorkflowDefinitionRow {
	id: string;
	workspace_id: string;
	name: string;
	description: string | null;
	status: WorkflowDefinitionStatus;
	trigger_type: WorkflowTriggerType;
	trigger_config: Json;
	definition: Json;
	created_by: string | null;
	created_at: string;
	updated_at: string;
	published_at: string | null;
}

export interface WorkflowDefinitionActionSummary {
	readonly count: number;
	readonly labels: readonly string[];
}

export interface WorkflowDefinition {
	readonly id: string;
	readonly workspaceId: string;
	readonly name: string;
	readonly description: string;
	readonly status: WorkflowDefinitionStatus;
	readonly triggerType: WorkflowTriggerType;
	readonly triggerConfig: Record<string, Json>;
	readonly definition: Record<string, Json>;
	readonly createdBy?: string;
	readonly createdAt: string;
	readonly updatedAt: string;
	readonly publishedAt?: string;
	readonly actionSummary: WorkflowDefinitionActionSummary;
}

export interface WorkflowDefinitionCreateInput {
	readonly workspaceId: string;
	readonly createdBy: string;
	readonly name: string;
	readonly description?: string | null;
	readonly triggerType: WorkflowTriggerType;
	readonly triggerConfig?: Record<string, Json>;
	readonly definition?: Record<string, Json>;
}

type WorkflowDefinitionQueryResult<T> = {
	readonly data: T | null;
	readonly error: { readonly message: string } | null;
};

type WorkflowDefinitionQuery = PromiseLike<
	WorkflowDefinitionQueryResult<WorkflowDefinitionRow[]>
> & {
	select: (columns?: string) => WorkflowDefinitionQuery;
	eq: (column: string, value: unknown) => WorkflowDefinitionQuery;
	order: (
		column: string,
		options?: { readonly ascending?: boolean },
	) => WorkflowDefinitionQuery;
	range: (from: number, to: number) => WorkflowDefinitionQuery;
	insert: (row: Record<string, unknown>) => WorkflowDefinitionInsertQuery;
};

type WorkflowDefinitionInsertQuery = {
	select: (columns?: string) => WorkflowDefinitionInsertQuery;
	single: () => Promise<WorkflowDefinitionQueryResult<WorkflowDefinitionRow>>;
};

type WorkflowDefinitionAdminClient = {
	from: (table: "workflow_definitions") => WorkflowDefinitionQuery;
};

const WORKFLOW_TRIGGER_TYPES: ReadonlySet<string> = new Set([
	"webhook",
	"button",
	"message_event",
	"schedule",
	"manual",
]);

const WORKFLOW_STATUSES: ReadonlySet<string> = new Set([
	"draft",
	"active",
	"paused",
	"archived",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value && typeof value === "object" && !Array.isArray(value));

const normalizeJsonObject = (value: Json): Record<string, Json> =>
	isRecord(value) ? (value as Record<string, Json>) : {};

const asJson = (value: unknown): Json => value as Json;

const workflowDefinitionsTable = (admin: SupabaseClient<Database>) =>
	// Generated Supabase types lag this migration. Keep the shim local and table-specific.
	(admin as unknown as WorkflowDefinitionAdminClient).from(
		"workflow_definitions",
	);

const normalizeStatus = (value: string): WorkflowDefinitionStatus =>
	WORKFLOW_STATUSES.has(value) ? (value as WorkflowDefinitionStatus) : "draft";

const isWorkflowTriggerType = (value: unknown): value is WorkflowTriggerType =>
	typeof value === "string" && WORKFLOW_TRIGGER_TYPES.has(value);

const assertTriggerType = (value: unknown) => {
	if (!isWorkflowTriggerType(value)) {
		throw new Error("workflow_definition_trigger_type_invalid");
	}
};

const normalizeName = (name: string) => {
	const trimmed = name.trim();
	if (!trimmed) {
		throw new Error("workflow_definition_name_required");
	}
	if (trimmed.length > 120) {
		throw new Error("workflow_definition_name_too_long");
	}
	return trimmed;
};

const summarizeActions = (
	definition: Record<string, Json>,
): WorkflowDefinitionActionSummary => {
	const actions = definition.actions;
	if (!Array.isArray(actions)) {
		return { count: 0, labels: [] };
	}

	const labels = actions.map((action, index) => {
		if (!isRecord(action)) {
			return `Step ${index + 1}`;
		}
		if (typeof action.label === "string" && action.label.trim()) {
			return action.label.trim();
		}
		if (typeof action.type === "string" && action.type.trim()) {
			return action.type.trim();
		}
		return `Step ${index + 1}`;
	});

	return {
		count: actions.length,
		labels,
	};
};

export const mapWorkflowDefinitionRow = (
	row: WorkflowDefinitionRow,
): WorkflowDefinition => {
	const triggerConfig = normalizeJsonObject(row.trigger_config);
	const definition = normalizeJsonObject(row.definition);
	return {
		id: row.id,
		workspaceId: row.workspace_id,
		name: row.name,
		description: row.description ?? "",
		status: normalizeStatus(row.status),
		triggerType: row.trigger_type,
		triggerConfig,
		definition,
		createdBy: row.created_by ?? undefined,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		publishedAt: row.published_at ?? undefined,
		actionSummary: summarizeActions(definition),
	};
};

export const listWorkflowDefinitionsFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly limit?: number;
		readonly offset?: number;
	},
): Promise<WorkflowDefinition[]> => {
	if (!input.workspaceId) {
		throw new Error("workflow_definitions_workspace_required");
	}
	const limit = Math.min(Math.max(input.limit ?? 50, 1), 100);
	const offset = Math.max(input.offset ?? 0, 0);
	const { data, error } = await workflowDefinitionsTable(admin)
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.order("created_at", { ascending: false })
		.range(offset, offset + limit - 1);

	if (error) {
		throw new Error(`Failed to list workflow definitions: ${error.message}`);
	}

	return (data ?? []).map(mapWorkflowDefinitionRow);
};

export const createDraftWorkflowDefinitionInSupabase = async (
	admin: SupabaseClient<Database>,
	input: WorkflowDefinitionCreateInput,
): Promise<WorkflowDefinition> => {
	if (!input.workspaceId) {
		throw new Error("workflow_definitions_workspace_required");
	}
	if (!input.createdBy) {
		throw new Error("workflow_definition_creator_required");
	}
	assertTriggerType(input.triggerType);
	const name = normalizeName(input.name);
	const description = input.description?.trim() || null;

	const { data, error } = await workflowDefinitionsTable(admin)
		.insert({
			workspace_id: input.workspaceId,
			name,
			description,
			status: "draft",
			trigger_type: input.triggerType,
			trigger_config: asJson(input.triggerConfig ?? {}),
			definition: asJson(input.definition ?? {}),
			created_by: input.createdBy,
		})
		.select("*")
		.single();

	if (error || !data) {
		throw new Error(
			`Failed to create workflow definition: ${error?.message ?? "unknown"}`,
		);
	}

	return mapWorkflowDefinitionRow(data);
};
