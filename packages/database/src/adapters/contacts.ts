import type { Contact, Tag } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parsePhoneNumber } from "libphonenumber-js";
import type { Database, Row, TablesUpdate } from "../../types";
import { insertAuditLog } from "./messages";
import { expectData, mapContactRow, mapTagRow } from "./shared";
import { resolveWorkspaceContext } from "./workspaces";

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
	limitOrOptions:
		| number
		| {
				limit?: number;
				offset?: number;
				workspaceId: string;
				tagFilter?: string[];
				search?: string;
		  } = 50,
	offsetArg = 0,
	workspaceIdArg?: string,
): Promise<{ contacts: Contact[]; totalCount: number } | Contact[]> => {
	// Support both old positional signature and new options-object signature
	let limit: number;
	let offset: number;
	let workspaceId: string;
	let tagFilter: string[] | undefined;
	let search: string | undefined;
	let newStyle = false;

	if (typeof limitOrOptions === "object") {
		newStyle = true;
		limit = Math.min(limitOrOptions.limit ?? 50, 200);
		offset = limitOrOptions.offset ?? 0;
		workspaceId = limitOrOptions.workspaceId;
		tagFilter = limitOrOptions.tagFilter;
		search = limitOrOptions.search;
	} else {
		limit = Math.min(limitOrOptions, 200);
		offset = offsetArg;
		workspaceId = workspaceIdArg as string;
	}

	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);

	// Build the query with optional tag + search filters
	// biome-ignore lint/suspicious/noExplicitAny: dynamic query building
	const buildQuery = (selectClause: string, countOnly = false): any => {
		// biome-ignore lint/suspicious/noExplicitAny: dynamic query building
		let q: any;
		if (tagFilter && tagFilter.length > 0) {
			// Filter contacts that have ALL specified tags via subquery
			// For each tag label, the contact must have a matching link
			// We use: id IN (SELECT contact_id FROM contact_tag_links JOIN tags ...)
			// Supabase doesn't support subqueries directly, so we filter in two steps:
			// first find matching contact IDs from each tag, then intersect
			// We store this as a chained .in() after resolving IDs
			// biome-ignore lint/suspicious/noExplicitAny: generated types lag migration; repo convention
			q = (admin as any)
				.from("contacts")
				.select(selectClause, countOnly ? { count: "exact", head: true } : {});
		} else {
			// biome-ignore lint/suspicious/noExplicitAny: generated types lag migration; repo convention
			q = (admin as any)
				.from("contacts")
				.select(selectClause, countOnly ? { count: "exact", head: true } : {});
		}
		q = q.eq("workspace_id", resolvedWorkspaceId);
		if (search) {
			const s = `%${search.toLowerCase()}%`;
			q = q.or(`name.ilike.${s},phone_e164.ilike.${s},email.ilike.${s}`);
		}
		return q;
	};

	// If tag filter active, resolve contact IDs first
	let filteredContactIds: string[] | undefined;
	if (tagFilter && tagFilter.length > 0) {
		// For each tag label get matching contact IDs, then intersect
		// biome-ignore lint/suspicious/noExplicitAny: generated types lag migration; repo convention
		const tagsResult = await (admin as any)
			.from("tags")
			.select("id, label")
			.eq("workspace_id", resolvedWorkspaceId)
			.in("label", tagFilter);
		const matchedTagIds: string[] = (tagsResult.data ?? []).map(
			(t: { id: string }) => t.id,
		);

		if (matchedTagIds.length < tagFilter.length) {
			// Some tags don't exist — return empty
			if (newStyle) return { contacts: [], totalCount: 0 };
			return [];
		}

		// For AND semantics: contacts must have ALL tags
		// Get link rows for all matching tag IDs
		// biome-ignore lint/suspicious/noExplicitAny: contact_tag_links pending generated-types refresh
		const linksResult = await (admin as any)
			.from("contact_tag_links")
			.select("contact_id, tag_id")
			.in("tag_id", matchedTagIds);
		const links: Array<{ contact_id: string; tag_id: string }> =
			linksResult.data ?? [];

		// Count how many of the required tags each contact has
		const tagCountByContact = new Map<string, Set<string>>();
		for (const link of links) {
			if (!tagCountByContact.has(link.contact_id)) {
				tagCountByContact.set(link.contact_id, new Set());
			}
			// biome-ignore lint/style/noNonNullAssertion: key guaranteed present — set in the if above
			tagCountByContact.get(link.contact_id)!.add(link.tag_id);
		}

		filteredContactIds = [...tagCountByContact.entries()]
			.filter(([, tagSet]) => matchedTagIds.every((id) => tagSet.has(id)))
			.map(([contactId]) => contactId);

		if (filteredContactIds.length === 0) {
			if (newStyle) return { contacts: [], totalCount: 0 };
			return [];
		}
	}

	// Get total count
	let totalCount = 0;
	if (newStyle) {
		// biome-ignore lint/suspicious/noExplicitAny: dynamic query building
		let countQ: any = buildQuery("id", true);
		if (filteredContactIds) {
			countQ = countQ.in("id", filteredContactIds);
		}
		const countResult = await countQ;
		totalCount = countResult.count ?? 0;
	}

	// biome-ignore lint/suspicious/noExplicitAny: dynamic query building
	let contactQ: any = buildQuery("*")
		.order("updated_at", { ascending: false })
		.range(offset, offset + limit - 1);
	if (filteredContactIds) {
		contactQ = contactQ.in("id", filteredContactIds);
	}
	const contactResult = await contactQ;
	const contactRows = expectData(
		contactResult.data,
		contactResult.error,
		"list contacts",
	);
	const tagsByContact = await fetchContactTags(
		admin,
		contactRows.map((contact: Row<"contacts">) => contact.id),
	);

	const contacts = contactRows.map((contact: Row<"contacts">) =>
		mapContactRow(contact, tagsByContact.get(contact.id) ?? []),
	);

	if (newStyle) return { contacts, totalCount };
	return contacts;
};

export const listContactIdsFromSupabase = async (
	admin: SupabaseClient<Database>,
	options: { workspaceId: string; tagFilter?: string[] },
): Promise<string[]> => {
	const { workspaceId, tagFilter } = options;
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);

	if (tagFilter && tagFilter.length > 0) {
		// biome-ignore lint/suspicious/noExplicitAny: generated types lag migration; repo convention
		const tagsResult = await (admin as any)
			.from("tags")
			.select("id, label")
			.eq("workspace_id", resolvedWorkspaceId)
			.in("label", tagFilter);
		const matchedTagIds: string[] = (tagsResult.data ?? []).map(
			(t: { id: string }) => t.id,
		);
		if (matchedTagIds.length < tagFilter.length) return [];

		// biome-ignore lint/suspicious/noExplicitAny: contact_tag_links pending generated-types refresh
		const linksResult = await (admin as any)
			.from("contact_tag_links")
			.select("contact_id, tag_id")
			.in("tag_id", matchedTagIds);
		const links: Array<{ contact_id: string; tag_id: string }> =
			linksResult.data ?? [];
		const tagCountByContact = new Map<string, Set<string>>();
		for (const link of links) {
			if (!tagCountByContact.has(link.contact_id)) {
				tagCountByContact.set(link.contact_id, new Set());
			}
			// biome-ignore lint/style/noNonNullAssertion: key guaranteed present — set in the if above
			tagCountByContact.get(link.contact_id)!.add(link.tag_id);
		}
		return [...tagCountByContact.entries()]
			.filter(([, tagSet]) => matchedTagIds.every((id) => tagSet.has(id)))
			.map(([contactId]) => contactId);
	}

	// No tag filter: return all contact IDs for workspace (capped at 10000)
	const result = await admin
		.from("contacts")
		.select("id")
		.eq("workspace_id", resolvedWorkspaceId)
		.limit(10000);
	return (result.data ?? []).map((r) => r.id);
};

export const normalizePhoneNumber = (phoneNumber: string): string => {
	const trimmed = phoneNumber.trim();
	// Ensure we have a + prefix for the parser
	const withPlus = trimmed.startsWith("+")
		? trimmed
		: `+${trimmed.replace(/\D+/g, "")}`;
	try {
		const parsed = parsePhoneNumber(withPlus);
		if (parsed?.isValid()) {
			return parsed.format("E.164");
		}
	} catch {
		// fall through to legacy approach
	}
	// Legacy fallback: strip non-digits and prepend +
	return withPlus;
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
	// NOTE: `wa_id` has no UNIQUE constraint and a workspace can end up with more
	// than one contact row for the same wa_id (e.g. a legacy/history row whose
	// `phone_e164` was masked/normalized differently than a later inbound-created
	// row, so the `(workspace_id, phone_e164)` unique constraint never merged
	// them). `.maybeSingle()` THROWS on >1 row, which used to wedge the entire
	// inbound-message pipeline for that sender ("load inbound contact by wa_id:
	// JSON object requested, multiple (or no) rows returned") — the webhook job
	// stayed `pending` forever and the message never reached the inbox. Be
	// tolerant: fetch up to 2 rows ordered by created_at and deterministically
	// prefer the oldest (history-bearing) row instead of crashing.
	const byWaId = await admin
		.from("contacts")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("wa_id", input.waId)
		.order("created_at", { ascending: true })
		.limit(2);

	if (byWaId.error) {
		throw new Error(`load inbound contact by wa_id: ${byWaId.error.message}`);
	}

	const byPhone = await admin
		.from("contacts")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("phone_e164", phoneNumber)
		.order("created_at", { ascending: true })
		.limit(2);

	if (byPhone.error) {
		throw new Error(`load inbound contact by phone: ${byPhone.error.message}`);
	}

	const existing = byWaId.data?.[0] ?? byPhone.data?.[0];

	if (existing) {
		// BORD-347: bump last_seen_at on every inbound message. We cast through
		// `any` because the generated Database types are not yet regenerated
		// with the new column — safe because the migration ships alongside.
		const updateResult = await (admin as unknown as SupabaseClient<Database>)
			.from("contacts")
			.update({
				wa_id: input.waId,
				name: input.profileName ?? existing.name,
				last_inbound_at: input.timestamp,
				last_seen_at: input.timestamp,
				// biome-ignore lint/suspicious/noExplicitAny: generated types lag migration; repo convention
			} as any)
			.eq("id", existing.id)
			.select("*")
			.single();

		return {
			contact: expectData(
				updateResult.data,
				updateResult.error,
				"update inbound contact",
			),
			isNew: false,
		};
	}

	const insertResult = await (admin as unknown as SupabaseClient<Database>)
		.from("contacts")
		.insert({
			workspace_id: workspaceId,
			phone_e164: phoneNumber,
			wa_id: input.waId,
			name: input.profileName ?? null,
			subscriber_status: "subscribed",
			last_inbound_at: input.timestamp,
			last_seen_at: input.timestamp,
			// biome-ignore lint/suspicious/noExplicitAny: generated types lag migration; repo convention
		} as any)
		.select("*")
		.single();

	// Race condition: another concurrent inbound message from the same phone
	// created the contact between our SELECT and INSERT. Re-fetch and update
	// instead of throwing — the contact already exists, which is the desired
	// outcome. Without this, concurrent inbound messages from the same sender
	// (e.g. a customer sending multiple rapid messages) crash the webhook.
	if (insertResult.error?.code === "23505") {
		const retryResult = await admin
			.from("contacts")
			.select("*")
			.eq("workspace_id", workspaceId)
			.eq("phone_e164", phoneNumber)
			.order("created_at", { ascending: true })
			.limit(2);
		const retryContact = retryResult.data?.[0];
		if (retryContact) {
			const updateResult = await (admin as unknown as SupabaseClient<Database>)
				.from("contacts")
				.update({
					wa_id: input.waId,
					name: input.profileName ?? retryContact.name,
					last_inbound_at: input.timestamp,
					last_seen_at: input.timestamp,
					// biome-ignore lint/suspicious/noExplicitAny: generated types lag migration; repo convention
				} as any)
				.eq("id", retryContact.id)
				.select("*")
				.single();
			return {
				contact: expectData(
					updateResult.data,
					updateResult.error,
					"update inbound contact (race recovery)",
				),
				isNew: false,
			};
		}
	}

	return {
		contact: expectData(
			insertResult.data,
			insertResult.error,
			"create inbound contact",
		),
		isNew: true,
	};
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
	const { workspaceId: _resolvedWorkspaceId } = await resolveWorkspaceContext(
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

// ─── Tag resolution helpers ───

/**
 * For each label: upsert into tags table ON CONFLICT DO NOTHING, then
 * SELECT back all matching IDs. Returns the resolved UUIDs.
 */
const resolveOrCreateTagIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	labels: string[],
): Promise<string[]> => {
	if (labels.length === 0) return [];
	const inserts = labels.map((label) => ({
		workspace_id: workspaceId,
		label,
		tone: "neutral",
	}));
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag migration; repo convention
	await (admin as any).from("tags").upsert(inserts, {
		onConflict: "workspace_id,label",
		ignoreDuplicates: true,
	});
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag migration; repo convention
	const result = await (admin as any)
		.from("tags")
		.select("id")
		.eq("workspace_id", workspaceId)
		.in("label", labels);
	return (result.data ?? []).map((r: { id: string }) => r.id);
};

/**
 * Link tags to a contact.
 * - merge: INSERT ... ON CONFLICT DO NOTHING (additive, never removes)
 * - replace: DELETE existing links then insert all new ones
 */
const linkTagsToContact = async (
	admin: SupabaseClient<Database>,
	contactId: string,
	tagIds: string[],
	mode: "replace" | "merge",
): Promise<void> => {
	if (mode === "replace") {
		await admin.from("contact_tag_links").delete().eq("contact_id", contactId);
	}
	if (tagIds.length === 0) return;
	const rows = tagIds.map((tagId) => ({
		contact_id: contactId,
		tag_id: tagId,
	}));
	const { error } = await admin
		.from("contact_tag_links")
		.upsert(rows, { onConflict: "contact_id,tag_id", ignoreDuplicates: true });
	if (error) {
		throw new Error(`linkTagsToContact: ${error.message}`);
	}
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
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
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
	// Write tags to the join table (canonical)
	if (input.tags && input.tags.length > 0) {
		const tagIds = await resolveOrCreateTagIds(admin, workspaceId, [
			...input.tags,
		]);
		await linkTagsToContact(admin, data.id, tagIds, "merge");
		// Fetch the resolved tags to return accurate Contact.tags
		const tagsByContact = await fetchContactTags(admin, [data.id]);
		return mapContactRow(data, tagsByContact.get(data.id) ?? []);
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

	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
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
	// Fix tag write path: if tags provided, write to canonical join table (replace mode)
	if (patch.tags !== undefined) {
		const tagIds = await resolveOrCreateTagIds(admin, workspaceId, [
			...patch.tags,
		]);
		await linkTagsToContact(admin, contactId, tagIds, "replace");
		const tagsByContact = await fetchContactTags(admin, [contactId]);
		return mapContactRow(data, tagsByContact.get(contactId) ?? []);
	}
	// No tag change — fetch existing tags
	const tagsByContact = await fetchContactTags(admin, [contactId]);
	return mapContactRow(data, tagsByContact.get(contactId) ?? []);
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
		(
			expectData(
				contactsResult.data,
				contactsResult.error,
				"tagContacts: verify contacts",
			) ?? []
		).map((c) => c.id),
	);

	// Verify all tags belong to the workspace
	const tagsResult = await admin
		.from("tags")
		.select("id")
		.eq("workspace_id", workspaceId)
		.in("id", [...tagIds]);
	const validTagIds = new Set(
		(
			expectData(
				tagsResult.data,
				tagsResult.error,
				"tagContacts: verify tags",
			) ?? []
		).map((t) => t.id),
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

/**
 * BORD-354: Upsert a contact from an import.
 * ON CONFLICT (workspace_id, phone_e164) DO UPDATE (name if non-empty, updated_at).
 * Tags are merged (additive — never removes existing tags on re-import).
 * wasNew=true if the contact was freshly inserted.
 */
export const importContactUpsert = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		displayName: string;
		phoneE164: string;
		tags?: string[];
		email?: string;
	},
): Promise<{ contact: Contact; wasNew: boolean }> => {
	const now = new Date().toISOString();
	// Upsert: insert new or update updated_at on conflict.
	// We intentionally do NOT overwrite name/email if the incoming value is
	// empty — the importer may have sparse data and we should never silently
	// blank an existing contact's name.  We use ignoreDuplicates:false so
	// updated_at is always refreshed, then detect wasNew by comparing
	// created_at vs updated_at (they are equal within 1ms on a fresh insert).
	const payload: Record<string, unknown> = {
		workspace_id: workspaceId,
		phone_e164: input.phoneE164,
		locale: "en",
		updated_at: now,
	};
	// Only write name/email when the incoming value is non-empty so we never
	// overwrite an existing contact's data with a blank CSV cell.
	if (input.displayName) payload.name = input.displayName;
	if (input.email) payload.email = input.email;

	// biome-ignore lint/suspicious/noExplicitAny: upsert ON CONFLICT not in generated types
	const upsertResult = await (admin as any)
		.from("contacts")
		.upsert(payload, {
			onConflict: "workspace_id,phone_e164",
			ignoreDuplicates: false,
		})
		.select("*")
		.single();

	if (upsertResult.error) {
		throw new Error(`importContactUpsert: ${upsertResult.error.message}`);
	}

	const row = upsertResult.data;
	// Detect wasNew: compare created_at and updated_at. On a fresh INSERT they
	// are set by the same now() call (equal). On an UPDATE we explicitly set
	// updated_at = now() (above) so it will be >= created_at. Use a 1-second
	// tolerance to handle clock drift in the DB.
	const createdMs = new Date(row.created_at as string).getTime();
	const updatedMs = new Date(row.updated_at as string).getTime();
	const wasNew = Math.abs(updatedMs - createdMs) < 1000;

	// Merge tags
	if (input.tags && input.tags.length > 0) {
		const tagIds = await resolveOrCreateTagIds(admin, workspaceId, input.tags);
		await linkTagsToContact(admin, row.id, tagIds, "merge");
	}

	const tagsByContact = await fetchContactTags(admin, [row.id]);
	const contact = mapContactRow(row, tagsByContact.get(row.id) ?? []);
	return { contact, wasNew };
};
