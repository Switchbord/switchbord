import { createHash } from "node:crypto";
import type { Template } from "@repo/domain";
import { fetchMetaTemplates } from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, Row } from "../../types";
import { readPrimaryChannel } from "./channels";
import { insertAuditLog } from "./messages";
import { resolveChannelAccessToken } from "./provider-accounts";
import { expectData, nowIso } from "./shared";
import {
	loadChannelWabaId,
	selectTemplatesForWaba,
} from "./template-waba-scope";
import { resolveWorkspaceContext } from "./workspaces";

// ─── TEMPLATES domain ───

type TemplateRow = Row<"templates"> & {
	readonly pretty_name?: string | null;
	readonly workspace_display_order?: number | null;
	readonly workspace_hidden?: boolean | null;
};

export const mapTemplateRow = (template: TemplateRow): Template => ({
	id: template.id,
	name: template.name,
	prettyName: template.pretty_name ?? null,
	category: template.category,
	locale: template.locale,
	status: mapTemplateStatus(template.status),
	variables: template.variables,
	preview: template.preview,
	lastSyncedAt: template.last_synced_at,
	workspaceDisplayOrder: template.workspace_display_order ?? null,
	workspaceHidden: template.workspace_hidden ?? false,
	components:
		(template.components as unknown as readonly Record<string, unknown>[]) ??
		[],
});

export const mapTemplateStatus = (
	status: Row<"templates">["status"],
): Template["status"] => {
	switch (status) {
		case "approved":
			return "approved";
		case "rejected":
			return "rejected";
		case "paused":
		case "disabled":
			return "paused";
		default:
			return "pending";
	}
};

export const fetchTemplatesForWorkspace = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	limit?: number,
	offset?: number,
): Promise<Template[]> => {
	let query = admin
		.from("templates")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("workspace_display_order", { ascending: true, nullsFirst: false })
		.order("updated_at", { ascending: false });
	if (limit !== undefined && offset !== undefined) {
		query = query.range(offset, offset + limit - 1);
	}
	const templateResult = await query;
	const templateRows = expectData(
		templateResult.data,
		templateResult.error,
		"fetch templates",
	);

	return templateRows.map((template) => mapTemplateRow(template));
};

// BORD-PERF (BORD-995): the inbox SSR shipped full `components` jsonb for every
// template (~1.6 KB each, ~158 KB across 100) even though the heavy field is
// only read when an operator actually opens the template dialog. The composer
// menu (groupTemplatesByCategory / templateSort / isTemplateVisibleInInbox)
// only needs the light columns below. This slim projection drops `components`
// (and the other large jsonb blobs) from the SSR payload; the dialog fetches
// the full template's components on open via fetchTemplateComponentsForWorkspace.
const TEMPLATE_MENU_COLUMNS =
	"id,name,pretty_name,category,locale,status,variables,preview,last_synced_at,workspace_display_order,workspace_hidden";

export const fetchTemplateMenuForWorkspace = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	limit?: number,
	offset?: number,
): Promise<Template[]> => {
	let query = admin
		.from("templates")
		.select(TEMPLATE_MENU_COLUMNS)
		.eq("workspace_id", workspaceId)
		.order("workspace_display_order", { ascending: true, nullsFirst: false })
		.order("updated_at", { ascending: false });
	if (limit !== undefined && offset !== undefined) {
		query = query.range(offset, offset + limit - 1);
	}
	const templateResult = await query;
	const templateRows = expectData(
		templateResult.data,
		templateResult.error,
		"fetch template menu",
	);
	// mapTemplateRow tolerates a missing `components` (defaults to []); the menu
	// path intentionally leaves it absent so the dialog knows to lazy-fetch.
	return templateRows.map((template) =>
		mapTemplateRow(template as TemplateRow),
	);
};

/**
 * Fetch only the `components` jsonb for one template, used to hydrate the
 * template dialog on open after the SSR slim-menu payload omitted it. Returns
 * an empty array when the template is not found in the workspace (the dialog
 * treats that as "no variables to fill").
 */
export const fetchTemplateComponentsForWorkspace = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	templateId: string,
): Promise<readonly Record<string, unknown>[]> => {
	const result = await admin
		.from("templates")
		.select("components")
		.eq("workspace_id", workspaceId)
		.eq("id", templateId)
		.maybeSingle();
	const row = expectData(
		result.data,
		result.error,
		"fetch template components",
	);
	return (
		(row?.components as unknown as readonly Record<string, unknown>[]) ?? []
	);
};

export const listTemplatesFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 50,
	offset = 0,
	workspaceId: string,
): Promise<Template[]> => {
	const safeLimit = Math.min(limit, 200);
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	return fetchTemplatesForWorkspace(
		admin,
		resolvedWorkspaceId,
		safeLimit,
		offset,
	);
};

type TemplateVersionSource =
	| "switchbord"
	| "meta"
	| "git"
	| "import"
	| "backfill";
type TemplateEventSource = "meta_webhook" | "meta_sync" | "switchbord";
type TemplateVersionCategory = "marketing" | "utility" | "authentication";
type TemplateVersionStatus =
	| "draft"
	| "pending_approval"
	| "approved"
	| "rejected"
	| "paused"
	| "disabled";

export type TemplateVersionHashInput = {
	readonly metaTemplateId?: string | null;
	readonly name: string;
	readonly locale: string;
	readonly category: TemplateVersionCategory;
	readonly status: TemplateVersionStatus;
	readonly components: unknown;
	readonly variables: readonly string[];
	readonly preview: string;
};

type InitialTemplateVersionInput = TemplateVersionHashInput & {
	readonly workspaceId: string;
	readonly templateId: string;
	readonly channelId?: string | null;
	readonly source?: TemplateVersionSource;
	readonly sourceMetadata?: Record<string, unknown>;
	readonly setCurrentVersion?: boolean;
};

type TemplateEventInput = {
	readonly workspaceId: string;
	readonly templateId: string;
	readonly templateVersionId: string | null;
	readonly webhookEventId?: string | null;
	readonly eventKey: string;
	readonly eventType: string;
	readonly source: TemplateEventSource;
	readonly metaTemplateId?: string | null;
	readonly field?: string | null;
	readonly previousValues: Record<string, unknown>;
	readonly newValues: Record<string, unknown>;
	readonly payload?: Record<string, unknown>;
	readonly driftDetected?: boolean;
	readonly summary?: string | null;
};

type ApplyTemplateUpdateEventInput = TemplateEventInput & {
	readonly templatePatch: Record<string, unknown>;
};

const applyTemplateUpdateEventInSupabase = async (
	admin: SupabaseClient<Database>,
	input: ApplyTemplateUpdateEventInput,
): Promise<{ readonly currentVersionId: string | null }> => {
	// BORD-759: apply_template_update_event awaits generated Supabase types.
	// biome-ignore lint/suspicious/noExplicitAny: apply_template_update_event awaits generated Supabase types
	const result = await (admin as any).rpc("apply_template_update_event", {
		p_workspace_id: input.workspaceId,
		p_template_id: input.templateId,
		p_template_patch: input.templatePatch as Json,
		p_template_version_id: input.templateVersionId,
		p_webhook_event_id: input.webhookEventId ?? null,
		p_event_key: input.eventKey,
		p_event_type: input.eventType,
		p_source: input.source,
		p_meta_template_id: input.metaTemplateId ?? null,
		p_field: input.field ?? null,
		p_previous_values: input.previousValues as Json,
		p_new_values: input.newValues as Json,
		p_payload: (input.payload ?? {}) as Json,
		p_drift_detected: input.driftDetected ?? false,
		p_summary: input.summary ?? null,
	});
	if (result.error) {
		throw new Error(`apply template update event: ${result.error.message}`);
	}
	const row = Array.isArray(result.data) ? result.data[0] : result.data;
	return { currentVersionId: row?.current_version_id ?? null };
};

const normalizeForHash = (value: unknown): unknown => {
	if (Array.isArray(value)) {
		return value.map((entry) => normalizeForHash(entry));
	}
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>)
				.filter(([, entry]) => entry !== undefined)
				.sort(([left], [right]) => left.localeCompare(right))
				.map(([key, entry]) => [key, normalizeForHash(entry)]),
		);
	}
	return value ?? null;
};

export const canonicalizeTemplateVersionInput = (
	input: TemplateVersionHashInput,
): string =>
	[
		input.metaTemplateId ?? "",
		input.name,
		input.locale,
		input.category,
		input.status,
		JSON.stringify(normalizeForHash(input.components ?? [])),
		[...input.variables].join(","),
		input.preview,
	].join("|");

export const computeTemplateContentHash = (
	input: TemplateVersionHashInput,
): string =>
	createHash("md5")
		.update(canonicalizeTemplateVersionInput(input))
		.digest("hex");

export const createInitialTemplateVersionInSupabase = async (
	admin: SupabaseClient<Database>,
	input: InitialTemplateVersionInput,
): Promise<{ readonly id: string; readonly content_hash: string }> => {
	const templateResult = await admin
		.from("templates")
		.select("id")
		.eq("id", input.templateId)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();

	if (templateResult.error) {
		throw new Error(
			`validate template workspace ${input.templateId}: ${templateResult.error.message}`,
		);
	}
	if (!templateResult.data) {
		throw new Error("template_version_workspace_mismatch");
	}

	const contentHash = computeTemplateContentHash(input);
	const now = nowIso();

	// BORD-758: template_versions/current_version_id are new schema objects; cast
	// until generated Supabase types are refreshed in a follow-up.
	// biome-ignore lint/suspicious/noExplicitAny: template_versions awaits generated Supabase types
	const existingVersionResult = await (admin as any)
		.from("template_versions")
		.select("id, content_hash")
		.eq("workspace_id", input.workspaceId)
		.eq("template_id", input.templateId)
		.eq("content_hash", contentHash)
		.maybeSingle();

	if (existingVersionResult.error) {
		throw new Error(
			`load existing template version ${input.templateId}: ${existingVersionResult.error.message}`,
		);
	}

	let version = existingVersionResult.data as {
		readonly id: string;
		readonly content_hash: string;
	} | null;

	if (!version) {
		// BORD-758: template_versions awaits generated Supabase types.
		// biome-ignore lint/suspicious/noExplicitAny: template_versions awaits generated Supabase types
		const latestVersionResult = await (admin as any)
			.from("template_versions")
			.select("version_number")
			.eq("template_id", input.templateId)
			.order("version_number", { ascending: false })
			.limit(1)
			.maybeSingle();

		if (latestVersionResult.error) {
			throw new Error(
				`load latest template version ${input.templateId}: ${latestVersionResult.error.message}`,
			);
		}

		const nextVersionNumber =
			Number(latestVersionResult.data?.version_number ?? 0) + 1;
		// BORD-758: template_versions awaits generated Supabase types.
		// biome-ignore lint/suspicious/noExplicitAny: template_versions awaits generated Supabase types
		const versionResult = await (admin as any)
			.from("template_versions")
			.insert({
				workspace_id: input.workspaceId,
				template_id: input.templateId,
				channel_id: input.channelId ?? null,
				version_number: nextVersionNumber,
				content_hash: contentHash,
				source: input.source ?? "switchbord",
				components: input.components as Json,
				variables: [...input.variables],
				preview: input.preview,
				category: input.category,
				locale: input.locale,
				status: input.status,
				meta_template_id: input.metaTemplateId ?? null,
				source_metadata: (input.sourceMetadata ?? {}) as Json,
				created_at: now,
				updated_at: now,
			})
			.select("id, content_hash")
			.single();

		if (versionResult.error) {
			throw new Error(
				`create initial template version ${input.templateId}: ${versionResult.error.message}`,
			);
		}
		version = versionResult.data as {
			readonly id: string;
			readonly content_hash: string;
		};
	}
	if (input.setCurrentVersion ?? true) {
		// BORD-758: current_version_id awaits generated Supabase types.
		// biome-ignore lint/suspicious/noExplicitAny: current_version_id awaits generated Supabase types
		const updateResult = await (admin as any)
			.from("templates")
			.update({ current_version_id: version.id, updated_at: now })
			.eq("id", input.templateId)
			.eq("workspace_id", input.workspaceId);

		if (updateResult.error) {
			throw new Error(
				`set current template version ${input.templateId}: ${updateResult.error.message}`,
			);
		}
	}

	return version;
};

export const createTemplateInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly name: string;
		readonly category: "MARKETING" | "UTILITY" | "AUTHENTICATION";
		readonly bodyText: string;
		readonly headerText?: string;
		readonly footerText?: string;
		readonly ctaType?: "none" | "quick_reply" | "url_button" | "phone_button";
		readonly ctaText?: string;
	},
): Promise<Template> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId: input.workspaceId,
		},
	);
	const channel = await readPrimaryChannel(admin, resolvedWorkspaceId);
	if (!channel.id) {
		throw new Error("template_waba_required");
	}
	await loadChannelWabaId(admin, {
		workspaceId: resolvedWorkspaceId,
		channelId: channel.id,
	});
	const channelId = channel.id;

	// Build WhatsApp-compatible components array
	const components: {
		type: string;
		format?: string;
		text?: string;
		buttons?: { type: string; text: string }[];
	}[] = [];

	if (input.headerText) {
		components.push({
			type: "HEADER",
			format: "TEXT",
			text: input.headerText,
		});
	}

	components.push({
		type: "BODY",
		text: input.bodyText,
	});

	if (input.footerText) {
		components.push({
			type: "FOOTER",
			text: input.footerText,
		});
	}

	if (input.ctaType && input.ctaType !== "none" && input.ctaText) {
		const buttonType =
			input.ctaType === "quick_reply"
				? "QUICK_REPLY"
				: input.ctaType === "url_button"
					? "URL"
					: "PHONE_NUMBER";
		components.push({
			type: "BUTTONS",
			buttons: [
				{
					type: buttonType,
					text: input.ctaText,
				},
			],
		});
	}

	// Extract variables from template text
	const variables = extractVariablesFromComponents(components);

	// Keep {{N}} tokens in preview so buildRenderedBody can substitute them
	// later. Do NOT replace with "varN" — that format is not handled by the
	// dialog's substitution logic (which only replaces "{{N}}" and "[var_N]").
	const preview = input.bodyText;

	const categoryLower = input.category.toLowerCase() as
		| "marketing"
		| "utility"
		| "authentication";

	const now = new Date().toISOString();

	const insertResult = await admin
		.from("templates")
		.insert({
			workspace_id: resolvedWorkspaceId,
			channel_id: channelId,
			name: input.name,
			locale: "en_US",
			category: categoryLower,
			status: "draft",
			preview,
			variables,
			components,
			last_synced_at: now,
			created_at: now,
			updated_at: now,
		})
		.select("*")
		.single();

	if (insertResult.error) {
		throw new Error(
			`create template "${input.name}": ${insertResult.error.message}`,
		);
	}

	const version = await createInitialTemplateVersionInSupabase(admin, {
		workspaceId: resolvedWorkspaceId,
		templateId: insertResult.data.id,
		channelId,
		name: insertResult.data.name,
		locale: insertResult.data.locale,
		category: insertResult.data.category,
		status: insertResult.data.status,
		components,
		variables,
		preview,
		metaTemplateId: insertResult.data.meta_template_id,
		source: "switchbord",
	});

	return mapTemplateRow({
		...insertResult.data,
		current_version_id: version.id,
	} as TemplateRow);
};

export const mapMetaCategoryToLocal = (
	category: string,
): Row<"templates">["category"] => {
	switch (category.toUpperCase()) {
		case "MARKETING":
			return "marketing";
		case "UTILITY":
			return "utility";
		case "AUTHENTICATION":
			return "authentication";
		default:
			return "utility";
	}
};

export const mapMetaStatusToLocal = (
	status: string,
): Row<"templates">["status"] => {
	switch (status.toUpperCase()) {
		case "APPROVED":
			return "approved";
		case "PENDING":
		case "IN_APPEAL":
			return "pending_approval";
		case "REJECTED":
			return "rejected";
		case "PAUSED":
		case "DISABLED":
		case "LIMIT_EXCEEDED":
			return "paused";
		default:
			return "draft";
	}
};

export const extractPreviewFromComponents = (
	components: readonly Record<string, unknown>[],
): string => {
	for (const component of components) {
		if (
			component.type === "BODY" &&
			typeof component.text === "string" &&
			component.text.length > 0
		) {
			return component.text;
		}
	}
	return "";
};

export const extractVariablesFromComponents = (
	components: readonly Record<string, unknown>[],
): string[] => {
	const variables: string[] = [];
	for (const component of components) {
		if (typeof component.text === "string") {
			const matches = component.text.match(/\{\{\d+\}\}/g);
			if (matches) {
				for (const m of matches) {
					if (!variables.includes(m)) {
						variables.push(m);
					}
				}
			}
		}
	}
	return variables;
};

export interface TemplateSyncSummary {
	readonly added: number;
	readonly updated: number;
	readonly unchanged: number;
	readonly total: number;
}

export interface TemplateOrganizationInput {
	readonly id: string;
	readonly prettyName?: string | null;
	readonly workspaceDisplayOrder?: number | null;
	readonly workspaceHidden?: boolean;
}

export const updateTemplateOrganizationInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	templates: readonly TemplateOrganizationInput[],
): Promise<Template[]> => {
	if (templates.length === 0) {
		return listTemplatesFromSupabase(admin, 200, 0, workspaceId);
	}

	const requestedIds = templates.map((template) => template.id);
	const { data: existingRows, error: existingError } = await admin
		.from("templates")
		.select("id")
		.eq("workspace_id", workspaceId)
		.in("id", requestedIds);
	if (existingError) {
		throw new Error(`validate template organization: ${existingError.message}`);
	}

	const existingIds = new Set((existingRows ?? []).map((row) => row.id));
	const missingIds = requestedIds.filter((id) => !existingIds.has(id));
	if (missingIds.length > 0) {
		throw new Error(
			`template organization includes ${missingIds.length} template(s) outside this workspace`,
		);
	}

	const now = nowIso();

	for (const [index, template] of templates.entries()) {
		const displayOrder = template.workspaceDisplayOrder ?? index;
		const { error } = await admin
			.from("templates")
			.update({
				pretty_name:
					template.prettyName && template.prettyName.trim().length > 0
						? template.prettyName.trim()
						: null,
				workspace_display_order: displayOrder,
				workspace_hidden: template.workspaceHidden ?? false,
				updated_at: now,
			})
			.eq("id", template.id)
			.eq("workspace_id", workspaceId);

		if (error) {
			throw new Error(
				`update template organization ${template.id}: ${error.message}`,
			);
		}
	}

	return fetchTemplatesForWorkspace(admin, workspaceId, templates.length, 0);
};

export const syncTemplatesFromMetaInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<TemplateSyncSummary> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);
	const channel = await readPrimaryChannel(admin, resolvedWorkspaceId);
	const channelId = channel.id;
	const wabaId = channel.wabaId;
	if (!channelId || !wabaId) {
		throw new Error(
			"Cannot sync templates: no WABA ID found on channel. Configure the channel first.",
		);
	}

	// Read Meta access token from vault (Wave 3: scoped to this channel's WABA)
	const accessToken = await resolveChannelAccessToken(admin, {
		workspaceId: resolvedWorkspaceId,
		channelId,
	});
	if (!accessToken) {
		throw new Error("Cannot sync templates: no Meta access token configured.");
	}

	// Fetch all templates from Meta
	const metaTemplates = await fetchMetaTemplates({
		wabaId,
		accessToken,
	});

	// Get existing templates for comparison, scoped to the selected channel's
	// WABA. Same workspace/name/locale rows attached to a different WABA must not
	// be updated by this sync.
	const existingRows = await selectTemplatesForWaba(admin, {
		workspaceId: resolvedWorkspaceId,
		wabaId,
	});
	const existingMap = new Map<string, (typeof existingRows)[0]>();
	for (const row of existingRows) {
		existingMap.set(`${row.name}:${row.locale}`, row);
	}

	let added = 0;
	let updated = 0;
	let unchanged = 0;
	const now = nowIso();

	for (const metaTemplate of metaTemplates) {
		const key = `${metaTemplate.name}:${metaTemplate.language}`;
		const existing = existingMap.get(key);
		const category = mapMetaCategoryToLocal(metaTemplate.category);
		const status = mapMetaStatusToLocal(metaTemplate.status);
		const componentRecords =
			metaTemplate.components as unknown as readonly Record<string, unknown>[];
		const preview = extractPreviewFromComponents(componentRecords);
		const variables = extractVariablesFromComponents(componentRecords);
		const components = metaTemplate.components as unknown as Json;

		if (existing) {
			const nextHash = computeTemplateContentHash({
				metaTemplateId: metaTemplate.id,
				name: existing.name,
				locale: existing.locale,
				category,
				status,
				components: componentRecords,
				variables,
				preview,
			});
			const existingHash = computeTemplateContentHash({
				metaTemplateId: existing.meta_template_id,
				name: existing.name,
				locale: existing.locale,
				category: existing.category,
				status: existing.status,
				components: existing.components,
				variables: existing.variables,
				preview: existing.preview,
			});
			if (existingHash === nextHash) {
				await createInitialTemplateVersionInSupabase(admin, {
					workspaceId: resolvedWorkspaceId,
					templateId: existing.id,
					channelId: existing.channel_id,
					name: existing.name,
					locale: existing.locale,
					category: existing.category,
					status: existing.status,
					components: existing.components,
					variables: existing.variables,
					preview: existing.preview,
					metaTemplateId: existing.meta_template_id,
					source: "meta",
				});
				unchanged++;
			} else {
				const nextTemplate = {
					...existing,
					category,
					status,
					preview,
					variables,
					components,
					meta_template_id: metaTemplate.id,
					last_synced_at: now,
					updated_at: now,
				};
				const version = await createInitialTemplateVersionInSupabase(admin, {
					workspaceId: resolvedWorkspaceId,
					templateId: nextTemplate.id,
					channelId: nextTemplate.channel_id,
					name: nextTemplate.name,
					locale: nextTemplate.locale,
					category: nextTemplate.category,
					status: nextTemplate.status,
					components: nextTemplate.components,
					variables: nextTemplate.variables,
					preview: nextTemplate.preview,
					metaTemplateId: nextTemplate.meta_template_id,
					source: "meta",
					setCurrentVersion: false,
				});
				await applyTemplateUpdateEventInSupabase(admin, {
					workspaceId: resolvedWorkspaceId,
					templateId: existing.id,
					templatePatch: {
						category,
						status,
						preview,
						variables,
						components,
						meta_template_id: metaTemplate.id,
						current_version_id: version.id,
						last_synced_at: now,
						updated_at: now,
					},
					templateVersionId: version.id,
					eventKey: `meta_sync:${existing.id}:${version.content_hash}`,
					eventType: "template.sync.drift_detected",
					source: "meta_sync",
					metaTemplateId: metaTemplate.id,
					previousValues: {
						category: existing.category,
						status: existing.status,
						components: existing.components,
						variables: existing.variables,
						preview: existing.preview,
						meta_template_id: existing.meta_template_id,
					},
					newValues: {
						category,
						status,
						components: componentRecords,
						variables,
						preview,
						meta_template_id: metaTemplate.id,
					},
					payload: {
						meta_template_id: metaTemplate.id,
						name: metaTemplate.name,
						language: metaTemplate.language,
						category: metaTemplate.category,
						status: metaTemplate.status,
						content_hash: version.content_hash,
						previous_content_hash: existingHash,
					},
					driftDetected: true,
					summary: `Meta sync drift detected for template ${existing.name}/${existing.locale}`,
				});
				updated++;
			}
		} else {
			const insertResult = await admin
				.from("templates")
				.insert({
					workspace_id: resolvedWorkspaceId,
					channel_id: channelId,
					name: metaTemplate.name,
					locale: metaTemplate.language,
					category,
					status,
					preview,
					variables,
					components,
					meta_template_id: metaTemplate.id,
					last_synced_at: now,
				})
				.select("*")
				.single();
			if (insertResult.error) {
				throw new Error(
					`insert template ${metaTemplate.name}: ${insertResult.error.message}`,
				);
			}
			await createInitialTemplateVersionInSupabase(admin, {
				workspaceId: resolvedWorkspaceId,
				templateId: insertResult.data.id,
				channelId: insertResult.data.channel_id,
				name: insertResult.data.name,
				locale: insertResult.data.locale,
				category: insertResult.data.category,
				status: insertResult.data.status,
				components: insertResult.data.components,
				variables: insertResult.data.variables,
				preview: insertResult.data.preview,
				metaTemplateId: insertResult.data.meta_template_id,
				source: "meta",
			});
			added++;
		}
	}

	await insertAuditLog(admin, {
		workspaceId: resolvedWorkspaceId,
		actorType: "system",
		action: "templates.synced",
		entityType: "template",
		summary: `Synced templates from Meta: ${added} added, ${updated} updated, ${unchanged} unchanged out of ${metaTemplates.length} total.`,
	});

	return {
		added,
		updated,
		unchanged,
		total: metaTemplates.length,
	};
};
