import type { ContactContextRow } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import type { ContactFieldDefinition } from "./custom-contact-fields";

const MAX_LABEL = 80;
const MAX_VALUE = 240;
const MAX_ROWS = 40;

type ContactCustomFieldsRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly custom_fields?: Record<string, unknown> | null;
};

const cleanString = (value: unknown, max = MAX_VALUE): string | undefined => {
	if (typeof value !== "string") return undefined;
	const normalized = value.normalize("NFKC").replace(/\s+/g, " ").trim();
	return normalized.length > 0 ? normalized.slice(0, max) : undefined;
};

const formatNumberValue = (value: unknown): string | undefined => {
	const number = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(number)) return undefined;
	return Number.isInteger(number)
		? String(number)
		: String(Number(number.toFixed(2)));
};

const isIsoDate = (value: string): boolean => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const [year, month, day] = value.split("-").map(Number);
	const parsed = new Date(Date.UTC(year, month - 1, day));
	return (
		parsed.getUTCFullYear() === year &&
		parsed.getUTCMonth() === month - 1 &&
		parsed.getUTCDate() === day
	);
};

const formatFieldValue = (
	definition: ContactFieldDefinition,
	value: unknown,
): string | undefined => {
	if (value === null || value === undefined) return undefined;
	if (definition.field_type === "number") return formatNumberValue(value);
	const asString = cleanString(value);
	if (!asString) return undefined;
	if (definition.field_type === "date" && !isIsoDate(asString))
		return undefined;
	return asString;
};

export const buildContactContextRows = ({
	definitions,
	customFields,
}: {
	readonly definitions: readonly ContactFieldDefinition[];
	readonly customFields: Record<string, unknown> | null | undefined;
}): ContactContextRow[] => {
	if (!customFields || definitions.length === 0) return [];
	const rows: ContactContextRow[] = [];
	for (const definition of [...definitions].sort((a, b) => {
		const sortDelta = a.sort_order - b.sort_order;
		return sortDelta || a.name.localeCompare(b.name);
	})) {
		const label = cleanString(definition.name, MAX_LABEL);
		if (!label) continue;
		const value = formatFieldValue(definition, customFields[definition.name]);
		if (!value) continue;
		rows.push({
			id: definition.id,
			key: definition.name,
			label,
			value,
			fieldType: definition.field_type,
			source: "custom_field",
			sortOrder: definition.sort_order,
		});
		if (rows.length >= MAX_ROWS) break;
	}
	return rows;
};

const isMissingContactFieldsColumnOrTable = (error: {
	readonly code?: string;
	readonly message?: string;
}) => {
	const message = (error.message ?? "").toLowerCase();
	return (
		message.includes("missing fake table") ||
		error.code === "42P01" ||
		error.code === "42703" ||
		error.code === "PGRST205" ||
		(message.includes("custom_fields") && message.includes("does not exist")) ||
		(message.includes("contact_field_definitions") &&
			(message.includes("does not exist") || message.includes("schema cache")))
	);
};

/**
 * Selected-conversation-only contact attribute rows. This deliberately builds a
 * small, display-safe list from workspace field definitions and the selected
 * contact's custom_fields JSONB. List/envelope inbox paths must not call this,
 * so arbitrary workspace attributes do not get persisted to IndexedDB caches.
 */
export const fetchContactContextRowsByContactIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactIds: readonly string[],
): Promise<Map<string, ContactContextRow[]>> => {
	const uniqueContactIds = [...new Set(contactIds)].filter(Boolean);
	if (uniqueContactIds.length === 0) return new Map();

	let definitionsResult: {
		readonly data?: unknown[] | null;
		readonly error?: {
			readonly code?: string;
			readonly message?: string;
		} | null;
	};
	try {
		// biome-ignore lint/suspicious/noExplicitAny: custom contact-field generated types may lag migrations.
		definitionsResult = await (admin as any)
			.from("contact_field_definitions")
			.select(
				"id, workspace_id, name, field_type, options, is_required, sort_order, created_at",
			)
			.eq("workspace_id", workspaceId)
			.order("sort_order", { ascending: true })
			.order("name", { ascending: true });
	} catch (error) {
		if (
			error instanceof Error &&
			isMissingContactFieldsColumnOrTable({ message: error.message })
		) {
			return new Map();
		}
		throw error;
	}

	if (definitionsResult.error) {
		if (isMissingContactFieldsColumnOrTable(definitionsResult.error)) {
			return new Map();
		}
		throw new Error(
			`fetch contact field definitions: ${definitionsResult.error.message}`,
		);
	}

	const definitions = (definitionsResult.data ??
		[]) as ContactFieldDefinition[];
	if (definitions.length === 0) return new Map();

	let contactsResult: {
		readonly data?: unknown[] | null;
		readonly error?: {
			readonly code?: string;
			readonly message?: string;
		} | null;
	};
	try {
		// biome-ignore lint/suspicious/noExplicitAny: custom_fields generated type may lag migrations.
		contactsResult = await (admin as any)
			.from("contacts")
			.select("id, workspace_id, custom_fields")
			.eq("workspace_id", workspaceId)
			.in("id", uniqueContactIds);
	} catch (error) {
		if (
			error instanceof Error &&
			isMissingContactFieldsColumnOrTable({ message: error.message })
		) {
			return new Map();
		}
		throw error;
	}

	if (contactsResult.error) {
		if (isMissingContactFieldsColumnOrTable(contactsResult.error)) {
			return new Map();
		}
		throw new Error(
			`fetch contact custom fields: ${contactsResult.error.message}`,
		);
	}

	const out = new Map<string, ContactContextRow[]>();
	for (const row of (contactsResult.data ?? []) as ContactCustomFieldsRow[]) {
		if (row.workspace_id !== workspaceId) continue;
		const rows = buildContactContextRows({
			definitions,
			customFields: row.custom_fields,
		});
		if (rows.length > 0) out.set(row.id, rows);
	}
	return out;
};
