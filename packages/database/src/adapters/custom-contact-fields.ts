import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { expectData } from "./shared";

// ─── BORD-137: Custom contact fields — define, display, and edit workspace-specific fields ───

export type ContactFieldType =
	| "text"
	| "number"
	| "email"
	| "url"
	| "date"
	| "select";

export interface ContactFieldDefinition {
	id: string;
	workspace_id: string;
	name: string;
	field_type: ContactFieldType;
	options: { choices?: string[] };
	is_required: boolean;
	sort_order: number;
	created_at: string;
}

const mapFieldDefinitionRow = (
	row: Record<string, unknown>,
): ContactFieldDefinition => ({
	id: row.id as string,
	workspace_id: row.workspace_id as string,
	name: row.name as string,
	field_type: row.field_type as ContactFieldType,
	options: (row.options ?? {}) as { choices?: string[] },
	is_required: row.is_required as boolean,
	sort_order: row.sort_order as number,
	created_at: row.created_at as string,
});

/**
 * Lists all field definitions for a workspace, ordered by sort_order then name.
 */
export const getFieldDefinitions = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<ContactFieldDefinition[]> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("contact_field_definitions")
		.select(
			"id, workspace_id, name, field_type, options, is_required, sort_order, created_at",
		)
		.eq("workspace_id", workspaceId)
		.order("sort_order", { ascending: true })
		.order("name", { ascending: true });

	if (result.error) {
		throw new Error(`get field definitions: ${result.error.message}`);
	}

	const rows = (result.data ?? []) as Record<string, unknown>[];
	return rows.map(mapFieldDefinitionRow);
};

/**
 * Creates a new field definition in a workspace.
 */
export const createFieldDefinition = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	def: {
		name: string;
		field_type: ContactFieldType;
		options?: { choices?: string[] };
		is_required?: boolean;
		sort_order?: number;
	},
): Promise<ContactFieldDefinition> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const insertResult = await (admin as any)
		.from("contact_field_definitions")
		.insert({
			workspace_id: workspaceId,
			name: def.name,
			field_type: def.field_type,
			options: def.options ?? {},
			is_required: def.is_required ?? false,
			sort_order: def.sort_order ?? 0,
		})
		.select(
			"id, workspace_id, name, field_type, options, is_required, sort_order, created_at",
		)
		.single();

	const row = expectData(
		insertResult.data as Record<string, unknown> | null,
		insertResult.error,
		"create field definition",
	);

	return mapFieldDefinitionRow(row);
};

/**
 * Updates a field definition in a workspace.
 */
export const updateFieldDefinition = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	fieldId: string,
	updates: {
		name?: string;
		field_type?: ContactFieldType;
		options?: { choices?: string[] };
		is_required?: boolean;
		sort_order?: number;
	},
): Promise<ContactFieldDefinition> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const updateResult = await (admin as any)
		.from("contact_field_definitions")
		.update(updates)
		.eq("id", fieldId)
		.eq("workspace_id", workspaceId)
		.select(
			"id, workspace_id, name, field_type, options, is_required, sort_order, created_at",
		)
		.single();

	const row = expectData(
		updateResult.data as Record<string, unknown> | null,
		updateResult.error,
		"update field definition",
	);

	return mapFieldDefinitionRow(row);
};

/**
 * Deletes a field definition from a workspace.
 */
export const deleteFieldDefinition = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	fieldId: string,
): Promise<void> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("contact_field_definitions")
		.delete()
		.eq("id", fieldId)
		.eq("workspace_id", workspaceId);

	if (result.error) {
		throw new Error(`delete field definition: ${result.error.message}`);
	}
};

/**
 * Sets a single custom field value on a contact's custom_fields jsonb.
 * This merges the new field into the existing custom_fields object.
 */
export const setContactCustomField = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactId: string,
	fieldName: string,
	value: string | number | null,
): Promise<void> => {
	// Verify contact belongs to workspace and get current custom_fields
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const contactResult = await (admin as any)
		.from("contacts")
		.select("id, custom_fields")
		.eq("id", contactId)
		.eq("workspace_id", workspaceId)
		.single();

	if (contactResult.error || !contactResult.data) {
		throw new Error("contact not found in workspace");
	}

	const existingFields = (contactResult.data.custom_fields ?? {}) as Record<
		string,
		unknown
	>;
	const updatedFields = { ...existingFields, [fieldName]: value };

	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const updateResult = await (admin as any)
		.from("contacts")
		.update({ custom_fields: updatedFields })
		.eq("id", contactId)
		.eq("workspace_id", workspaceId);

	if (updateResult.error) {
		throw new Error(`set contact custom field: ${updateResult.error.message}`);
	}
};

/**
 * Gets all custom field values for a contact.
 * Returns an object mapping field names to their values.
 */
export const getContactCustomFields = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactId: string,
): Promise<Record<string, unknown>> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const contactResult = await (admin as any)
		.from("contacts")
		.select("id, custom_fields")
		.eq("id", contactId)
		.eq("workspace_id", workspaceId)
		.single();

	if (contactResult.error || !contactResult.data) {
		throw new Error("contact not found in workspace");
	}

	return (contactResult.data.custom_fields ?? {}) as Record<string, unknown>;
};
