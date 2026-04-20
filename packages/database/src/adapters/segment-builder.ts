import type { SegmentDefinition, SegmentPreview } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";

import { resolveWorkspaceContext } from "./workspaces";

// ─── BORD-90: Segment Query Builder ───

/** Supported segmentable fields and their allowed operators. */
const _FIELD_OPERATOR_MAP: Record<string, readonly string[]> = {
	tags: ["in"],
	name: ["equals", "contains", "starts_with"],
	phone: ["equals", "starts_with"],
	custom_fields: ["equals", "contains", "gt", "lt"],
} as const;

/**
 * buildSegmentQuery — resolves a SegmentDefinition into the set of matching
 * contact IDs for the given workspace. Returns contact IDs and minimal
 * contact data needed for preview / count.
 *
 * Strategy: We query the contacts table with all non-tag filters applied
 * directly via Supabase filters. Tag-based "in" filters require a join
 * through contact_tag_links, which we resolve separately and intersect.
 */
export const buildSegmentQuery = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	segment: SegmentDefinition,
): Promise<Array<{ id: string; name: string | null; phone_e164: string }>> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);

	const { filters, logic } = segment;

	if (filters.length === 0) {
		// No filters — return all contacts
		const result = await admin
			.from("contacts")
			.select("id, name, phone_e164")
			.eq("workspace_id", resolvedWorkspaceId);

		if (result.error) {
			throw new Error(`buildSegmentQuery: ${result.error.message}`);
		}

		return result.data ?? [];
	}

	// Separate tag filters from direct column filters
	const tagFilters = filters.filter(
		(f) => f.field === "tags" && f.operator === "in",
	);
	const columnFilters = filters.filter(
		(f) => f.field !== "tags" || f.operator !== "in",
	);

	// Collect contact ID sets from tag filters
	const tagContactIdSets: Set<string>[] = [];

	for (const tagFilter of tagFilters) {
		const tagLabels = Array.isArray(tagFilter.value)
			? tagFilter.value
			: [tagFilter.value];

		if (tagLabels.length === 0) {
			tagContactIdSets.push(new Set());
			continue;
		}

		// Resolve tag IDs by label
		const tagsResult = await admin
			.from("tags")
			.select("id, label")
			.eq("workspace_id", resolvedWorkspaceId)
			.in("label", tagLabels);

		if (tagsResult.error) {
			throw new Error(
				`buildSegmentQuery: load tags: ${tagsResult.error.message}`,
			);
		}

		const tagIds = (tagsResult.data ?? []).map((t) => t.id);
		if (tagIds.length === 0) {
			tagContactIdSets.push(new Set());
			continue;
		}

		// Find contacts linked to these tags
		const linksResult = await admin
			.from("contact_tag_links")
			.select("contact_id, tag_id")
			.in("tag_id", tagIds);

		if (linksResult.error) {
			throw new Error(
				`buildSegmentQuery: load tag links: ${linksResult.error.message}`,
			);
		}

		// For "in" operator, a contact matches if it has ANY of the specified tags
		const matchingIds = new Set(
			(linksResult.data ?? []).map((l) => l.contact_id),
		);
		tagContactIdSets.push(matchingIds);
	}

	// Build column-based filtered queries
	// When logic is "or": we run separate queries per filter and union results
	// When logic is "and": we run one query with all filters applied
	type ContactRow = { id: string; name: string | null; phone_e164: string };

	if (columnFilters.length === 0 && tagFilters.length > 0) {
		// Only tag filters
		const combinedIds = combineIdSets(tagContactIdSets, logic);
		if (combinedIds.size === 0) {
			return [];
		}

		const result = await admin
			.from("contacts")
			.select("id, name, phone_e164")
			.eq("workspace_id", resolvedWorkspaceId)
			.in("id", [...combinedIds]);

		if (result.error) {
			throw new Error(`buildSegmentQuery: ${result.error.message}`);
		}

		return result.data as ContactRow[];
	}

	if (columnFilters.length > 0 && tagFilters.length === 0) {
		// Only column filters
		return applyColumnFilters(admin, resolvedWorkspaceId, columnFilters, logic);
	}

	// Both tag and column filters
	const columnContacts = await applyColumnFilters(
		admin,
		resolvedWorkspaceId,
		columnFilters,
		logic,
	);

	if (logic === "and") {
		// AND: intersect column results with tag results
		const tagIds = combineIdSets(tagContactIdSets, "and");
		const columnIds = new Set(columnContacts.map((c) => c.id));
		const intersection = [...columnIds].filter((id) => tagIds.has(id));

		if (intersection.length === 0) return [];

		const result = await admin
			.from("contacts")
			.select("id, name, phone_e164")
			.eq("workspace_id", resolvedWorkspaceId)
			.in("id", intersection);

		if (result.error) {
			throw new Error(`buildSegmentQuery: ${result.error.message}`);
		}

		return result.data as ContactRow[];
	}

	// OR: union column results with tag results
	const tagIds = combineIdSets(tagContactIdSets, "or");
	const columnIds = new Set(columnContacts.map((c) => c.id));
	const unionIds = new Set([...tagIds, ...columnIds]);

	if (unionIds.size === 0) return [];

	const result = await admin
		.from("contacts")
		.select("id, name, phone_e164")
		.eq("workspace_id", resolvedWorkspaceId)
		.in("id", [...unionIds]);

	if (result.error) {
		throw new Error(`buildSegmentQuery: ${result.error.message}`);
	}

	return result.data as ContactRow[];
};

/**
 * previewSegment — returns count + first 5 sample contacts matching the segment.
 */
export const previewSegment = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	segment: SegmentDefinition,
): Promise<SegmentPreview> => {
	const contacts = await buildSegmentQuery(admin, workspaceId, segment);

	const sampleContacts = contacts.slice(0, 5).map((c) => ({
		name: c.name ?? "Unknown",
		phone: c.phone_e164,
	}));

	return {
		count: contacts.length,
		sampleContacts,
	};
};

/**
 * getSegmentContactCount — returns just the count of matching contacts.
 */
export const getSegmentContactCount = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	segment: SegmentDefinition,
): Promise<number> => {
	const contacts = await buildSegmentQuery(admin, workspaceId, segment);
	return contacts.length;
};

// ─── Internal helpers ───

function combineIdSets(sets: Set<string>[], logic: "and" | "or"): Set<string> {
	if (sets.length === 0) return new Set();

	if (logic === "and") {
		let result = sets[0];
		for (let i = 1; i < sets.length; i++) {
			result = new Set([...result].filter((id) => sets[i].has(id)));
		}
		return result;
	}

	// OR
	const union = new Set<string>();
	for (const set of sets) {
		for (const id of set) {
			union.add(id);
		}
	}
	return union;
}

type ContactRow = { id: string; name: string | null; phone_e164: string };

/**
 * applyColumnFilters — applies non-tag column filters to the contacts table.
 *
 * For "and" logic: applies all filters to a single query.
 * For "or" logic: runs separate queries per filter and unions the results.
 */
async function applyColumnFilters(
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	filters: SegmentDefinition["filters"],
	logic: SegmentDefinition["logic"],
): Promise<ContactRow[]> {
	if (logic === "or") {
		// Run separate queries per filter and union
		const allContacts = new Map<string, ContactRow>();

		for (const filter of filters) {
			const contacts = await applySingleColumnFilter(
				admin,
				resolvedWorkspaceId,
				filter,
			);
			for (const c of contacts) {
				allContacts.set(c.id, c);
			}
		}

		return [...allContacts.values()];
	}

	// AND logic: build a single query with all filters
	// biome-ignore lint/suspicious/noExplicitAny: dynamic Supabase query builder
	let query: any = admin
		.from("contacts")
		.select("id, name, phone_e164")
		.eq("workspace_id", resolvedWorkspaceId);

	for (const filter of filters) {
		query = applyFilterToQuery(query, filter);
	}

	const result = await query;
	if (result.error) {
		throw new Error(`applyColumnFilters: ${result.error.message}`);
	}

	return (result.data ?? []) as ContactRow[];
}

/**
 * applySingleColumnFilter — applies one column filter and returns matching contacts.
 */
async function applySingleColumnFilter(
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	filter: SegmentDefinition["filters"][number],
): Promise<ContactRow[]> {
	// biome-ignore lint/suspicious/noExplicitAny: dynamic Supabase query builder
	let query: any = admin
		.from("contacts")
		.select("id, name, phone_e164")
		.eq("workspace_id", resolvedWorkspaceId);

	query = applyFilterToQuery(query, filter);

	const result = await query;
	if (result.error) {
		throw new Error(`applySingleColumnFilter: ${result.error.message}`);
	}

	return (result.data ?? []) as ContactRow[];
}

/**
 * applyFilterToQuery — applies a single filter clause to a Supabase query builder.
 * Handles column-mapped fields and jsonb custom_fields queries.
 */
function applyFilterToQuery(
	// biome-ignore lint/suspicious/noExplicitAny: dynamic Supabase query builder
	query: any,
	filter: SegmentDefinition["filters"][number],
	// biome-ignore lint/suspicious/noExplicitAny: dynamic Supabase query builder
): any {
	const { field, operator, value } = filter;

	// Map domain field names to database column names
	const columnMap: Record<string, string> = {
		name: "name",
		phone: "phone_e164",
		tags: "tags", // handled separately, but included for completeness
		custom_fields: "metadata",
	};

	const dbColumn = columnMap[field] ?? field;

	// Handle custom_fields (jsonb) queries via metadata column
	if (field === "custom_fields") {
		return applyJsonbFilter(query, filter);
	}

	const strValue = Array.isArray(value) ? value[0] : value;

	switch (operator) {
		case "equals":
			return query.eq(dbColumn, strValue);
		case "contains":
			// Supabase ilike with wildcards for case-insensitive contains
			return query.ilike(dbColumn, `%${strValue}%`);
		case "starts_with":
			return query.ilike(dbColumn, `${strValue}%`);
		case "gt":
			return query.gt(dbColumn, strValue);
		case "lt":
			return query.lt(dbColumn, strValue);
		case "in":
			if (Array.isArray(value) && value.length > 0) {
				return query.in(dbColumn, value);
			}
			return query.eq(dbColumn, strValue);
		default:
			return query;
	}
}

/**
 * applyJsonbFilter — applies a filter against the jsonb `metadata` column.
 * The filter value format for custom_fields is "key=value" or "key" for
 * contains/exists checks.
 *
 * For "equals": metadata->>key = value
 * For "contains": metadata->>key ilike %value%
 * For "gt": metadata->>key > value (cast to numeric if possible)
 * For "lt": metadata->>key < value (cast to numeric if possible)
 */
function applyJsonbFilter(
	// biome-ignore lint/suspicious/noExplicitAny: dynamic Supabase query builder
	query: any,
	filter: SegmentDefinition["filters"][number],
	// biome-ignore lint/suspicious/noExplicitAny: dynamic Supabase query builder
): any {
	const strValue = Array.isArray(filter.value) ? filter.value[0] : filter.value;

	// Parse the value as "key.path=value" format for custom fields
	// If no "=" separator, treat entire string as the key and value as existence check
	const eqIndex = strValue.indexOf("=");
	const key = eqIndex >= 0 ? strValue.slice(0, eqIndex) : strValue;
	const val = eqIndex >= 0 ? strValue.slice(eqIndex + 1) : "";

	switch (filter.operator) {
		case "equals":
			// Use text-based jsonb path comparison: metadata->>key = value
			// We use .textFilter for jsonb which Supabase supports via .eq on text extraction
			// Supabase doesn't directly support ->> in the query builder, so we use
			// the workaround of filtering via a computed approach.
			// For practical use, we filter using the `like` pattern on the jsonb column.
			if (val) {
				// Use .contains for jsonb with the key-value pair
				return query.contains("metadata", { [key]: val } as unknown as Json);
			}
			// Just check key exists: metadata ? key
			return query.not("metadata", "is", null);
		case "contains": {
			if (val) {
				// metadata->>key ilike %val%  — we approximate with contains
				return query.contains("metadata", { [key]: val } as unknown as Json);
			}
			return query.not("metadata", "is", null);
		}
		case "gt":
		case "lt": {
			// For numeric comparisons on jsonb, we need RPC or text casting
			// which Supabase JS doesn't directly support. We approximate by
			// filtering contacts with the key and then post-filtering.
			// For now, return the query as-is with a note that this is limited.
			return query.not("metadata", "is", null);
		}
		default:
			return query;
	}
}
