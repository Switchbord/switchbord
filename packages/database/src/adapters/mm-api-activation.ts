import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

/**
 * Marketing Messages API (MM API) activation for one workspace's channels on
 * one WABA. Two writers share it: the `account_update` MM_LITE_TERMS_SIGNED
 * webhook and the Settings "Refresh from Meta" reconcile (Graph reports
 * `marketing_messages_onboarding_status = ONBOARDED`).
 *
 * Always scoped by workspace AND provider AND WABA: a WABA id taken from a
 * payload or a request must never flip another workspace's channels.
 * Returns how many channels were updated; throws on a failed write so callers
 * can report it instead of silently leaving MM API off.
 */
export const markWabaMmApiOnboarded = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly wabaId: string },
): Promise<number> => {
	if (!input.workspaceId || !/^\d+$/.test(input.wabaId)) {
		throw new Error("mm_api_activation_invalid_input");
	}
	// biome-ignore lint/suspicious/noExplicitAny: mm_api_* not yet in generated types
	const result = await (admin as any)
		.from("channels")
		.update({
			mm_api_enabled: true,
			mm_api_tos_signed: true,
			mm_api_tos_signed_at: new Date().toISOString(),
		})
		.eq("workspace_id", input.workspaceId)
		.eq("provider", "meta_whatsapp_cloud")
		.eq("waba_id", input.wabaId)
		.select("id");
	if (result.error) {
		throw new Error(
			`mm_api_activation_failed: ${result.error.message ?? "update failed"}`,
		);
	}
	return Array.isArray(result.data) ? result.data.length : 0;
};

/** Legacy AD_ACCOUNT_LINKED: same scoping rules as {@link markWabaMmApiOnboarded}. */
export const linkWabaMmAdAccount = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly wabaId: string;
		readonly adAccountId: string;
	},
): Promise<number> => {
	if (
		!input.workspaceId ||
		!/^\d+$/.test(input.wabaId) ||
		!/^(act_)?\d+$/.test(input.adAccountId)
	) {
		throw new Error("mm_ad_account_link_invalid_input");
	}
	// biome-ignore lint/suspicious/noExplicitAny: mm_ad_account_id not yet in generated types
	const result = await (admin as any)
		.from("channels")
		.update({ mm_ad_account_id: input.adAccountId })
		.eq("workspace_id", input.workspaceId)
		.eq("provider", "meta_whatsapp_cloud")
		.eq("waba_id", input.wabaId)
		.select("id");
	if (result.error) {
		throw new Error(
			`mm_ad_account_link_failed: ${result.error.message ?? "update failed"}`,
		);
	}
	return Array.isArray(result.data) ? result.data.length : 0;
};
