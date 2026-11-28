import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row } from "../../types";
import { expectData } from "./shared";
import { resolveWorkspaceContext } from "./workspaces";

// ─── BORD-130: Bulk contact operations ───

/**
 * Ids per `.in()` filter. The ids travel in the request URL, and 150 UUIDs
 * (about 6 KB) keep it well under proxy limits (same size as the other
 * adapters' IN_CHUNK).
 */
export const BULK_CONTACTS_IN_CHUNK_SIZE = 150;
/** Segment membership is one metadata update per contact: this many at once. */
export const BULK_SEGMENT_UPDATE_CONCURRENCY = 10;
/**
 * Export page size (keyset pages on id). PostgREST caps every response at
 * max_rows (1000 in supabase/config.toml, also the hosted default), which used
 * to cut the export off silently. A page of this size is never cut short, so
 * a short page is the last one.
 */
export const BULK_EXPORT_PAGE_SIZE = 1_000;
/**
 * Most rows one export returns. The CSV is built in memory and sent as one
 * response (about 230 bytes per row, so ~2.3 MB at the cap), which stays under
 * the 4.5 MB serverless response limit. Beyond it the export says it was
 * truncated.
 */
export const BULK_EXPORT_MAX_ROWS = 10_000;

const READ_CHUNK_CONCURRENCY = 4;

/** Unique ids split into `.in()`-sized chunks. */
const chunkIds = (
	ids: readonly string[],
	size: number = BULK_CONTACTS_IN_CHUNK_SIZE,
): string[][] => {
	const unique = [...new Set(ids)];
	const chunks: string[][] = [];
	for (let index = 0; index < unique.length; index += size) {
		chunks.push(unique.slice(index, index + size));
	}
	return chunks;
};

/**
 * Maps `items` with at most `limit` calls in flight; keeps the input order.
 * After the first failure no new call starts, and the calls already in
 * flight are awaited (settled) before the first failure is thrown, so
 * nothing is still landing once the caller has its answer.
 */
const mapWithConcurrency = async <T, R>(
	items: readonly T[],
	limit: number,
	map: (item: T) => Promise<R>,
): Promise<R[]> => {
	const results = new Array<R>(items.length);
	let next = 0;
	let failure: { readonly error: unknown } | null = null;
	const worker = async () => {
		while (failure === null && next < items.length) {
			const index = next;
			next += 1;
			try {
				results[index] = await map(items[index] as T);
			} catch (error) {
				failure ??= { error };
			}
		}
	};
	// Workers never reject: this waits for every call that was started.
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, worker),
	);
	if (failure !== null) {
		throw (failure as { readonly error: unknown }).error;
	}
	return results;
};

/**
 * Thrown when some segment updates failed. `contactsAdded` counts the
 * contacts that are in the segment once every started update has settled
 * (the ones already in it plus the updates that landed), so the caller can
 * report a partial result. Re-running the action is safe: contacts already
 * in the segment are skipped.
 */
export class BulkAddToSegmentError extends Error {
	readonly contactsAdded: number;

	constructor(message: string, contactsAdded: number) {
		super(message);
		this.name = "BulkAddToSegmentError";
		this.contactsAdded = contactsAdded;
	}
}

/** Runs one read per id chunk (a few at a time) and concatenates the rows. */
const selectInChunks = async <T>(
	ids: readonly string[],
	read: (chunk: string[]) => Promise<readonly T[]>,
): Promise<T[]> =>
	(
		await mapWithConcurrency(chunkIds(ids), READ_CHUNK_CONCURRENCY, read)
	).flat();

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
	const contactRows = await selectInChunks(contactIds, async (chunk) => {
		const contactsResult = await admin
			.from("contacts")
			.select("id")
			.eq("workspace_id", workspaceId)
			.in("id", chunk);
		return (
			expectData(
				contactsResult.data,
				contactsResult.error,
				"bulkTagContacts: verify contacts",
			) ?? []
		);
	});
	const validContactIds = new Set(contactRows.map((c) => c.id));

	// Verify all tags belong to the workspace
	const tagRows = await selectInChunks(tagIds, async (chunk) => {
		const tagsResult = await admin
			.from("tags")
			.select("id")
			.eq("workspace_id", workspaceId)
			.in("id", chunk);
		return (
			expectData(
				tagsResult.data,
				tagsResult.error,
				"bulkTagContacts: verify tags",
			) ?? []
		);
	});
	const validTagIds = new Set(tagRows.map((t) => t.id));

	const filteredContactIds = contactIds.filter((id) => validContactIds.has(id));
	const filteredTagIds = tagIds.filter((id) => validTagIds.has(id));

	if (filteredContactIds.length === 0 || filteredTagIds.length === 0) {
		return { contactsAffected: 0 };
	}

	// One write per contact chunk, in order; each is idempotent, so a retry
	// after a failed chunk is safe.
	for (const contactChunk of chunkIds(filteredContactIds)) {
		if (action === "add") {
			const rows = contactChunk.flatMap((contactId) =>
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
				.in("contact_id", contactChunk)
				.in("tag_id", filteredTagIds);
			if (error) {
				throw new Error(`bulkTagContacts remove: ${error.message}`);
			}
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
	const validRows = await selectInChunks(contactIds, async (chunk) => {
		const contactsResult = await admin
			.from("contacts")
			.select("id, metadata")
			.eq("workspace_id", resolvedWorkspaceId)
			.is("deleted_at", null)
			.in("id", chunk);
		return expectData(
			contactsResult.data,
			contactsResult.error,
			"bulkAddToSegment: verify contacts",
		);
	});

	if (validRows.length === 0) {
		return { contactsAdded: 0 };
	}

	// Each contact keeps its own metadata, so this stays one update per
	// contact that is not in the segment yet, but a bounded number at once
	// instead of one after another.
	const updates = validRows.flatMap((row) => {
		const currentMetadata =
			typeof row.metadata === "object" && row.metadata !== null
				? (row.metadata as Record<string, unknown>)
				: {};

		const currentSegments = Array.isArray(currentMetadata.segments)
			? (currentMetadata.segments as string[])
			: [];

		if (currentSegments.includes(segmentId)) return [];
		return [
			{
				id: row.id,
				metadata: {
					...currentMetadata,
					segments: [...currentSegments, segmentId],
				},
			},
		];
	});

	const alreadyInSegment = validRows.length - updates.length;
	let applied = 0;
	try {
		await mapWithConcurrency(
			updates,
			BULK_SEGMENT_UPDATE_CONCURRENCY,
			async (update) => {
				const { error } = await admin
					.from("contacts")
					.update({ metadata: update.metadata } as unknown as Partial<
						Row<"contacts">
					>)
					.eq("id", update.id)
					.eq("workspace_id", resolvedWorkspaceId);

				if (error) {
					throw new Error(`bulkAddToSegment update: ${error.message}`);
				}
				applied += 1;
			},
		);
	} catch (error) {
		throw new BulkAddToSegmentError(
			error instanceof Error ? error.message : String(error),
			alreadyInSegment + applied,
		);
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
	const validRows = await selectInChunks(contactIds, async (chunk) => {
		const contactsResult = await admin
			.from("contacts")
			.select("id")
			.eq("workspace_id", resolvedWorkspaceId)
			.is("deleted_at", null)
			.in("id", chunk);
		return expectData(
			contactsResult.data,
			contactsResult.error,
			"bulkDeleteContacts: verify contacts",
		);
	});
	const validContactIds = validRows.map((c) => c.id);

	if (validContactIds.length === 0) {
		return { contactsDeleted: 0 };
	}

	const now = new Date().toISOString();

	// Soft delete: set deleted_at timestamp, one update per id chunk
	for (const chunk of chunkIds(validContactIds)) {
		const { error } = await admin
			.from("contacts")
			.update({ deleted_at: now } as unknown as Partial<Row<"contacts">>)
			.in("id", chunk)
			.eq("workspace_id", resolvedWorkspaceId);

		if (error) {
			throw new Error(`bulkDeleteContacts: ${error.message}`);
		}
	}

	return { contactsDeleted: validContactIds.length };
};

export type BulkContactsExport = {
	readonly csv: string;
	readonly rowCount: number;
	/**
	 * More contacts matched than BULK_EXPORT_MAX_ROWS: the CSV holds the first
	 * BULK_EXPORT_MAX_ROWS of them by id (listed by name, then id).
	 */
	readonly truncated: boolean;
};

type ExportRow = Record<string, unknown>;

/** The export query's order: name ascending (NULLs last), then id. */
const compareExportRows = (left: ExportRow, right: ExportRow): number => {
	const leftName = left.name;
	const rightName = right.name;
	if (leftName !== rightName) {
		if (leftName == null) return 1;
		if (rightName == null) return -1;
		const byName = String(leftName).localeCompare(String(rightName));
		if (byName !== 0) return byName;
	}
	return String(left.id).localeCompare(String(right.id));
};

/**
 * bulkExportContactsInSupabase — export contacts as CSV string.
 * If no contactIds are provided, exports all contacts in the workspace, page
 * by page, up to BULK_EXPORT_MAX_ROWS (`truncated` says when more exist).
 */
export const bulkExportContactsInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactIds?: readonly string[],
): Promise<BulkContactsExport> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);

	const exportQuery = () =>
		admin
			.from("contacts")
			.select(
				"id, name, phone_e164, email, locale, subscriber_status, created_at, updated_at, last_inbound_at, last_outbound_at",
			)
			.eq("workspace_id", resolvedWorkspaceId)
			.is("deleted_at", null);

	let rows: ExportRow[] = [];
	let truncated = false;
	if (contactIds && contactIds.length > 0) {
		// Selected contacts: one read per id chunk (each well under max_rows),
		// merged back into the export order.
		rows = (
			await selectInChunks(contactIds, async (chunk) => {
				const result = await exportQuery().in("id", chunk);
				return expectData(
					result.data,
					result.error,
					"bulkExportContacts",
				) as ExportRow[];
			})
		).sort(compareExportRows);
	} else {
		// Whole workspace: keyset pages on id (`id > last id`), not offsets.
		// Contacts are inserted and renamed while an export runs (inbound
		// messages), and an offset over a moving order repeats or skips rows.
		// The id never changes, so each contact appears at most once. The
		// rows are sorted into the export order afterwards; at the cap, the
		// export holds the first BULK_EXPORT_MAX_ROWS contacts by id.
		let lastId: string | null = null;
		while (rows.length < BULK_EXPORT_MAX_ROWS) {
			const pageSize = Math.min(
				BULK_EXPORT_PAGE_SIZE,
				BULK_EXPORT_MAX_ROWS - rows.length,
			);
			const result = await (lastId === null
				? exportQuery()
				: exportQuery().gt("id", lastId)
			)
				.order("id", { ascending: true })
				.limit(pageSize);
			const page = expectData(
				result.data,
				result.error,
				"bulkExportContacts",
			) as ExportRow[];
			rows.push(...page);
			if (page.length < pageSize) break;
			lastId = String(page[page.length - 1]?.id);
		}
		if (rows.length >= BULK_EXPORT_MAX_ROWS && lastId !== null) {
			const probe = await admin
				.from("contacts")
				.select("id")
				.eq("workspace_id", resolvedWorkspaceId)
				.is("deleted_at", null)
				.gt("id", lastId)
				.order("id", { ascending: true })
				.limit(1);
			truncated =
				expectData(probe.data, probe.error, "bulkExportContacts: probe")
					.length > 0;
		}
		rows.sort(compareExportRows);
	}

	// Build CSV
	const header =
		"id,name,phone,email,locale,subscriber_status,created_at,updated_at,last_inbound_at,last_outbound_at";
	const csvRows = rows.map((row) => {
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

	return {
		csv: [header, ...csvRows].join("\n"),
		rowCount: rows.length,
		truncated,
	};
};
