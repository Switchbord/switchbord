import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row } from "../../types";
import { expectData } from "./shared";
import { resolveWorkspaceContext } from "./workspaces";

// ─── BORD-130: Bulk contact operations ───

/**
 * bulkTagContactsInSupabase — add or remove tags from multiple contacts.
 * Verifies all contacts and tags belong to the workspace before mutating.
 */
export const bulkTagContactsInSupabase = async (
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
				"bulkTagContacts: verify contacts",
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
				"bulkTagContacts: verify tags",
			) ?? []
		).map((t) => t.id),
	);

	const filteredContactIds = contactIds.filter((id) => validContactIds.has(id));
	const filteredTagIds = tagIds.filter((id) => validTagIds.has(id));

	if (filteredContactIds.length === 0 || filteredTagIds.length === 0) {
		return { contactsAffected: 0 };
	}

	if (action === "add") {
		const rows = filteredContactIds.flatMap((contactId) =>
			filteredTagIds.map((tagId) => ({
				contact_id: contactId,
				tag_id: tagId,
			})),
		);
		const { error } = await admin
			.from("contact_tag_links")
			.upsert(rows, { onConflict: "contact_id,tag_id" });
		if (error) {
			throw new Error(`bulkTagContacts add: ${error.message}`);
		}
	} else {
		const { error } = await admin
			.from("contact_tag_links")
			.delete()
			.in("contact_id", filteredContactIds)
			.in("tag_id", filteredTagIds);
		if (error) {
			throw new Error(`bulkTagContacts remove: ${error.message}`);
		}
	}

	return { contactsAffected: filteredContactIds.length };
};

/**
 * bulkAddToSegmentInSupabase — add contacts to a segment by updating their
 * metadata to include the segment ID. Segments in this system are query-based,
 * so membership is tracked in the contact's metadata.segments array.
 */
export const bulkAddToSegmentInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactIds: readonly string[],
	segmentId: string,
): Promise<{ contactsAdded: number }> => {
	if (contactIds.length === 0) {
		return { contactsAdded: 0 };
	}

	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);

	// Verify contacts belong to workspace and fetch their current metadata
	const contactsResult = await admin
		.from("contacts")
		.select("id, metadata")
		.eq("workspace_id", resolvedWorkspaceId)
		.is("deleted_at", null)
		.in("id", [...contactIds]);
	const validRows = expectData(
		contactsResult.data,
		contactsResult.error,
		"bulkAddToSegment: verify contacts",
	);

	if (validRows.length === 0) {
		return { contactsAdded: 0 };
	}

	// Update each contact's metadata to include the segment ID
	for (const row of validRows) {
		const currentMetadata =
			typeof row.metadata === "object" && row.metadata !== null
				? (row.metadata as Record<string, unknown>)
				: {};

		const currentSegments = Array.isArray(currentMetadata.segments)
			? (currentMetadata.segments as string[])
			: [];

		if (!currentSegments.includes(segmentId)) {
			const updatedMetadata = {
				...currentMetadata,
				segments: [...currentSegments, segmentId],
			};

			const { error } = await admin
				.from("contacts")
				.update({ metadata: updatedMetadata } as unknown as Partial<
					Row<"contacts">
				>)
				.eq("id", row.id);

			if (error) {
				throw new Error(`bulkAddToSegment update: ${error.message}`);
			}
		}
	}

	return { contactsAdded: validRows.length };
};

/**
 * bulkDeleteContactsInSupabase — soft delete multiple contacts by setting
 * deleted_at timestamp. This preserves audit trail and supports GDPR compliance.
 */
export const bulkDeleteContactsInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactIds: readonly string[],
): Promise<{ contactsDeleted: number }> => {
	if (contactIds.length === 0) {
		return { contactsDeleted: 0 };
	}

	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);

	// Verify contacts belong to workspace and are not already soft-deleted
	const contactsResult = await admin
		.from("contacts")
		.select("id")
		.eq("workspace_id", resolvedWorkspaceId)
		.is("deleted_at", null)
		.in("id", [...contactIds]);
	const validRows = expectData(
		contactsResult.data,
		contactsResult.error,
		"bulkDeleteContacts: verify contacts",
	);
	const validContactIds = validRows.map((c) => c.id);

	if (validContactIds.length === 0) {
		return { contactsDeleted: 0 };
	}

	const now = new Date().toISOString();

	// Soft delete: set deleted_at timestamp
	const { error } = await admin
		.from("contacts")
		.update({ deleted_at: now } as unknown as Partial<Row<"contacts">>)
		.in("id", validContactIds)
		.eq("workspace_id", resolvedWorkspaceId);

	if (error) {
		throw new Error(`bulkDeleteContacts: ${error.message}`);
	}

	return { contactsDeleted: validContactIds.length };
};

/**
 * bulkExportContactsInSupabase — export contacts as CSV string.
 * If no contactIds are provided, exports all contacts in the workspace.
 */
export const bulkExportContactsInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactIds?: readonly string[],
): Promise<string> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);

	// Build query — use any to allow conditional .in()
	// biome-ignore lint/suspicious/noExplicitAny: dynamic supabase query builder
	let query: any = admin
		.from("contacts")
		.select(
			"id, name, phone_e164, email, locale, subscriber_status, created_at, updated_at, last_inbound_at, last_outbound_at",
		)
		.eq("workspace_id", resolvedWorkspaceId)
		.is("deleted_at", null)
		.order("name", { ascending: true });

	if (contactIds && contactIds.length > 0) {
		query = query.in("id", [...contactIds]);
	}

	const result = await query;
	const rows = expectData(result.data, result.error, "bulkExportContacts");

	// Build CSV
	const header =
		"id,name,phone,email,locale,subscriber_status,created_at,updated_at,last_inbound_at,last_outbound_at";
	const csvRows = rows.map((row: Record<string, unknown>) => {
		const escapeCsv = (val: string | null | undefined) => {
			if (val == null) return "";
			const str = String(val);
			if (str.includes(",") || str.includes('"') || str.includes("\n")) {
				return `"${str.replace(/"/g, '""')}"`;
			}
			return str;
		};
		return [
			escapeCsv(row.id as string | null),
			escapeCsv(row.name as string | null),
			escapeCsv(row.phone_e164 as string | null),
			escapeCsv(row.email as string | null),
			escapeCsv(row.locale as string | null),
			escapeCsv(row.subscriber_status as string | null),
			escapeCsv(row.created_at as string | null),
			escapeCsv(row.updated_at as string | null),
			escapeCsv(row.last_inbound_at as string | null),
			escapeCsv(row.last_outbound_at as string | null),
		].join(",");
	});

	return [header, ...csvRows].join("\n");
};
