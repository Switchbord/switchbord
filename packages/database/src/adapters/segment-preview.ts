import type { SupabaseClient } from "@supabase/supabase-js";
import type { SegmentDefinition } from "@repo/domain";
import type { Database } from "../../types";

import { buildSegmentQuery } from "./segment-builder";
import { resolveWorkspaceContext } from "./workspaces";

// ─── BORD-206: Segment Preview Adapter ───

/** Result row for a preview contact. */
export interface PreviewContact {
	readonly id: string;
	readonly name: string;
	readonly phone: string;
}

/**
 * getSegmentPreviewCount — returns the count of contacts matching the
 * given segment definition within the specified workspace.
 *
 * The `segmentId` parameter is reserved for future use with persisted
 * segments; for now the caller provides the SegmentDefinition directly
 * via the `segment` parameter.
 */
export const getSegmentPreviewCount = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	segment: SegmentDefinition,
): Promise<number> => {
	const contacts = await buildSegmentQuery(admin, workspaceId, segment);
	return contacts.length;
};

/**
 * getSegmentPreviewContacts — returns the first N contacts matching the
 * given segment definition for preview purposes.
 *
 * @param limit — maximum number of contacts to return (default 5)
 */
export const getSegmentPreviewContacts = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	segment: SegmentDefinition,
	limit = 5,
): Promise<PreviewContact[]> => {
	const contacts = await buildSegmentQuery(admin, workspaceId, segment);

	return contacts.slice(0, limit).map((c) => ({
		id: c.id,
		name: c.name ?? "Unknown",
		phone: c.phone_e164,
	}));
};

/**
 * getSegmentPreview — convenience wrapper that returns both the total
 * count and sample contacts in a single call.
 */
export const getSegmentPreview = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	segment: SegmentDefinition,
	limit = 5,
): Promise<{ count: number; contacts: PreviewContact[] }> => {
	const contacts = await buildSegmentQuery(admin, workspaceId, segment);

	return {
		count: contacts.length,
		contacts: contacts.slice(0, limit).map((c) => ({
			id: c.id,
			name: c.name ?? "Unknown",
			phone: c.phone_e164,
		})),
	};
};
