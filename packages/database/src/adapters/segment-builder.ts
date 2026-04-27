import type { SegmentDefinition, SegmentPreview } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";

import {
	type ContactFieldType,
	getFieldDefinitions,
} from "./custom-contact-fields";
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
	const customFieldDefinitions = await loadCustomFieldDefinitionMap(
		admin,
		resolvedWorkspaceId,
		filters,
	);
	validateSegmentFilters(filters, customFieldDefinitions);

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
		return applyColumnFilters(
			admin,
			resolvedWorkspaceId,
			columnFilters,
			logic,
			customFieldDefinitions,
		);
	}

	// Both tag and column filters
	const columnContacts = await applyColumnFilters(
		admin,
		resolvedWorkspaceId,
		columnFilters,
		logic,
		customFieldDefinitions,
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

const CUSTOM_FIELDS_COLUMN = "custom_fields";

type CustomFieldDefinitionMap = Map<string, ContactFieldType>;
type ContactRowWithMetadata = ContactRow & {
	custom_fields?: Json | null;
	metadata?: Json | null;
};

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
 * For "and" logic: applies all filters to a single query where possible,
 * falling back to workspace-scoped post-query filtering for custom field
 * comparisons that require typed JSON handling.
 * For "or" logic: runs separate queries per filter and unions the results.
 */
async function applyColumnFilters(
	admin: SupabaseClient<Database>,
	resolvedWorkspaceId: string,
	filters: SegmentDefinition["filters"],
	logic: SegmentDefinition["logic"],
	customFieldDefinitions: CustomFieldDefinitionMap,
): Promise<ContactRow[]> {
	if (logic === "or") {
		// Run separate queries per filter and union
		const allContacts = new Map<string, ContactRow>();

		for (const filter of filters) {
			const contacts = await applySingleColumnFilter(
				admin,
				resolvedWorkspaceId,
				filter,
				customFieldDefinitions,
			);
			for (const c of contacts) {
				allContacts.set(c.id, c);
			}
		}

		return [...allContacts.values()];
	}

	if (filters.some(isCustomFieldFilter)) {
		const contacts = await loadWorkspaceContactsWithMetadata(
			admin,
			resolvedWorkspaceId,
		);
		return contacts
			.filter((contact) =>
				filters.every((filter) =>
					matchesFilterInCode(contact, filter, customFieldDefinitions),
				),
			)
			.map(stripMetadata);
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
	customFieldDefinitions: CustomFieldDefinitionMap,
): Promise<ContactRow[]> {
	if (isCustomFieldFilter(filter)) {
		const contacts = await loadWorkspaceContactsWithMetadata(
			admin,
			resolvedWorkspaceId,
		);
		return contacts
			.filter((contact) =>
				matchesCustomFieldFilter(contact, filter, customFieldDefinitions),
			)
			.map(stripMetadata);
	}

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
		custom_fields: CUSTOM_FIELDS_COLUMN,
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
	const { key, value } = parseCustomFieldFilterValue(filter.value);

	switch (filter.operator) {
		case "equals":
			if (value !== "") {
				return query.eq(`${CUSTOM_FIELDS_COLUMN}->>${key}`, value);
			}
			return query.not(`${CUSTOM_FIELDS_COLUMN}->>${key}`, "is", null);
		case "contains":
			if (value !== "") {
				return query.ilike(`${CUSTOM_FIELDS_COLUMN}->>${key}`, `%${value}%`);
			}
			return query.not(`${CUSTOM_FIELDS_COLUMN}->>${key}`, "is", null);
		case "gt":
		case "lt":
			// Typed JSON gt/lt needs number/date coercion. Supabase/PostgREST cannot
			// safely express this for mixed jsonb values, so callers post-filter a
			// workspace-scoped contacts query instead of using this path.
			return query.not(`${CUSTOM_FIELDS_COLUMN}->>${key}`, "is", null);
		default:
			return query;
	}
}

async function loadCustomFieldDefinitionMap(
	admin: SupabaseClient<Database>,
	workspaceId: string,
	filters: SegmentDefinition["filters"],
): Promise<CustomFieldDefinitionMap> {
	if (!filters.some(isCustomFieldFilter)) return new Map();

	try {
		const definitions = await getFieldDefinitions(admin, workspaceId);
		return new Map(
			definitions.map((definition) => [
				definition.name.trim().toLowerCase(),
				definition.field_type,
			]),
		);
	} catch (error) {
		if (isMissingCustomFieldDefinitionTableError(error)) {
			return new Map();
		}
		throw error;
	}
}

function isMissingCustomFieldDefinitionTableError(error: unknown): boolean {
	return errorMessageMatches(
		error,
		/contact_field_definitions|Could not find the table|schema cache/i,
	);
}

function isMissingCustomFieldsColumnError(error: unknown): boolean {
	return errorMessageMatches(
		error,
		/custom_fields|column .* does not exist|schema cache/i,
	);
}

function errorMessageMatches(error: unknown, pattern: RegExp): boolean {
	if (!error || typeof error !== "object") return false;
	const message = "message" in error ? String(error.message) : String(error);
	return pattern.test(message);
}

function validateSegmentFilters(
	filters: SegmentDefinition["filters"],
	customFieldDefinitions: CustomFieldDefinitionMap,
): void {
	for (const filter of filters) {
		validateAllowedOperator(filter);

		if (!isCustomFieldFilter(filter)) continue;

		const parsed = parseCustomFieldFilterValue(filter.value);
		if (!parsed.key) {
			throw new Error("custom_fields filters require key=value or key syntax");
		}

		if (filter.operator === "gt" || filter.operator === "lt") {
			if (!parsed.hasExplicitValue || parsed.value.trim() === "") {
				throw new Error(
					`custom_fields ${filter.operator} requires a comparison value`,
				);
			}

			const fieldType = customFieldDefinitions.get(parsed.key.toLowerCase());
			if (fieldType && !isComparableCustomFieldType(fieldType)) {
				throw new Error(
					`custom_fields ${filter.operator} is unsupported for ${fieldType} fields`,
				);
			}

			if (fieldType === "number" && parseNumericValue(parsed.value) === null) {
				throw new Error(
					`custom_fields ${filter.operator} requires a numeric comparison value`,
				);
			}

			if (fieldType === "date" && parseDateValue(parsed.value) === null) {
				throw new Error(
					`custom_fields ${filter.operator} requires a date comparison value`,
				);
			}

			if (
				!fieldType &&
				parseNumericValue(parsed.value) === null &&
				parseDateValue(parsed.value) === null
			) {
				throw new Error(
					`custom_fields ${filter.operator} requires a numeric or date comparison value`,
				);
			}
		}
	}
}

function validateAllowedOperator(
	filter: SegmentDefinition["filters"][number],
): void {
	const allowed = _FIELD_OPERATOR_MAP[filter.field];
	if (!allowed) return;
	if (!allowed.includes(filter.operator)) {
		throw new Error(
			`Unsupported segment operator ${filter.operator} for field ${filter.field}`,
		);
	}
}

async function loadWorkspaceContactsWithMetadata(
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<ContactRowWithMetadata[]> {
	// Always retain workspace_id scope before post-filtering custom_fields in code.
	// biome-ignore lint/suspicious/noExplicitAny: generated Supabase types in this branch lag the custom_fields migration.
	const result = await (admin as any)
		.from("contacts")
		.select("id, name, phone_e164, custom_fields, metadata")
		.eq("workspace_id", workspaceId);

	if (!result.error) {
		return (result.data ?? []) as ContactRowWithMetadata[];
	}

	if (!isMissingCustomFieldsColumnError(result.error)) {
		throw new Error(
			`loadWorkspaceContactsWithMetadata: ${result.error.message}`,
		);
	}

	// Some workspaces/branches still store custom-field payloads in contacts.metadata.
	// Keep the fallback scoped to workspace_id before filtering in memory.
	const metadataOnlyResult = await admin
		.from("contacts")
		.select("id, name, phone_e164, metadata")
		.eq("workspace_id", workspaceId);

	if (metadataOnlyResult.error) {
		throw new Error(
			`loadWorkspaceContactsWithMetadata: ${metadataOnlyResult.error.message}`,
		);
	}

	return (metadataOnlyResult.data ?? []) as ContactRowWithMetadata[];
}

function isCustomFieldFilter(
	filter: SegmentDefinition["filters"][number],
): boolean {
	return filter.field === "custom_fields";
}

function matchesFilterInCode(
	contact: ContactRowWithMetadata,
	filter: SegmentDefinition["filters"][number],
	customFieldDefinitions: CustomFieldDefinitionMap,
): boolean {
	if (isCustomFieldFilter(filter)) {
		return matchesCustomFieldFilter(contact, filter, customFieldDefinitions);
	}

	const value = Array.isArray(filter.value) ? filter.value[0] : filter.value;
	const columnValue =
		filter.field === "phone" ? contact.phone_e164 : contact.name;
	const text = String(columnValue ?? "");

	switch (filter.operator) {
		case "equals":
			return text === value;
		case "contains":
			return text.toLowerCase().includes(value.toLowerCase());
		case "starts_with":
			return text.toLowerCase().startsWith(value.toLowerCase());
		case "gt":
			return text > value;
		case "lt":
			return text < value;
		case "in":
			return Array.isArray(filter.value)
				? filter.value.includes(text)
				: text === filter.value;
		default:
			return true;
	}
}

function matchesCustomFieldFilter(
	contact: ContactRowWithMetadata,
	filter: SegmentDefinition["filters"][number],
	customFieldDefinitions: CustomFieldDefinitionMap,
): boolean {
	const { key, value, hasExplicitValue } = parseCustomFieldFilterValue(
		filter.value,
	);
	const fields = extractCustomFields(contact);
	if (!Object.hasOwn(fields, key)) return false;

	const actual = fields[key];

	switch (filter.operator) {
		case "equals":
			if (!hasExplicitValue) return true;
			return normalizeComparableText(actual) === value;
		case "contains":
			if (!hasExplicitValue) return true;
			return normalizeComparableText(actual)
				.toLowerCase()
				.includes(value.toLowerCase());
		case "gt":
		case "lt":
			return matchesTypedComparison(
				actual,
				value,
				filter.operator,
				customFieldDefinitions.get(key.toLowerCase()),
			);
		default:
			return false;
	}
}

function matchesTypedComparison(
	actual: unknown,
	expected: string,
	operator: "gt" | "lt",
	fieldType?: ContactFieldType,
): boolean {
	if (fieldType === "number") {
		return compareNumbers(actual, expected, operator);
	}

	if (fieldType === "date") {
		return compareDates(actual, expected, operator);
	}

	const expectedNumber = parseNumericValue(expected);
	if (expectedNumber !== null) {
		const actualNumber = parseNumericValue(actual);
		return actualNumber === null
			? false
			: operator === "gt"
				? actualNumber > expectedNumber
				: actualNumber < expectedNumber;
	}

	const expectedDate = parseDateValue(expected);
	if (expectedDate !== null) {
		const actualDate = parseDateValue(actual);
		return actualDate === null
			? false
			: operator === "gt"
				? actualDate > expectedDate
				: actualDate < expectedDate;
	}

	return false;
}

function compareNumbers(
	actual: unknown,
	expected: string,
	operator: "gt" | "lt",
): boolean {
	const actualNumber = parseNumericValue(actual);
	const expectedNumber = parseNumericValue(expected);
	if (actualNumber === null || expectedNumber === null) return false;
	return operator === "gt"
		? actualNumber > expectedNumber
		: actualNumber < expectedNumber;
}

function compareDates(
	actual: unknown,
	expected: string,
	operator: "gt" | "lt",
): boolean {
	const actualDate = parseDateValue(actual);
	const expectedDate = parseDateValue(expected);
	if (actualDate === null || expectedDate === null) return false;
	return operator === "gt"
		? actualDate > expectedDate
		: actualDate < expectedDate;
}

function parseCustomFieldFilterValue(value: string | string[]): {
	key: string;
	value: string;
	hasExplicitValue: boolean;
} {
	const strValue = Array.isArray(value) ? (value[0] ?? "") : value;
	const eqIndex = strValue.indexOf("=");
	const key = (eqIndex >= 0 ? strValue.slice(0, eqIndex) : strValue).trim();
	const parsedValue = eqIndex >= 0 ? strValue.slice(eqIndex + 1).trim() : "";
	return { key, value: parsedValue, hasExplicitValue: eqIndex >= 0 };
}

function extractCustomFields(
	contact: ContactRowWithMetadata,
): Record<string, unknown> {
	const customFields = toRecord(contact.custom_fields);
	if (customFields) return customFields;

	const metadata = toRecord(contact.metadata);
	const nestedCustomFields = toRecord(metadata?.custom_fields);
	return nestedCustomFields ?? metadata ?? {};
}

function toRecord(value: unknown): Record<string, unknown> | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	return value as Record<string, unknown>;
}

function stripMetadata(contact: ContactRowWithMetadata): ContactRow {
	return {
		id: contact.id,
		name: contact.name,
		phone_e164: contact.phone_e164,
	};
}

function normalizeComparableText(value: unknown): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") {
		return String(value);
	}
	return JSON.stringify(value);
}

function parseNumericValue(value: unknown): number | null {
	if (typeof value === "number") return Number.isFinite(value) ? value : null;
	if (typeof value !== "string") return null;
	if (value.trim() === "") return null;
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : null;
}

function parseDateValue(value: unknown): number | null {
	if (value instanceof Date) {
		const time = value.getTime();
		return Number.isNaN(time) ? null : time;
	}
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!looksDateLike(trimmed)) return null;
	const time = Date.parse(trimmed);
	return Number.isNaN(time) ? null : time;
}

function looksDateLike(value: string): boolean {
	return /^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/.test(value);
}

function isComparableCustomFieldType(type: ContactFieldType): boolean {
	return type === "number" || type === "date";
}
