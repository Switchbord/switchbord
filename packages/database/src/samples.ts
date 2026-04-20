import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../types";

// ---------------------------------------------------------------------------
// Seed fixture for the sample 'order_update' template (BORD-268)
// ---------------------------------------------------------------------------

export const SAMPLE_TEMPLATE = {
	name: "order_update",
	display_name: "Order Update",
	category: "UTILITY" as const,
	language: "en_US",
	components: [
		{
			type: "HEADER",
			format: "TEXT",
			text: "Order {{1}} Update",
			example: { header_text: ["#12345"] },
		},
		{
			type: "BODY",
			text: "Hi {{1}}, your order {{2}} is now {{3}}. Expected delivery: {{4}}.",
			example: { body_text: [["Alex", "#12345", "shipped", "tomorrow"]] },
		},
		{
			type: "FOOTER",
			text: "Reply STOP to opt out",
		},
	],
	variables: ["customer_name", "order_id", "status", "delivery_date"],
};

/**
 * Idempotently insert the sample template into Supabase.
 * Only seeds if the workspace currently has zero templates.
 */
export const insertSampleTemplateInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<void> => {
	// Check if workspace already has any templates
	const { count } = await admin
		.from("templates")
		.select("id", { count: "exact", head: true })
		.eq("workspace_id", workspaceId);

	if ((count ?? 0) > 0) {
		// idempotent — only seed if empty
		return;
	}

	const now = new Date().toISOString();

	// biome-ignore lint/suspicious/noExplicitAny: tables not yet in generated Database type
	await (admin as SupabaseClient<any>).from("templates").insert({
		workspace_id: workspaceId,
		name: SAMPLE_TEMPLATE.name,
		locale: SAMPLE_TEMPLATE.language,
		category: SAMPLE_TEMPLATE.category.toLowerCase() as
			| "marketing"
			| "utility"
			| "authentication",
		status: "draft" as const,
		preview: `Hi [customer_name], your order [order_id] is now [status]. Expected delivery: [delivery_date].`,
		components: SAMPLE_TEMPLATE.components,
		variables: SAMPLE_TEMPLATE.variables,
		last_synced_at: now,
		created_at: now,
		updated_at: now,
	});
};
