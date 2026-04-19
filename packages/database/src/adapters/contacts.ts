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

import { expectData, mapContactRow, mapTagRow } from "./shared";
import { resolveWorkspaceContext } from "./workspaces";
import { insertAuditLog } from "./messages";

// ─── CONTACTS domain ───

export const listTagsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<Tag[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);
	const tagsResult = await admin
		.from("tags")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.order("label", { ascending: true });
	const tagRows = expectData(tagsResult.data, tagsResult.error, "list tags");
	return tagRows.map(mapTagRow);
};

export const fetchContactTags = async (
	admin: SupabaseClient<Database>,
	contactIds: readonly string[],
) => {
	if (contactIds.length === 0) {
		return new Map<string, Tag[]>();
	}

	const linksResult = await admin
		.from("contact_tag_links")
		.select("contact_id, tag_id")
		.in("contact_id", [...contactIds]);
	const links = expectData(
		linksResult.data,
		linksResult.error,
		"fetch contact tag links",
	);

	const tagIds = [...new Set(links.map((link) => link.tag_id))];
	if (tagIds.length === 0) {
		return new Map<string, Tag[]>();
	}

	const tagsResult = await admin.from("tags").select("*").in("id", tagIds);
	const tags = expectData(tagsResult.data, tagsResult.error, "fetch tags");
	const tagMap = new Map(tags.map((tag) => [tag.id, mapTagRow(tag)]));
	const tagsByContact = new Map<string, Tag[]>();

	for (const link of links) {
		const tag = tagMap.get(link.tag_id);
		if (!tag) {
			continue;
		}

		tagsByContact.set(link.contact_id, [
			...(tagsByContact.get(link.contact_id) ?? []),
			tag,
		]);
	}

	return tagsByContact;
};


export const fetchContactsByIds = async (
	admin: SupabaseClient<Database>,
	contactIds: readonly string[],
) => {
	if (contactIds.length === 0) {
		return new Map<string, Contact>();
	}

	const contactResult = await admin
		.from("contacts")
		.select("*")
		.in("id", [...contactIds]);
	const contactRows = expectData(
		contactResult.data,
		contactResult.error,
		"fetch contacts by id",
	);
	const tagsByContact = await fetchContactTags(
		admin,
		contactRows.map((contact) => contact.id),
	);

	return new Map(
		contactRows.map((contact) => [
			contact.id,
			mapContactRow(contact, tagsByContact.get(contact.id) ?? []),
		]),
	);
};


export const listContactsFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 50,
	offset = 0,
	workspaceId: string,
): Promise<Contact[]> => {
	const safeLimit = Math.min(limit, 200);
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const contactResult = await admin
		.from("contacts")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.order("updated_at", { ascending: false })
		.range(offset, offset + safeLimit - 1);
	const contactRows = expectData(
		contactResult.data,
		contactResult.error,
		"list contacts",
	);
	const tagsByContact = await fetchContactTags(
		admin,
		contactRows.map((contact) => contact.id),
	);

	return contactRows.map((contact) =>
		mapContactRow(contact, tagsByContact.get(contact.id) ?? []),
	);
};


export const normalizePhoneNumber = (phoneNumber: string) => {
	const trimmed = phoneNumber.trim();
	if (trimmed.startsWith("+")) {
		return trimmed;
	}

	return `+${trimmed.replace(/\D+/g, "")}`;
};


export const upsertInboundContact = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		readonly waId: string;
		readonly profileName?: string;
		readonly timestamp: string;
	},
) => {
	const phoneNumber = normalizePhoneNumber(input.waId);
	const byWaId = await admin
		.from("contacts")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("wa_id", input.waId)
		.maybeSingle();

	if (byWaId.error) {
		throw new Error(`load inbound contact by wa_id: ${byWaId.error.message}`);
	}

	const byPhone = await admin
		.from("contacts")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("phone_e164", phoneNumber)
		.maybeSingle();

	if (byPhone.error) {
		throw new Error(`load inbound contact by phone: ${byPhone.error.message}`);
	}

	const existing = byWaId.data ?? byPhone.data;

	if (existing) {
		const updateResult = await admin
			.from("contacts")
			.update({
				wa_id: input.waId,
				name: input.profileName ?? existing.name,
				last_inbound_at: input.timestamp,
			})
			.eq("id", existing.id)
			.select("*")
			.single();

		return expectData(
			updateResult.data,
			updateResult.error,
			"update inbound contact",
		);
	}

	const insertResult = await admin
		.from("contacts")
		.insert({
			workspace_id: workspaceId,
			phone_e164: phoneNumber,
			wa_id: input.waId,
			name: input.profileName ?? null,
			subscriber_status: "pending",
			last_inbound_at: input.timestamp,
		})
		.select("*")
		.single();

	return expectData(
		insertResult.data,
		insertResult.error,
		"create inbound contact",
	);
};


export const syncContactInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly externalReferenceId?: string;
		readonly phoneNumber: string;
		readonly displayName?: string;
		readonly email?: string;
		readonly locale?: string;
		readonly subscriberStatus?: Contact["subscriberStatus"];
	},
	workspaceId: string,
): Promise<{
	readonly mode: "created" | "updated";
	readonly contact: Contact;
}> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const phoneNumber = normalizePhoneNumber(input.phoneNumber);
	let existing: Row<"contacts"> | null = null;

	if (input.externalReferenceId) {
		const byExternalReference = await admin
			.from("contacts")
			.select("*")
			.eq("workspace_id", workspaceId)
			.eq("external_reference_id", input.externalReferenceId)
			.maybeSingle();

		if (byExternalReference.error) {
			throw new Error(
				`load contact by external reference: ${byExternalReference.error.message}`,
			);
		}

		existing = byExternalReference.data;
	}

	if (!existing) {
		const byPhone = await admin
			.from("contacts")
			.select("*")
			.eq("workspace_id", workspaceId)
			.eq("phone_e164", phoneNumber)
			.maybeSingle();

		if (byPhone.error) {
			throw new Error(`load contact by phone: ${byPhone.error.message}`);
		}

		existing = byPhone.data;
	}

	const subscriberStatus: "pending" | "subscribed" | "unsubscribed" =
		input.subscriberStatus === "subscribed"
			? "subscribed"
			: input.subscriberStatus === "blocked" ||
					input.subscriberStatus === "unsubscribed"
				? "unsubscribed"
				: "pending";

	const payload = {
		workspace_id: workspaceId,
		external_reference_id:
			input.externalReferenceId ?? existing?.external_reference_id ?? null,
		phone_e164: phoneNumber,
		name: input.displayName ?? existing?.name ?? null,
		email: input.email ?? existing?.email ?? null,
		locale: input.locale ?? existing?.locale ?? "en-US",
		subscriber_status: subscriberStatus,
	};

	if (existing) {
		const updateResult = await admin
			.from("contacts")
			.update(payload)
			.eq("id", existing.id)
			.select("*")
			.single();
		const row = expectData(
			updateResult.data,
			updateResult.error,
			"update contact",
		);
		const contact = mapContactRow(row, []);
		await insertAuditLog(admin, {
			workspaceId,
			actorType: "integration",
			action: "contact.updated",
			entityType: "contact",
			entityId: row.id,
			summary: `Updated contact ${row.external_reference_id ?? row.phone_e164} from compatibility sync.`,
		});
		return { mode: "updated", contact };
	}

	const insertResult = await admin
		.from("contacts")
		.insert(payload)
		.select("*")
		.single();
	const row = expectData(
		insertResult.data,
		insertResult.error,
		"create contact",
	);
	const contact = mapContactRow(row, []);
	await insertAuditLog(admin, {
		workspaceId,
		actorType: "integration",
		action: "contact.created",
		entityType: "contact",
		entityId: row.id,
		summary: `Created contact ${row.external_reference_id ?? row.phone_e164} from compatibility sync.`,
	});
	return { mode: "created", contact };
};


export type ContactDataExport = {
	exportedAt: string;
	contact: {
		id: string;
		phoneNumber: string | null;
		displayName: string | null;
		createdAt: string;
	};
	conversations: Array<{
		id: string;
		status: string | null;
		created_at: string;
		last_message_at: string | null;
	}>;
	messages: Array<{
		id: string;
		direction: string | null;
		body: string | null;
		created_at: string;
		delivery_status: string | null;
	}>;
};


export const exportContactDataFromSupabase = async (
	admin: SupabaseClient<Database>,
	contactId: string,
	workspaceId: string,
): Promise<ContactDataExport> => {
	// Verify contact belongs to workspace
	const { data: contact } = await admin
		.from("contacts")
		.select("*")
		.eq("id", contactId)
		.eq("workspace_id", workspaceId)
		.single();
	if (!contact) throw new Error("contact_not_found");

	// Get conversations
	const { data: conversations } = await admin
		.from("conversations")
		.select("id, status, created_at, last_message_at")
		.eq("contact_id", contactId)
		.eq("workspace_id", workspaceId);

	// Get messages
	const conversationIds = (conversations ?? []).map((c) => c.id);
	const { data: messages } =
		conversationIds.length > 0
			? await admin
					.from("messages")
					.select("id, direction, body, created_at, status")
					.in("conversation_id", conversationIds)
			: { data: [] };

	return {
		exportedAt: new Date().toISOString(),
		contact: {
			id: contact.id,
			phoneNumber: contact.phone_e164,
			displayName: contact.name,
			createdAt: contact.created_at,
		},
		conversations: (conversations ?? []).map((c) => ({
			id: c.id,
			status: c.status,
			created_at: c.created_at,
			last_message_at: c.last_message_at,
		})),
		messages: (messages ?? []).map((m) => ({
			id: m.id,
			direction: m.direction,
			body: m.body,
			created_at: m.created_at,
			delivery_status: m.status,
		})),
	};
};


export const eraseContactDataFromSupabase = async (
	admin: SupabaseClient<Database>,
	contactId: string,
	workspaceId: string,
	requestedBy: string,
): Promise<void> => {
	// Verify ownership
	const { data: contact } = await admin
		.from("contacts")
		.select("id")
		.eq("id", contactId)
		.eq("workspace_id", workspaceId)
		.single();
	if (!contact) throw new Error("contact_not_found");

	const now = new Date().toISOString();

	// Anonymize PII in place (keep record for audit, remove identifying data)
	// The new GDPR columns (deleted_at, deletion_requested_at, deletion_reason)
	// are added by migration 20260415000000_data_retention.sql and are not yet
	// reflected in the generated types, so we cast through unknown for those fields.
	const contactUpdate = {
		phone_e164: `ERASED_${contactId.slice(0, 8)}`,
		name: "Erased Contact",
		deleted_at: now,
		deletion_requested_at: now,
		deletion_reason: `GDPR erasure requested by operator ${requestedBy}`,
	} as unknown as TablesUpdate<"contacts">;
	await admin.from("contacts").update(contactUpdate).eq("id", contactId);

	// Anonymize message bodies — get conversation IDs first
	const { data: convs } = await admin
		.from("conversations")
		.select("id")
		.eq("contact_id", contactId);

	if (convs && convs.length > 0) {
		const convIds = convs.map((c) => c.id);
		await admin
			.from("messages")
			.update({ body: "[Content erased per GDPR Art.17]" })
			.in("conversation_id", convIds);
	}

	// Audit log
	await admin.from("audit_logs").insert({
		workspace_id: workspaceId,
		actor_user_id: requestedBy,
		actor_type: "operator",
		action: "contact.gdpr_erasure",
		entity_type: "contact",
		entity_id: contactId,
		metadata: {
			reason: "gdpr_art17",
			summary: `GDPR Art.17 erasure for contact ${contactId} requested by operator ${requestedBy}`,
		},
	});
};


export type ContactInput = {
	readonly displayName: string;
	readonly phoneE164: string;
	readonly tags?: readonly string[];
};


export type ContactPatch = {
	readonly displayName?: string;
	readonly phoneE164?: string;
	readonly tags?: readonly string[];
};


export const createContactInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: ContactInput,
): Promise<Contact> => {
	const metadata: Record<string, unknown> = {};
	if (input.tags && input.tags.length > 0) {
		metadata.tags = input.tags;
	}
	const { data, error } = await (admin as any)
		.from("contacts")
		.insert({
			workspace_id: workspaceId,
			phone_e164: input.phoneE164,
			name: input.displayName,
			metadata,
			locale: "en",
		})
		.select("*")
		.single();
	if (error) {
		if (error.code === "23505") {
			throw new Error("contact_phone_duplicate");
		}
		throw new Error(`create contact: ${error.message}`);
	}
	return mapContactRow(data, []);
};


export const updateContactInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactId: string,
	patch: ContactPatch,
): Promise<Contact> => {
	// First fetch the current row to merge metadata
	const { data: existing, error: fetchError } = await admin
		.from("contacts")
		.select("*")
		.eq("id", contactId)
		.eq("workspace_id", workspaceId)
		.single();
	if (fetchError || !existing) {
		throw new Error("contact_not_found");
	}

	const currentMetadata =
		typeof existing.metadata === "object" && existing.metadata !== null
			? (existing.metadata as Record<string, unknown>)
			: {};
	const newMetadata = {
		...currentMetadata,
		...(patch.tags !== undefined ? { tags: patch.tags } : {}),
	};

	const updatePayload: {
		name?: string;
		phone_e164?: string;
		metadata?: Record<string, unknown>;
		updated_at?: string;
	} = { updated_at: new Date().toISOString(), metadata: newMetadata };
	if (patch.displayName !== undefined) updatePayload.name = patch.displayName;
	if (patch.phoneE164 !== undefined) updatePayload.phone_e164 = patch.phoneE164;

	const { data, error } = await (admin as any)
		.from("contacts")
		.update(updatePayload)
		.eq("id", contactId)
		.eq("workspace_id", workspaceId)
		.select("*")
		.single();
	if (error) {
		if (error.code === "23505") {
			throw new Error("contact_phone_duplicate");
		}
		throw new Error(`update contact: ${error.message}`);
	}
	return mapContactRow(data, []);
};


export const deleteContactInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactId: string,
): Promise<void> => {
	const { error } = await admin
		.from("contacts")
		.delete()
		.eq("id", contactId)
		.eq("workspace_id", workspaceId);
	if (error) {
		throw new Error(`delete contact: ${error.message}`);
	}
};


export const tagContactsInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactIds: readonly string[],
	tagIds: readonly string[],
	action: "add" | "remove",
): Promise<{ contactsAffected: number }> => {
	if (contactIds.length === 0 || tagIds.length === 0) {
		return { contactsAffected: 0 };
	}

	// Verify all contacts belong to the workspace
	const contactsResult = await admin
		.from("contacts")
		.select("id")
		.eq("workspace_id", workspaceId)
		.in("id", [...contactIds]);
	const validContactIds = new Set(
		(expectData(contactsResult.data, contactsResult.error, "tagContacts: verify contacts") ?? []).map(
			(c) => c.id,
		),
	);

	// Verify all tags belong to the workspace
	const tagsResult = await admin
		.from("tags")
		.select("id")
		.eq("workspace_id", workspaceId)
		.in("id", [...tagIds]);
	const validTagIds = new Set(
		(expectData(tagsResult.data, tagsResult.error, "tagContacts: verify tags") ?? []).map(
			(t) => t.id,
		),
	);

	const filteredContactIds = contactIds.filter((id) => validContactIds.has(id));
	const filteredTagIds = tagIds.filter((id) => validTagIds.has(id));

	if (filteredContactIds.length === 0 || filteredTagIds.length === 0) {
		return { contactsAffected: 0 };
	}

	if (action === "add") {
		// Build rows to insert, skipping duplicates
		const rows = filteredContactIds.flatMap((contactId) =>
			filteredTagIds.map((tagId) => ({
				contact_id: contactId,
				tag_id: tagId,
			})),
		);
		// Use upsert to handle potential duplicates gracefully
		const { error } = await admin
			.from("contact_tag_links")
			.upsert(rows, { onConflict: "contact_id,tag_id" });
		if (error) {
			throw new Error(`tagContacts add: ${error.message}`);
		}
	} else {
		// Remove: delete matching rows
		const { error } = await admin
			.from("contact_tag_links")
			.delete()
			.in("contact_id", filteredContactIds)
			.in("tag_id", filteredTagIds);
		if (error) {
			throw new Error(`tagContacts remove: ${error.message}`);
		}
	}

	return { contactsAffected: filteredContactIds.length };
};

