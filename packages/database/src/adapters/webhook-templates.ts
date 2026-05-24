// BORD-297: Centralised handlers for Meta template lifecycle webhook fields.
//
// These fields arrive via `/webhooks/meta` or `/webhooks/whatsapp` and must
// produce identical DB side effects regardless of ingress.  Previously the
// `message_template_status_update` field was handled inline inside the
// `/webhooks/whatsapp` route (BORD-289).  That duplication has been removed;
// all template lifecycle processing now happens here, inside the shared
// worker pipeline (`processStoredWebhookEventInSupabase`).
//
// Supported fields:
//   - message_template_status_update       (approved / rejected / paused / …)
//   - message_template_quality_update      (quality score transitions)
//   - message_template_components_update   (body / header / footer mutations)
//   - template_category_update             (category re-classification applied)
//   - template_correct_category_detection  (Meta suggests a different category)
//
// Each handler:
//   * parses the Meta payload into a typed record,
//   * upserts the matching `templates` row (match by workspace + meta_template_id
//     first, then workspace + name + language),
//   * writes an audit entry via `insertAuditLog`, deduped per (event, field,
//     meta_template_id) so replay is idempotent.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { insertAuditLog } from "./messages";

// ─── Field name constants ──────────────────────────────────────────────────

export const TEMPLATE_WEBHOOK_FIELDS = [
	"message_template_status_update",
	"message_template_quality_update",
	"message_template_components_update",
	"template_category_update",
	"template_correct_category_detection",
] as const;

export type TemplateWebhookField = (typeof TEMPLATE_WEBHOOK_FIELDS)[number];

export const isTemplateWebhookField = (
	field: unknown,
): field is TemplateWebhookField =>
	typeof field === "string" &&
	(TEMPLATE_WEBHOOK_FIELDS as readonly string[]).includes(field);

// ─── Meta → local status mapping (BORD-289 parity) ────────────────────────

const META_EVENT_TO_STATUS: Record<
	string,
	"approved" | "rejected" | "paused" | "disabled" | "pending_approval" | "draft"
> = {
	APPROVED: "approved",
	REINSTATED: "approved",
	REJECTED: "rejected",
	PAUSED: "paused",
	DISABLED: "disabled",
	PENDING: "pending_approval",
	IN_APPEAL: "pending_approval",
};

const META_CATEGORY_TO_LOCAL: Record<
	string,
	"marketing" | "utility" | "authentication"
> = {
	MARKETING: "marketing",
	UTILITY: "utility",
	AUTHENTICATION: "authentication",
	OTP: "authentication",
};

// ─── Types ────────────────────────────────────────────────────────────────

export interface TemplateChange {
	readonly field: TemplateWebhookField;
	readonly value: Record<string, unknown>;
}

interface TemplateLocator {
	readonly metaTemplateId: string | null;
	readonly name: string | null;
	readonly language: string | null;
}

interface ExistingTemplateRow {
	readonly id: string;
	readonly workspace_id: string;
	readonly name: string;
	readonly locale: string;
	readonly meta_template_id: string | null;
	readonly current_version_id?: string | null;
	readonly [key: string]: unknown;
}

interface TemplateEventInput {
	readonly workspaceId: string;
	readonly templateId: string;
	readonly templateVersionId: string | null;
	readonly webhookEventId: string;
	readonly eventKey: string;
	readonly field: TemplateWebhookField;
	readonly metaTemplateId: string | null;
	readonly previousValues: Record<string, unknown>;
	readonly newValues: Record<string, unknown>;
	readonly payload: Record<string, unknown>;
	readonly summary: string;
}

interface ApplyTemplateUpdateEventInput extends TemplateEventInput {
	readonly templatePatch: Record<string, unknown>;
}

// ─── Helpers ──────────────────────────────────────────────────────────────

const asRecord = (value: unknown): Record<string, unknown> | null =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const asString = (value: unknown): string | null => {
	if (typeof value === "string" && value.length > 0) return value;
	if (typeof value === "number") return String(value);
	return null;
};

const extractLocator = (value: Record<string, unknown>): TemplateLocator => ({
	metaTemplateId: asString(value.message_template_id) ?? asString(value.id),
	name: asString(value.message_template_name) ?? asString(value.name),
	language:
		asString(value.message_template_language) ?? asString(value.language),
});

/**
 * Collects every `templates` table change from a Meta webhook envelope that
 * matches one of the template lifecycle fields.
 */
export const collectTemplateChanges = (
	payload: unknown,
): readonly TemplateChange[] => {
	const envelope = asRecord(payload);
	if (!envelope) return [];
	const entries = Array.isArray(envelope.entry) ? envelope.entry : [];
	const changes: TemplateChange[] = [];
	for (const entry of entries) {
		const entryRec = asRecord(entry);
		if (!entryRec) continue;
		const entryChanges = Array.isArray(entryRec.changes)
			? entryRec.changes
			: [];
		for (const change of entryChanges) {
			const changeRec = asRecord(change);
			if (!changeRec) continue;
			const field = changeRec.field;
			if (!isTemplateWebhookField(field)) continue;
			const value = asRecord(changeRec.value) ?? {};
			changes.push({ field, value });
		}
	}
	return changes;
};

/**
 * Find the local `templates` row for a given locator. Prefer matching by
 * `(workspace_id, meta_template_id)` when available; fall back to the first
 * `(workspace_id, name, locale)` match for legacy payloads that omit a Meta ID.
 */
const findExistingTemplate = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	locator: TemplateLocator,
): Promise<ExistingTemplateRow | null> => {
	if (locator.metaTemplateId) {
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const byMetaId = await (admin as any)
			.from("templates")
			.select("*")
			.eq("workspace_id", workspaceId)
			.eq("meta_template_id", locator.metaTemplateId)
			.maybeSingle();
		if (byMetaId.error) {
			throw new Error(
				`lookup template by meta_template_id: ${byMetaId.error.message}`,
			);
		}
		if (byMetaId.data) return byMetaId.data as ExistingTemplateRow;
	}

	if (locator.name && locator.language) {
		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		const byNameLocale = await (admin as any)
			.from("templates")
			.select("*")
			.eq("workspace_id", workspaceId)
			.eq("name", locator.name)
			.eq("locale", locator.language)
			.maybeSingle();
		if (byNameLocale.error) {
			throw new Error(
				`lookup template by name+locale: ${byNameLocale.error.message}`,
			);
		}
		if (byNameLocale.data) return byNameLocale.data as ExistingTemplateRow;
	}

	return null;
};

const describeLocator = (locator: TemplateLocator): string => {
	if (locator.metaTemplateId)
		return `meta_template_id=${locator.metaTemplateId}`;
	if (locator.name && locator.language)
		return `name=${locator.name}/locale=${locator.language}`;
	if (locator.name) return `name=${locator.name}`;
	return "unknown";
};

/**
 * Deterministic audit-log dedupe key per (webhook event, field, template).
 * Replays of the same webhook event re-insert the same action string; the
 * natural uniqueness of (webhook_event_id + field + meta_template_id) makes
 * downstream replay idempotent when deduped by action on read.
 */
const buildAuditAction = (
	field: TemplateWebhookField,
	locator: TemplateLocator,
): string =>
	`template.webhook.${field}:${locator.metaTemplateId ?? `${locator.name ?? ""}:${locator.language ?? ""}`}`;

const buildEventKey = (
	webhookEventId: string,
	field: TemplateWebhookField,
	locator: TemplateLocator,
	templateId: string,
): string =>
	`${webhookEventId}:${field}:${templateId}:${locator.metaTemplateId ?? `${locator.name ?? ""}:${locator.language ?? ""}`}`;

const TEMPLATE_EVENT_COLUMNS: Record<TemplateWebhookField, readonly string[]> =
	{
		message_template_status_update: [
			"status",
			"rejection_reason",
			"rejection_reasons",
			"quality_score",
		],
		message_template_quality_update: ["quality_score"],
		message_template_components_update: ["components"],
		template_category_update: ["category"],
		template_correct_category_detection: [],
	};

const pickChangedValues = (
	row: Record<string, unknown>,
	columns: readonly string[],
): Record<string, unknown> =>
	Object.fromEntries(
		columns
			.filter((column) => row[column] !== undefined)
			.map((column) => [column, row[column]]),
	);

const applyTemplateUpdateEvent = async (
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
		p_webhook_event_id: input.webhookEventId,
		p_event_key: input.eventKey,
		p_event_type: `template.webhook.${input.field}`,
		p_source: "meta_webhook",
		p_meta_template_id: input.metaTemplateId,
		p_field: input.field,
		p_previous_values: input.previousValues as Json,
		p_new_values: input.newValues as Json,
		p_payload: input.payload as Json,
		p_drift_detected: false,
		p_summary: input.summary,
	});
	if (result.error) {
		throw new Error(`apply template update event: ${result.error.message}`);
	}
	const row = Array.isArray(result.data) ? result.data[0] : result.data;
	return { currentVersionId: row?.current_version_id ?? null };
};

/**
 * Check whether we already wrote an audit entry for this exact
 * (workspace, webhook_event_id, field, template) tuple.  Used so the
 * processor is idempotent on replay even though audit_logs has no unique
 * constraint on action.
 */
const auditEntryAlreadyExists = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	webhookEventId: string,
	action: string,
): Promise<boolean> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("audit_logs")
		.select("id")
		.eq("workspace_id", workspaceId)
		.eq("entity_id", webhookEventId)
		.eq("action", action)
		.limit(1)
		.maybeSingle();
	if (result.error) return false;
	return Boolean(result.data);
};

// ─── Per-field handlers ───────────────────────────────────────────────────

const handleStatusUpdate = async (
	_admin: SupabaseClient<Database>,
	_workspaceId: string,
	value: Record<string, unknown>,
): Promise<{
	readonly update: Record<string, unknown>;
	readonly summary: string;
}> => {
	const event = asString(value.event) ?? "";
	const localStatus = META_EVENT_TO_STATUS[event.toUpperCase()];
	const update: Record<string, unknown> = {
		updated_at: new Date().toISOString(),
	};
	if (localStatus) update.status = localStatus;
	const reason = asString(value.reason);
	if (reason) {
		update.rejection_reasons = { reason } as Json;
		update.rejection_reason = reason;
	}
	if (value.quality_score !== undefined && value.quality_score !== null) {
		update.quality_score = value.quality_score as Json;
	}
	return {
		update,
		summary: `status=${localStatus ?? event ?? "unknown"}`,
	};
};

const handleQualityUpdate = async (
	_admin: SupabaseClient<Database>,
	_workspaceId: string,
	value: Record<string, unknown>,
): Promise<{
	readonly update: Record<string, unknown>;
	readonly summary: string;
}> => {
	const previous = asString(value.previous_quality_score);
	const newScore =
		asString(value.new_quality_score) ?? asString(value.quality_score);
	const update: Record<string, unknown> = {
		updated_at: new Date().toISOString(),
		quality_score: {
			previous,
			current: newScore,
			raw: value,
		} as Json,
	};
	return {
		update,
		summary: `quality=${previous ?? "?"}→${newScore ?? "?"}`,
	};
};

const handleComponentsUpdate = async (
	_admin: SupabaseClient<Database>,
	_workspaceId: string,
	value: Record<string, unknown>,
): Promise<{
	readonly update: Record<string, unknown>;
	readonly summary: string;
}> => {
	const components = Array.isArray(value.message_template_components)
		? value.message_template_components
		: Array.isArray(value.components)
			? value.components
			: null;
	const update: Record<string, unknown> = {
		updated_at: new Date().toISOString(),
	};
	if (components) {
		update.components = components as unknown as Json;
	}
	const summary = components
		? `components=${components.length} updated`
		: "components payload present";
	return { update, summary };
};

const handleCategoryUpdate = async (
	_admin: SupabaseClient<Database>,
	_workspaceId: string,
	value: Record<string, unknown>,
): Promise<{
	readonly update: Record<string, unknown>;
	readonly summary: string;
}> => {
	const newCategory = asString(value.new_category) ?? asString(value.category);
	const local = newCategory
		? META_CATEGORY_TO_LOCAL[newCategory.toUpperCase()]
		: null;
	const update: Record<string, unknown> = {
		updated_at: new Date().toISOString(),
	};
	if (local) update.category = local;
	return {
		update,
		summary: `category=${local ?? newCategory ?? "unknown"}`,
	};
};

const handleCorrectCategoryDetection = async (
	_admin: SupabaseClient<Database>,
	_workspaceId: string,
	value: Record<string, unknown>,
): Promise<{
	readonly update: Record<string, unknown>;
	readonly summary: string;
}> => {
	// Meta suggests a different category — we record the suggestion but do
	// *not* automatically mutate the local category.  Operators must opt in.
	const correct =
		asString(value.correct_category) ?? asString(value.suggested_category);
	return {
		update: { updated_at: new Date().toISOString() },
		summary: `correct_category_detection=${correct ?? "unknown"}`,
	};
};

const FIELD_HANDLERS: Record<
	TemplateWebhookField,
	(
		admin: SupabaseClient<Database>,
		workspaceId: string,
		value: Record<string, unknown>,
	) => Promise<{
		readonly update: Record<string, unknown>;
		readonly summary: string;
	}>
> = {
	message_template_status_update: handleStatusUpdate,
	message_template_quality_update: handleQualityUpdate,
	message_template_components_update: handleComponentsUpdate,
	template_category_update: handleCategoryUpdate,
	template_correct_category_detection: handleCorrectCategoryDetection,
};

// ─── Public entrypoint ────────────────────────────────────────────────────

export interface ProcessTemplateChangesResult {
	readonly processed: number;
	readonly skipped: number;
	readonly fields: readonly TemplateWebhookField[];
}

/**
 * Apply every template lifecycle change found in the given webhook envelope.
 * Safe to call on every webhook event — if no template fields are present
 * this returns `{ processed: 0, skipped: 0, fields: [] }` and does nothing.
 *
 * Idempotent on replay: audit entries are deduped by (workspace_id,
 * webhook_event_id, action); template updates prefer `meta_template_id` and
 * fall back to name+locale when older payloads omit the Meta ID.
 */
export const processTemplateFieldChangesInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly webhookEventId: string;
		readonly payload: unknown;
	},
): Promise<ProcessTemplateChangesResult> => {
	const changes = collectTemplateChanges(input.payload);
	if (changes.length === 0) {
		return { processed: 0, skipped: 0, fields: [] };
	}

	let processed = 0;
	let skipped = 0;
	const fields = new Set<TemplateWebhookField>();

	for (const change of changes) {
		fields.add(change.field);
		const locator = extractLocator(change.value);
		if (!locator.metaTemplateId && !(locator.name && locator.language)) {
			console.warn(
				`[BORD-297] ${change.field}: missing identifiers (no message_template_id, no name+language) — skipping`,
			);
			skipped += 1;
			continue;
		}

		const handler = FIELD_HANDLERS[change.field];
		const { update, summary } = await handler(
			admin,
			input.workspaceId,
			change.value,
		);

		const existing = await findExistingTemplate(
			admin,
			input.workspaceId,
			locator,
		);
		if (existing) {
			const templatePatch = {
				...update,
				...(locator.metaTemplateId && !existing.meta_template_id
					? { meta_template_id: locator.metaTemplateId }
					: {}),
			};
			const trackedColumns = TEMPLATE_EVENT_COLUMNS[change.field];
			const previousValues = pickChangedValues(existing, trackedColumns);
			const patchedTemplate = {
				...existing,
				...templatePatch,
			};
			const newValues = pickChangedValues(patchedTemplate, trackedColumns);
			await applyTemplateUpdateEvent(admin, {
				workspaceId: input.workspaceId,
				templateId: existing.id,
				templatePatch,
				templateVersionId: null,
				webhookEventId: input.webhookEventId,
				eventKey: buildEventKey(
					input.webhookEventId,
					change.field,
					locator,
					existing.id,
				),
				field: change.field,
				metaTemplateId:
					locator.metaTemplateId ?? patchedTemplate.meta_template_id ?? null,
				previousValues,
				newValues,
				payload: change.value,
				summary: `[${change.field}] ${describeLocator(locator)} ${summary}`,
			});
		} else {
			// No local row — log and skip.  We don't want to blind-insert a
			// template we haven't ever synced, because we don't have enough
			// info (components, variables, preview) to make it valid.
			console.info(
				`[BORD-297] ${change.field}: no local template for ${describeLocator(locator)} — persisted as webhook_event only`,
			);
			skipped += 1;
			continue;
		}

		const action = buildAuditAction(change.field, locator);
		const alreadyAudited = await auditEntryAlreadyExists(
			admin,
			input.workspaceId,
			input.webhookEventId,
			action,
		);
		if (!alreadyAudited) {
			await insertAuditLog(admin, {
				workspaceId: input.workspaceId,
				actorType: "system",
				action,
				entityType: "template",
				entityId: input.webhookEventId,
				summary: `[${change.field}] ${describeLocator(locator)} ${summary}`,
			});
		}
		processed += 1;
	}

	return {
		processed,
		skipped,
		fields: Array.from(fields),
	};
};
