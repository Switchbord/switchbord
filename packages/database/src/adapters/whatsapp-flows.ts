import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { nowIso, toJson } from "./shared";

export type WhatsappFlowRuntimeStatus =
	| "draft"
	| "published"
	| "deprecated"
	| "blocked"
	| "throttled"
	| "failed";

export type WhatsappFlowMetaStatus = WhatsappFlowRuntimeStatus | "unknown";

export type WhatsappFlowValidationIssue = {
	readonly path: string;
	readonly severity: "error" | "warning";
	readonly code: string;
	readonly message: string;
};

export type WhatsappFlowSummary = {
	readonly id: string;
	readonly workspaceId: string;
	readonly channelId: string | null;
	readonly name: string;
	readonly slug: string;
	readonly categories: readonly string[];
	readonly flowJsonVersion: string;
	readonly dataApiVersion: string | null;
	readonly metaFlowId: string | null;
	readonly metaStatus: WhatsappFlowMetaStatus;
	readonly localStatus: WhatsappFlowRuntimeStatus;
	readonly validationIssueCount: number;
	readonly previewUrl: string | null;
	readonly publishedAt: string | null;
	readonly lastSyncedAt: string | null;
	readonly updatedAt: string;
	readonly createdAt: string;
};

export type WhatsappFlowDetail = WhatsappFlowSummary & {
	readonly flowJson: Json;
	readonly validationErrors: readonly WhatsappFlowValidationIssue[];
	readonly endpointUri: string | null;
	readonly lastUploadedFlowJsonHash: string | null;
	readonly publishedFlowJsonHash: string | null;
	readonly createdBy: string | null;
};

export type UpsertWhatsappFlowInput = {
	readonly workspaceId: string;
	readonly flowId?: string;
	readonly channelId?: string | null;
	readonly name: string;
	readonly slug: string;
	readonly categories?: readonly string[];
	readonly flowJson: unknown;
	readonly flowJsonVersion?: string;
	readonly dataApiVersion?: string | null;
	readonly metaFlowId?: string | null;
	readonly metaStatus?: string | null;
	readonly localStatus?: string | null;
	readonly previewUrl?: string | null;
	readonly endpointUri?: string | null;
	readonly createdBy?: string | null;
};

export type ValidationResult = {
	readonly ok: boolean;
	readonly issues: readonly WhatsappFlowValidationIssue[];
	readonly flow: WhatsappFlowDetail;
};

export type RecordWhatsappFlowEventInput = {
	readonly workspaceId: string;
	readonly flowId?: string | null;
	readonly metaFlowId?: string | null;
	readonly contactId?: string | null;
	readonly conversationId?: string | null;
	readonly messageId?: string | null;
	readonly campaignId?: string | null;
	readonly campaignRecipientId?: string | null;
	readonly eventType: string;
	readonly eventKey?: string | null;
	readonly flowToken?: string | null;
	readonly flowTokenHash?: string | null;
	readonly responseRedacted?: unknown;
	readonly responseJson?: unknown;
	readonly containsPii?: boolean;
	readonly providerEventId?: string | null;
	readonly rawPayload?: unknown;
};

export type ResolveWhatsappFlowForSendInput = {
	readonly workspaceId: string;
	readonly flowIdOrMetaId: string;
	readonly channelId?: string | null;
};

export type UpdateWhatsappFlowLifecycleStatusInput = {
	readonly workspaceId: string;
	readonly metaFlowId: string;
	readonly status: string;
};

export type ResolvedWhatsappFlowForSend = {
	readonly localFlowId: string;
	readonly metaFlowId: string;
	readonly flowJson: Json;
	readonly firstScreenId: string;
};

type WhatsappFlowRow = Record<string, unknown>;

const runtimeStatuses: readonly WhatsappFlowRuntimeStatus[] = [
	"draft",
	"published",
	"deprecated",
	"blocked",
	"throttled",
	"failed",
];

export const normalizeWhatsappFlowStatus = (
	status: string | null | undefined,
): WhatsappFlowMetaStatus => {
	const normalized = (status ?? "unknown").trim().toLowerCase();
	return [...runtimeStatuses, "unknown"].includes(
		normalized as WhatsappFlowMetaStatus,
	)
		? (normalized as WhatsappFlowMetaStatus)
		: "unknown";
};

const normalizeLocalStatus = (
	status: string | null | undefined,
): WhatsappFlowRuntimeStatus => {
	const normalized = normalizeWhatsappFlowStatus(status);
	return normalized === "unknown" ? "draft" : normalized;
};

const hashString = (value: string) =>
	createHash("sha256").update(value, "utf8").digest("hex");

const hashJson = (value: unknown) => hashString(JSON.stringify(value));

const jsonSizeBytes = (value: unknown) =>
	Buffer.byteLength(JSON.stringify(value ?? null), "utf8");

const issue = (
	code: string,
	message: string,
	path = "$",
	severity: "error" | "warning" = "error",
): WhatsappFlowValidationIssue => ({ code, message, path, severity });

const isRecord = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value);

const hasExplicitNull = (value: unknown): boolean => {
	if (value === null) {
		return true;
	}
	if (Array.isArray(value)) {
		return value.some(hasExplicitNull);
	}
	if (isRecord(value)) {
		return Object.values(value).some(hasExplicitNull);
	}
	return false;
};

const allowedComponentTypes = new Set([
	"TextHeading",
	"TextBody",
	"TextCaption",
	"Footer",
	"RadioButtonsGroup",
	"CheckboxGroup",
	"OptIn",
	"Dropdown",
	"TextInput",
	"EmbeddedLink",
]);

export const validateWhatsappFlowJsonLocally = (
	flowJson: unknown,
): WhatsappFlowValidationIssue[] => {
	const issues: WhatsappFlowValidationIssue[] = [];
	if (jsonSizeBytes(flowJson) > 10 * 1024 * 1024) {
		issues.push(issue("flow_json_too_large", "Flow JSON exceeds 10 MB."));
	}
	if (hasExplicitNull(flowJson)) {
		issues.push(
			issue(
				"explicit_null",
				"Flow JSON must not contain explicit null values.",
			),
		);
	}
	if (!isRecord(flowJson)) {
		issues.push(issue("invalid_root", "Flow JSON must be an object."));
		return issues;
	}
	const screens = flowJson.screens;
	if (!Array.isArray(screens) || screens.length === 0) {
		issues.push(
			issue(
				"screens_required",
				"Flow JSON must include at least one screen.",
				"$.screens",
			),
		);
		return issues;
	}

	const screenIds = new Set<string>();
	const terminalIds = new Set<string>();
	const routing = isRecord(flowJson.routing_model)
		? flowJson.routing_model
		: {};
	for (const [index, screen] of screens.entries()) {
		if (!isRecord(screen)) {
			issues.push(
				issue(
					"invalid_screen",
					"Screen must be an object.",
					`$.screens[${index}]`,
				),
			);
			continue;
		}
		const id = typeof screen.id === "string" ? screen.id : "";
		if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(id)) {
			issues.push(
				issue(
					"invalid_screen_id",
					"Screen id must use Meta uppercase identifier format.",
					`$.screens[${index}].id`,
				),
			);
		}
		if (id === "SUCCESS") {
			issues.push(
				issue(
					"reserved_screen_id",
					"SUCCESS is reserved by Meta and cannot be used as a screen id.",
					`$.screens[${index}].id`,
				),
			);
		}
		if (screenIds.has(id)) {
			issues.push(
				issue(
					"duplicate_screen_id",
					`Duplicate screen id ${id}.`,
					`$.screens[${index}].id`,
				),
			);
		}
		if (id) {
			screenIds.add(id);
		}
		if (screen.terminal === true) {
			terminalIds.add(id);
		}
		const layout = isRecord(screen.layout) ? screen.layout : null;
		const children = Array.isArray(layout?.children) ? layout.children : [];
		const footerComponents = children.filter(
			(component) => isRecord(component) && component.type === "Footer",
		);
		if (footerComponents.length > 1) {
			issues.push(
				issue(
					"too_many_footers",
					"A screen can contain at most one Footer component.",
					`$.screens[${index}].layout.children`,
				),
			);
		}
		for (const [componentIndex, component] of children.entries()) {
			if (!isRecord(component)) {
				continue;
			}
			const componentType = component.type;
			if (
				typeof componentType !== "string" ||
				!allowedComponentTypes.has(componentType)
			) {
				issues.push(
					issue(
						"unsupported_component",
						"Component type is not enabled for the MVP validator.",
						`$.screens[${index}].layout.children[${componentIndex}].type`,
					),
				);
			}
		}
		if (screen.terminal === true) {
			const footer = footerComponents[0];
			const action = isRecord(footer) ? footer["on-click-action"] : undefined;
			if (!isRecord(action) || action.name !== "complete") {
				issues.push(
					issue(
						"terminal_footer_complete_required",
						"Terminal screens must include a Footer complete action.",
						`$.screens[${index}].layout.children`,
					),
				);
			}
		}
	}
	if (terminalIds.size === 0) {
		issues.push(
			issue(
				"terminal_screen_required",
				"Flow JSON must include at least one terminal screen.",
				"$.screens",
			),
		);
	}
	for (const [source, targets] of Object.entries(routing)) {
		if (!screenIds.has(source)) {
			issues.push(
				issue(
					"routing_source_missing",
					`Routing source ${source} does not exist.`,
					"$.routing_model",
				),
			);
		}
		if (!Array.isArray(targets)) {
			continue;
		}
		for (const target of targets) {
			if (typeof target !== "string" || !screenIds.has(target)) {
				issues.push(
					issue(
						"routing_target_missing",
						`Routing target ${String(target)} does not exist.`,
						"$.routing_model",
					),
				);
			}
			if (target === source) {
				issues.push(
					issue(
						"routing_self_route",
						`Screen ${source} cannot route to itself.`,
						"$.routing_model",
					),
				);
			}
		}
	}

	for (const screenId of screenIds) {
		if (terminalIds.has(screenId)) {
			continue;
		}
		const visited = new Set<string>();
		const stack = [screenId];
		let reachesTerminal = false;
		while (stack.length > 0) {
			const current = stack.pop();
			if (!current || visited.has(current)) {
				continue;
			}
			visited.add(current);
			if (terminalIds.has(current)) {
				reachesTerminal = true;
				break;
			}
			const targets = routing[current];
			if (Array.isArray(targets)) {
				stack.push(
					...targets.filter(
						(target): target is string => typeof target === "string",
					),
				);
			}
		}
		if (!reachesTerminal) {
			issues.push(
				issue(
					"terminal_path_required",
					`Screen ${screenId} does not have a path to a terminal screen.`,
					"$.routing_model",
				),
			);
		}
	}
	return issues;
};

const assertWorkspaceReference = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly table: string;
		readonly id: string | null | undefined;
		readonly workspaceId: string;
		readonly label: string;
	},
) => {
	if (!input.id) return;
	// biome-ignore lint/suspicious/noExplicitAny: several referenced tables are not fully represented in generated types in all branches.
	const result = await (admin as any)
		.from(input.table)
		.select("id")
		.eq("id", input.id)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`${input.label}_workspace_check_failed:${result.error.message}`,
		);
	}
	if (!result.data) {
		throw new Error(`${input.label}_not_found_in_workspace`);
	}
};

const assertFlowIdIsWritableInWorkspace = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	flowId: string | undefined,
) => {
	if (!flowId) return;
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_flows is not in generated Supabase types yet.
	const sameWorkspace = await (admin as any)
		.from("whatsapp_flows")
		.select("id")
		.eq("id", flowId)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (sameWorkspace.error) {
		throw new Error(
			`flow_workspace_check_failed:${sameWorkspace.error.message}`,
		);
	}
	if (sameWorkspace.data) return;
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_flows is not in generated Supabase types yet.
	const anyWorkspace = await (admin as any)
		.from("whatsapp_flows")
		.select("id")
		.eq("id", flowId)
		.maybeSingle();
	if (anyWorkspace.error) {
		throw new Error(
			`flow_workspace_check_failed:${anyWorkspace.error.message}`,
		);
	}
	if (anyWorkspace.data) {
		throw new Error("flow_not_found_in_workspace");
	}
};

const validationErrorsFromRow = (row: WhatsappFlowRow) => {
	const value = row.validation_errors;
	return Array.isArray(value) ? (value as WhatsappFlowValidationIssue[]) : [];
};

const mapFlowSummary = (row: WhatsappFlowRow): WhatsappFlowSummary => ({
	id: String(row.id),
	workspaceId: String(row.workspace_id),
	channelId: typeof row.channel_id === "string" ? row.channel_id : null,
	name: String(row.name),
	slug: String(row.slug),
	categories: Array.isArray(row.categories) ? (row.categories as string[]) : [],
	flowJsonVersion: String(row.flow_json_version ?? "5.0"),
	dataApiVersion:
		typeof row.data_api_version === "string" ? row.data_api_version : null,
	metaFlowId: typeof row.meta_flow_id === "string" ? row.meta_flow_id : null,
	metaStatus: normalizeWhatsappFlowStatus(String(row.meta_status ?? "unknown")),
	localStatus: normalizeLocalStatus(String(row.local_status ?? "draft")),
	validationIssueCount: validationErrorsFromRow(row).length,
	previewUrl: typeof row.preview_url === "string" ? row.preview_url : null,
	publishedAt: typeof row.published_at === "string" ? row.published_at : null,
	lastSyncedAt:
		typeof row.last_synced_at === "string" ? row.last_synced_at : null,
	updatedAt: String(row.updated_at ?? row.created_at ?? nowIso()),
	createdAt: String(row.created_at ?? nowIso()),
});

const mapFlowDetail = (row: WhatsappFlowRow): WhatsappFlowDetail => ({
	...mapFlowSummary(row),
	flowJson: toJson(row.flow_json),
	validationErrors: validationErrorsFromRow(row),
	endpointUri: typeof row.endpoint_uri === "string" ? row.endpoint_uri : null,
	lastUploadedFlowJsonHash:
		typeof row.last_uploaded_flow_json_hash === "string"
			? row.last_uploaded_flow_json_hash
			: null,
	publishedFlowJsonHash:
		typeof row.published_flow_json_hash === "string"
			? row.published_flow_json_hash
			: null,
	createdBy: typeof row.created_by === "string" ? row.created_by : null,
});

export const listWhatsappFlowsInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<WhatsappFlowSummary[]> => {
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_flows is not in generated Supabase types yet.
	const result = await (admin as any)
		.from("whatsapp_flows")
		.select(
			"id, workspace_id, channel_id, name, slug, categories, flow_json_version, data_api_version, meta_flow_id, meta_status, local_status, validation_errors, preview_url, published_at, last_synced_at, created_at, updated_at",
		)
		.eq("workspace_id", workspaceId)
		.order("updated_at", { ascending: false });
	if (result.error) {
		throw new Error(`list_whatsapp_flows_failed:${result.error.message}`);
	}
	return ((result.data ?? []) as WhatsappFlowRow[]).map(mapFlowSummary);
};

export const getWhatsappFlowByIdInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	flowId: string,
): Promise<WhatsappFlowDetail | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_flows is not in generated Supabase types yet.
	const result = await (admin as any)
		.from("whatsapp_flows")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("id", flowId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`get_whatsapp_flow_failed:${result.error.message}`);
	}
	return result.data ? mapFlowDetail(result.data as WhatsappFlowRow) : null;
};

export const upsertWhatsappFlowInSupabase = async (
	admin: SupabaseClient<Database>,
	input: UpsertWhatsappFlowInput,
): Promise<WhatsappFlowDetail> => {
	await assertFlowIdIsWritableInWorkspace(
		admin,
		input.workspaceId,
		input.flowId,
	);
	if (input.channelId) {
		await assertWorkspaceReference(admin, {
			table: "channels",
			id: input.channelId,
			workspaceId: input.workspaceId,
			label: "channel",
		});
	}
	const flowJson = toJson(input.flowJson);
	const payload = {
		...(input.flowId ? { id: input.flowId } : {}),
		workspace_id: input.workspaceId,
		channel_id: input.channelId ?? null,
		name: input.name,
		slug: input.slug,
		categories: [...(input.categories ?? ["OTHER"])],
		flow_json_version: input.flowJsonVersion ?? "5.0",
		data_api_version: input.dataApiVersion ?? null,
		meta_flow_id: input.metaFlowId ?? null,
		meta_status: normalizeWhatsappFlowStatus(input.metaStatus),
		local_status: normalizeLocalStatus(input.localStatus),
		flow_json: flowJson,
		validation_errors: [],
		preview_url: input.previewUrl ?? null,
		endpoint_uri: input.endpointUri ?? null,
		last_uploaded_flow_json_hash: null,
		published_flow_json_hash: null,
		created_by: input.createdBy ?? null,
		updated_at: nowIso(),
	};
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_flows is not in generated Supabase types yet.
	const result = await (admin as any)
		.from("whatsapp_flows")
		.upsert(payload, { onConflict: input.flowId ? "id" : "workspace_id,slug" })
		.select()
		.single();
	if (result.error) {
		throw new Error(`upsert_whatsapp_flow_failed:${result.error.message}`);
	}
	return mapFlowDetail(result.data as WhatsappFlowRow);
};

export const validateWhatsappFlowInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	flowId: string,
): Promise<ValidationResult> => {
	const flow = await getWhatsappFlowByIdInSupabase(admin, workspaceId, flowId);
	if (!flow) {
		throw new Error("flow_not_found");
	}
	const issues = validateWhatsappFlowJsonLocally(flow.flowJson);
	const patch = {
		validation_errors: toJson(issues),
		local_status: issues.some((entry) => entry.severity === "error")
			? "failed"
			: flow.localStatus,
		last_uploaded_flow_json_hash: hashJson(flow.flowJson),
		updated_at: nowIso(),
	};
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_flows is not in generated Supabase types yet.
	const result = await (admin as any)
		.from("whatsapp_flows")
		.update(patch)
		.eq("workspace_id", workspaceId)
		.eq("id", flowId)
		.select()
		.maybeSingle();
	if (result.error) {
		throw new Error(`validate_whatsapp_flow_failed:${result.error.message}`);
	}
	const updated = result.data
		? mapFlowDetail(result.data as WhatsappFlowRow)
		: flow;
	return {
		ok: issues.every((entry) => entry.severity !== "error"),
		issues,
		flow: updated,
	};
};

export const recordWhatsappFlowEventInSupabase = async (
	admin: SupabaseClient<Database>,
	input: RecordWhatsappFlowEventInput,
): Promise<void> => {
	const flowTokenHash =
		input.flowTokenHash ??
		(input.flowToken ? hashString(input.flowToken) : null);
	const eventKey =
		input.eventKey ??
		input.providerEventId ??
		[
			"whatsapp-flow-event",
			input.eventType,
			input.flowId ?? input.metaFlowId ?? "unknown-flow",
			flowTokenHash ?? "no-token",
		].join(":");
	await Promise.all([
		assertWorkspaceReference(admin, {
			table: "whatsapp_flows",
			id: input.flowId,
			workspaceId: input.workspaceId,
			label: "flow",
		}),
		assertWorkspaceReference(admin, {
			table: "contacts",
			id: input.contactId,
			workspaceId: input.workspaceId,
			label: "contact",
		}),
		assertWorkspaceReference(admin, {
			table: "conversations",
			id: input.conversationId,
			workspaceId: input.workspaceId,
			label: "conversation",
		}),
		assertWorkspaceReference(admin, {
			table: "messages",
			id: input.messageId,
			workspaceId: input.workspaceId,
			label: "message",
		}),
		assertWorkspaceReference(admin, {
			table: "campaigns",
			id: input.campaignId,
			workspaceId: input.workspaceId,
			label: "campaign",
		}),
		assertWorkspaceReference(admin, {
			table: "campaign_recipients",
			id: input.campaignRecipientId,
			workspaceId: input.workspaceId,
			label: "campaign_recipient",
		}),
	]);
	const payload = {
		workspace_id: input.workspaceId,
		flow_id: input.flowId ?? null,
		meta_flow_id: input.metaFlowId ?? null,
		contact_id: input.contactId ?? null,
		conversation_id: input.conversationId ?? null,
		message_id: input.messageId ?? null,
		campaign_id: input.campaignId ?? null,
		campaign_recipient_id: input.campaignRecipientId ?? null,
		event_type: input.eventType,
		event_key: eventKey,
		flow_token_hash: flowTokenHash,
		response_redacted: toJson(input.responseRedacted ?? null),
		response_json:
			input.responseJson === undefined ? undefined : toJson(input.responseJson),
		contains_pii: input.containsPii ?? true,
		provider_event_id: input.providerEventId ?? null,
		raw_payload: toJson(input.rawPayload ?? {}),
	};
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_flow_events is not in generated Supabase types yet.
	const result = await (admin as any)
		.from("whatsapp_flow_events")
		.upsert(payload, { onConflict: "workspace_id,event_key" });
	if (result.error) {
		throw new Error(
			`record_whatsapp_flow_event_failed:${result.error.message}`,
		);
	}
};

export const updateWhatsappFlowLifecycleStatusInSupabase = async (
	admin: SupabaseClient<Database>,
	input: UpdateWhatsappFlowLifecycleStatusInput,
): Promise<boolean> => {
	const status = normalizeWhatsappFlowStatus(input.status);
	if (status === "unknown") {
		return false;
	}
	const now = nowIso();
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_flows is not in generated Supabase types yet.
	const result = await (admin as any)
		.from("whatsapp_flows")
		.update({
			meta_status: status,
			local_status: status,
			last_synced_at: now,
			updated_at: now,
		})
		.eq("workspace_id", input.workspaceId)
		.eq("meta_flow_id", input.metaFlowId)
		.select("id")
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`update_whatsapp_flow_lifecycle_status_failed:${result.error.message}`,
		);
	}
	return Boolean(result.data);
};

export const resolveWhatsappFlowForSendInSupabase = async (
	admin: SupabaseClient<Database>,
	input: ResolveWhatsappFlowForSendInput,
): Promise<ResolvedWhatsappFlowForSend | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: whatsapp_flows is not in generated Supabase types yet.
	const result = await (admin as any)
		.from("whatsapp_flows")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.or(
			`id.eq.${input.flowIdOrMetaId},meta_flow_id.eq.${input.flowIdOrMetaId}`,
		);
	if (result.error) {
		throw new Error(`resolve_whatsapp_flow_failed:${result.error.message}`);
	}
	const row = ((result.data ?? []) as WhatsappFlowRow[])[0];
	if (!row) {
		return null;
	}
	const flow = mapFlowDetail(row);
	if (!flow.metaFlowId) {
		throw new Error("flow_meta_id_required");
	}
	if (flow.localStatus !== "published") {
		throw new Error("flow_not_published");
	}
	if (flow.metaStatus !== "published") {
		throw new Error("flow_meta_not_published");
	}
	if (flow.channelId && input.channelId && flow.channelId !== input.channelId) {
		throw new Error("flow_channel_mismatch");
	}
	const screens = isRecord(flow.flowJson) ? flow.flowJson.screens : null;
	const firstScreen = Array.isArray(screens) ? screens[0] : null;
	const firstScreenId = isRecord(firstScreen) ? firstScreen.id : null;
	if (typeof firstScreenId !== "string" || firstScreenId.length === 0) {
		throw new Error("flow_first_screen_missing");
	}
	return {
		localFlowId: flow.id,
		metaFlowId: flow.metaFlowId,
		flowJson: flow.flowJson,
		firstScreenId,
	};
};
