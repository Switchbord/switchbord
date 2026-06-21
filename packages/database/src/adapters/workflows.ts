import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { nowIso } from "./shared";
import { compileTransactionalTemplateComponents } from "./transactional-template-sends";

export type WorkflowDefinitionStatus =
	| "draft"
	| "active"
	| "paused"
	| "archived";
export type WorkflowTriggerType =
	| "webhook"
	| "call_missed"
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

export interface WorkflowRunRow {
	id: string;
	workspace_id: string;
	workflow_id: string;
	trigger_type: WorkflowTriggerType;
	trigger_ref_id: string | null;
	status: WorkflowRunStatus;
	input_summary: Json;
	output_summary: Json;
	error_code: string | null;
	error_message: string | null;
	started_at: string | null;
	finished_at: string | null;
	created_at: string;
}

export interface WorkflowRunStepRow {
	id: string;
	workspace_id: string;
	run_id: string;
	step_key: string;
	step_type: string;
	status: WorkflowRunStepStatus;
	input_summary: Json;
	output_summary: Json;
	error_code: string | null;
	error_message: string | null;
	started_at: string | null;
	finished_at: string | null;
	created_at: string;
}

export interface WebhookWorkflowDryRunInput {
	readonly workflowId: string;
	readonly workspaceId: string;
	readonly webhookConfigId: string;
	readonly inboundRunId: string;
	readonly payload: unknown;
	readonly idempotencyKey?: string;
}

export interface CallMissedWorkflowRunInput {
	readonly workflowId: string;
	readonly workspaceId: string;
	readonly callEventId: string;
	readonly callId: string;
	readonly pathwayId: string;
	readonly payload: unknown;
	readonly idempotencyKey?: string;
}

export interface WorkflowRunExecutionSummary {
	readonly id: string;
	readonly status: "dry_run" | "failed";
	readonly stepCount: number;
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
	maybeSingle: () => Promise<
		WorkflowDefinitionQueryResult<WorkflowDefinitionRow>
	>;
	insert: (row: Record<string, unknown>) => WorkflowDefinitionInsertQuery;
};

type WorkflowDefinitionInsertQuery = {
	select: (columns?: string) => WorkflowDefinitionInsertQuery;
	single: () => Promise<WorkflowDefinitionQueryResult<WorkflowDefinitionRow>>;
};

type WorkflowDefinitionAdminClient = {
	from: (table: "workflow_definitions") => WorkflowDefinitionQuery;
};

type WorkflowRunQueryResult<T> = {
	readonly data: T | null;
	readonly error: { readonly message: string } | null;
};

type WorkflowRunQuery = PromiseLike<
	WorkflowRunQueryResult<WorkflowRunRow[]>
> & {
	select: (columns?: string) => WorkflowRunQuery;
	eq: (column: string, value: unknown) => WorkflowRunQuery;
	maybeSingle: () => Promise<WorkflowRunQueryResult<WorkflowRunRow>>;
	insert: (row: Record<string, unknown>) => WorkflowRunInsertQuery;
	update: (row: Record<string, unknown>) => WorkflowRunQuery;
};

type WorkflowRunInsertQuery = {
	select: (columns?: string) => WorkflowRunInsertQuery;
	single: () => Promise<WorkflowRunQueryResult<WorkflowRunRow>>;
};

type WorkflowRunStepQueryResult<T> = {
	readonly data: T | null;
	readonly error: { readonly message: string } | null;
};

type WorkflowRunStepQuery = PromiseLike<
	WorkflowRunStepQueryResult<WorkflowRunStepRow[]>
> & {
	insert: (row: Record<string, unknown>) => WorkflowRunStepInsertQuery;
};

type WorkflowRunStepInsertQuery = {
	select: (columns?: string) => WorkflowRunStepInsertQuery;
	single: () => Promise<WorkflowRunStepQueryResult<WorkflowRunStepRow>>;
};

type WorkflowRunAdminClient = {
	from: (table: "workflow_runs") => WorkflowRunQuery;
};

type WorkflowRunStepAdminClient = {
	from: (table: "workflow_run_steps") => WorkflowRunStepQuery;
};

const WORKFLOW_TRIGGER_TYPES: ReadonlySet<string> = new Set([
	"webhook",
	"call_missed",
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

const workflowRunsTable = (admin: SupabaseClient<Database>) =>
	// Generated Supabase types lag this migration. Keep the shim local and table-specific.
	(admin as unknown as WorkflowRunAdminClient).from("workflow_runs");

const workflowRunStepsTable = (admin: SupabaseClient<Database>) =>
	// Generated Supabase types lag this migration. Keep the shim local and table-specific.
	(admin as unknown as WorkflowRunStepAdminClient).from("workflow_run_steps");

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

const PATH_PREFIX = "path:";
const LITERAL_PREFIX = "literal:";
const JSON_PREFIX = "json:";
const UNSAFE_PATH_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

const getByDotPath = (input: unknown, path: string): unknown => {
	if (!path) return undefined;
	return path.split(".").reduce<unknown>((current, segment) => {
		if (current === null || current === undefined) return undefined;
		if (Array.isArray(current) && /^\d+$/.test(segment)) {
			return current[Number(segment)];
		}
		if (typeof current === "object") {
			return (current as Record<string, unknown>)[segment];
		}
		return undefined;
	}, input);
};

const resolveMappingValue = (payload: unknown, expression: string): unknown => {
	if (expression.startsWith(PATH_PREFIX)) {
		return getByDotPath(payload, expression.slice(PATH_PREFIX.length).trim());
	}
	if (expression.startsWith(LITERAL_PREFIX)) {
		return expression.slice(LITERAL_PREFIX.length);
	}
	if (expression.startsWith(JSON_PREFIX)) {
		try {
			return JSON.parse(expression.slice(JSON_PREFIX.length));
		} catch {
			return undefined;
		}
	}
	return getByDotPath(payload, expression);
};

const shouldCreateArrayForChild = (segment: string, nextSegment: string) =>
	segment === "url" && /^\d+$/.test(nextSegment);

const setByDotPath = (
	target: Record<string, unknown>,
	path: string,
	value: unknown,
) => {
	const segments = path.split(".").filter(Boolean);
	if (segments.length === 0) return;
	if (segments.some((segment) => UNSAFE_PATH_SEGMENTS.has(segment))) {
		throw new Error("unsafe_workflow_mapping_target");
	}
	let current: Record<string, unknown> | unknown[] = target;
	segments.forEach((segment, index) => {
		const isLast = index === segments.length - 1;
		if (isLast) {
			if (Array.isArray(current) && /^\d+$/.test(segment)) {
				current[Number(segment)] = value;
			} else {
				(current as Record<string, unknown>)[segment] = value;
			}
			return;
		}

		const nextSegment = segments[index + 1] ?? "";
		const nextContainer = shouldCreateArrayForChild(segment, nextSegment)
			? []
			: {};
		if (Array.isArray(current) && /^\d+$/.test(segment)) {
			const numericSegment = Number(segment);
			if (!current[numericSegment]) current[numericSegment] = nextContainer;
			current = current[numericSegment] as Record<string, unknown> | unknown[];
			return;
		}

		const record = current as Record<string, unknown>;
		if (!record[segment]) record[segment] = nextContainer;
		current = record[segment] as Record<string, unknown> | unknown[];
	});
};

const mapWebhookPayload = (
	payload: unknown,
	mapping: Record<string, unknown>,
): Record<string, unknown> => {
	const mapped: Record<string, unknown> = {};
	for (const [target, expression] of Object.entries(mapping)) {
		if (typeof expression !== "string") continue;
		const value = resolveMappingValue(payload, expression);
		if (value !== undefined) setByDotPath(mapped, target, value);
	}
	return mapped;
};

const actionKey = (index: number) => `action_${index + 1}`;

const safeTemplateValidation = (
	mappedRequest: Record<string, unknown>,
): { ok: true } | { ok: false; code: string; message: string } => {
	if (
		typeof mappedRequest.templateName !== "string" ||
		mappedRequest.templateName.trim().length === 0
	) {
		return {
			ok: false,
			code: "missing_template_name",
			message: "Workflow send_template action must resolve a template name.",
		};
	}
	if (
		typeof mappedRequest.to !== "string" ||
		mappedRequest.to.trim().length === 0
	) {
		return {
			ok: false,
			code: "missing_recipient",
			message: "Workflow send_template action must resolve a recipient.",
		};
	}
	if (
		mappedRequest.parameters &&
		typeof mappedRequest.parameters === "object" &&
		!Array.isArray(mappedRequest.parameters)
	) {
		try {
			compileTransactionalTemplateComponents(
				mappedRequest.parameters as Parameters<
					typeof compileTransactionalTemplateComponents
				>[0],
			);
		} catch (error) {
			const code =
				error &&
				typeof error === "object" &&
				"code" in error &&
				typeof error.code === "string"
					? error.code
					: "invalid_template_parameters";
			return {
				ok: false,
				code,
				message:
					error instanceof Error
						? error.message
						: "Template parameters are invalid.",
			};
		}
	}
	return { ok: true };
};

const summarizeWorkflowInput = (input: WebhookWorkflowDryRunInput): Json => {
	const payloadSummary =
		input.payload && typeof input.payload === "object"
			? Array.isArray(input.payload)
				? { type: "array", itemCount: input.payload.length }
				: {
						type: "object",
						keys: Object.keys(input.payload as Record<string, unknown>).slice(
							0,
							50,
						),
					}
			: { type: typeof input.payload };

	const triggerDetails =
		typeof input.webhookConfigId === "string" &&
		input.webhookConfigId.startsWith("call_event:")
			? {
					trigger: "call_missed.received",
					callEventId: input.webhookConfigId.slice("call_event:".length),
					callId:
						typeof (input.payload as Record<string, unknown> | null)
							?.call_id === "string"
							? ((input.payload as Record<string, unknown>).call_id as string)
							: undefined,
					pathwayId:
						typeof (input.payload as Record<string, unknown> | null)
							?.pathway_id === "string"
							? ((input.payload as Record<string, unknown>)
									.pathway_id as string)
							: undefined,
				}
			: {
					trigger: "webhook.received",
					webhookConfigId: input.webhookConfigId,
					inboundRunId: input.inboundRunId,
				};

	return asJson({
		...triggerDetails,
		payload: payloadSummary,
	});
};
const outputSummaryForMappedAction = (
	action: Record<string, unknown>,
	mapped: Record<string, unknown>,
): Json =>
	asJson({
		dryRun: true,
		actionType: action.type,
		templateName: mapped.templateName,
		templateLocale: mapped.templateLocale,
		mappedKeys: Object.keys(mapped),
	});

export const runWebhookWorkflowDryRunInSupabase = async (
	admin: SupabaseClient<Database>,
	input: WebhookWorkflowDryRunInput,
): Promise<WorkflowRunExecutionSummary> => {
	if (!input.workspaceId) throw new Error("workflow_run_workspace_required");
	if (!input.workflowId) throw new Error("workflow_run_workflow_required");
	const { data: workflowRow, error: workflowError } =
		await workflowDefinitionsTable(admin)
			.select("*")
			.eq("id", input.workflowId)
			.eq("workspace_id", input.workspaceId)
			.maybeSingle();

	if (workflowError) {
		throw new Error(
			`Failed to load workflow definition: ${workflowError.message}`,
		);
	}
	if (!workflowRow) {
		throw new Error("workflow_definition_not_found");
	}

	const workflow = mapWorkflowDefinitionRow(workflowRow);
	if (
		workflow.triggerType !== "webhook" &&
		workflow.triggerType !== "call_missed"
	) {
		throw new Error("workflow_trigger_type_mismatch");
	}

	const actions = Array.isArray(workflow.definition.actions)
		? workflow.definition.actions
		: [];
	const startedAt = nowIso();
	const { data: runRow, error: runError } = await workflowRunsTable(admin)
		.insert({
			workspace_id: input.workspaceId,
			workflow_id: workflow.id,
			trigger_type: input.webhookConfigId.startsWith("call_event:")
				? "call_missed"
				: "webhook",
			trigger_ref_id: input.webhookConfigId,
			status: "running",
			input_summary: summarizeWorkflowInput(input),
			output_summary: asJson({ dryRun: true, stepCount: actions.length }),
			started_at: startedAt,
		})
		.select("*")
		.single();

	if (runError || !runRow) {
		throw new Error(
			`Failed to create workflow run: ${runError?.message ?? "unknown"}`,
		);
	}

	let failed: {
		readonly code: string;
		readonly message: string;
		readonly stepIndex: number;
	} | null = null;
	let stepCount = 0;
	for (const [index, rawAction] of actions.entries()) {
		if (!isRecord(rawAction)) continue;
		stepCount += 1;
		const type =
			typeof rawAction.type === "string" ? rawAction.type : "unknown";
		const mapping = isRecord(rawAction.mapping) ? rawAction.mapping : {};
		const mapped = mapWebhookPayload(input.payload, mapping);
		const validation =
			type === "send_template"
				? safeTemplateValidation(mapped)
				: {
						ok: false as const,
						code: "unsupported_action_type",
						message: "Workflow dry-run only supports send_template actions.",
					};
		const status: WorkflowRunStepStatus = validation.ok
			? "completed"
			: "failed";
		const { error: stepError } = await workflowRunStepsTable(admin)
			.insert({
				workspace_id: input.workspaceId,
				run_id: runRow.id,
				step_key: actionKey(index),
				step_type: type,
				status,
				input_summary: asJson({
					dryRun: true,
					mappingKeys: Object.keys(mapping),
				}),
				output_summary: outputSummaryForMappedAction(rawAction, mapped),
				error_code: validation.ok ? null : validation.code,
				error_message: validation.ok ? null : validation.message,
				started_at: startedAt,
				finished_at: nowIso(),
			})
			.select("*")
			.single();

		if (stepError) {
			throw new Error(
				`Failed to create workflow run step: ${stepError.message}`,
			);
		}
		if (!validation.ok && !failed) {
			failed = {
				code: validation.code,
				message: validation.message,
				stepIndex: index,
			};
		}
	}

	const finalStatus: "dry_run" | "failed" = failed ? "failed" : "dry_run";
	const { data: finalRunRow, error: updateError } = await workflowRunsTable(
		admin,
	)
		.update({
			status: finalStatus,
			output_summary: asJson({
				dryRun: true,
				stepCount,
				...(failed !== null ? { failedStep: actionKey(failed.stepIndex) } : {}),
			}),
			error_code: failed?.code ?? null,
			error_message: failed?.message ?? null,
			finished_at: nowIso(),
		})
		.eq("id", runRow.id)
		.eq("workspace_id", input.workspaceId)
		.select("*")
		.maybeSingle();

	if (updateError || !finalRunRow) {
		throw new Error(
			`Failed to finalize workflow run: ${updateError?.message ?? "unknown"}`,
		);
	}

	return { id: finalRunRow.id, status: finalStatus, stepCount };
};
