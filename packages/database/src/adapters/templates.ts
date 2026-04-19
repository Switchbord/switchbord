import { randomUUID } from "node:crypto";
import type {
	AccountAlert,
	AccountAlertSeverity,
	AccountAlertStatus,
	AuditLogEntry,
	BillingSettings,
	Campaign,
	ChannelSettingsSummary,
	Contact,
	Conversation,
	CredentialSource,
	CredentialStatus,
	CredentialValidationStatus,
	CustomerDataSettings,
	DeveloperEndpoint,
	IntegrationInstall,
	Journey,
	Message,
	OnboardingStatus,
	OperationsSnapshot,
	Operator,
	OperatorAccessState,
	OutboxJob,
	RuntimeStatus,
	SettingsOverview,
	Tag,
	Template,
	WebhookDelivery,
	WorkspaceAccessSettings,
	WorkspaceContext,
	WorkspaceInviteStatus,
	WorkspaceInviteSummary,
	WorkspaceMemberRole,
	WorkspaceSecretKind,
} from "@repo/domain";
import {
	buildMetaSendPayload,
	detectConsentKeyword,
	extractMetaWebhookSignals,
	fetchMetaTemplates,
	type NormalizedWebhookAccountAlert,
	parseMetaSendResponse,
	providerConstraints,
	resolveProviderApiVersion,
	validateSendEligibility,
	validateTemplateSend,
	webhookEnvelopeSchema,
} from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	keys,
	resolveSupabasePublicKey,
	resolveSupabaseServerKey,
} from "../../keys";
import type {
	Database,
	Json,
	RecordWebhookEventInput,
	Row,
	TablesInsert,
	TablesUpdate,
} from "../../types";
import {
	listWorkspaceSecretBindings,
	readWorkspaceSecret,
	storeWorkspaceSecret,
	updateWorkspaceSecretValidation,
} from "../vault-store";

import { expectData, nowIso } from "./shared";
import { resolveWorkspaceContext } from "./workspaces";
import { insertAuditLog } from "./messages";

// ─── TEMPLATES domain ───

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

	return templateRows.map((template) => ({
		id: template.id,
		name: template.name,
		category: template.category,
		locale: template.locale,
		status: mapTemplateStatus(template.status),
		variables: template.variables,
		preview: template.preview,
		lastSyncedAt: template.last_synced_at,
	}));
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
	const { workspaceId: resolvedWorkspaceId, channelId } =
		await resolveWorkspaceContext(admin, {
			workspaceId: input.workspaceId,
		});

	// Build WhatsApp-compatible components array
	const components: { type: string; format?: string; text?: string; buttons?: { type: string; text: string }[] }[] = [];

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

	// Build preview by replacing {{N}} with placeholder names
	const preview = input.bodyText.replace(/\{\{(\d+)\}\}/g, (_, n) => {
		const idx = Number(n) - 1;
		return variables[idx] ?? `var${n}`;
	});

	const categoryLower = input.category.toLowerCase() as
		| "marketing"
		| "utility"
		| "authentication";

	const now = new Date().toISOString();

	const insertResult = await admin.from("templates").insert({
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
	}).select("id, name, category, status, preview, variables, last_synced_at, locale")
		.single();

	if (insertResult.error) {
		throw new Error(
			`create template "${input.name}": ${insertResult.error.message}`,
		);
	}

	const row = insertResult.data;

	return {
		id: row.id,
		name: row.name,
		category: row.category,
		locale: row.locale,
		status: mapTemplateStatus(row.status),
		variables: row.variables,
		preview: row.preview,
		lastSyncedAt: row.last_synced_at,
	};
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


export const mapMetaStatusToLocal = (status: string): Row<"templates">["status"] => {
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


export const syncTemplatesFromMetaInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<TemplateSyncSummary> => {
	const { workspaceId: resolvedWorkspaceId, channelId } =
		await resolveWorkspaceContext(admin, {
			workspaceId,
		});

	// Read WABA ID from the channel
	const channelResult = await admin
		.from("channels")
		.select("waba_id")
		.eq("id", channelId)
		.maybeSingle();
	if (channelResult.error) {
		throw new Error(`read channel waba_id: ${channelResult.error.message}`);
	}
	const wabaId = channelResult.data?.waba_id;
	if (!wabaId) {
		throw new Error(
			"Cannot sync templates: no WABA ID found on channel. Configure the channel first.",
		);
	}

	// Read Meta access token from vault
	const accessToken = await readWorkspaceSecret({
		workspaceId,
		kind: "meta-access-token",
		fallbackValue: keys().WHATSAPP_META_ACCESS_TOKEN,
	});
	if (!accessToken) {
		throw new Error("Cannot sync templates: no Meta access token configured.");
	}

	// Fetch all templates from Meta
	const metaTemplates = await fetchMetaTemplates({
		wabaId,
		accessToken,
	});

	// Get existing templates for comparison
	const existingResult = await admin
		.from("templates")
		.select("id, name, locale, status, meta_template_id")
		.eq("workspace_id", workspaceId);
	if (existingResult.error) {
		throw new Error(`read existing templates: ${existingResult.error.message}`);
	}
	const existingMap = new Map<string, (typeof existingResult.data)[0]>();
	for (const row of existingResult.data ?? []) {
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
		const preview = extractPreviewFromComponents(
			metaTemplate.components as unknown as readonly Record<string, unknown>[],
		);
		const variables = extractVariablesFromComponents(
			metaTemplate.components as unknown as readonly Record<string, unknown>[],
		);
		const components = metaTemplate.components as unknown as Json;

		if (existing) {
			// Check if anything changed
			if (
				existing.status === status &&
				existing.meta_template_id === metaTemplate.id
			) {
				unchanged++;
			} else {
				const updateResult = await admin
					.from("templates")
					.update({
						category,
						status,
						preview,
						variables,
						components,
						meta_template_id: metaTemplate.id,
						last_synced_at: now,
						updated_at: now,
					})
					.eq("id", existing.id);
				if (updateResult.error) {
					throw new Error(
						`update template ${existing.id}: ${updateResult.error.message}`,
					);
				}
				updated++;
			}
		} else {
			const insertResult = await admin.from("templates").insert({
				workspace_id: workspaceId,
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
			});
			if (insertResult.error) {
				throw new Error(
					`insert template ${metaTemplate.name}: ${insertResult.error.message}`,
				);
			}
			added++;
		}
	}

	await insertAuditLog(admin, {
		workspaceId,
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

