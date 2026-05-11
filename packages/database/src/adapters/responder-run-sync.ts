import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

export const syncResponderRunFromDraftReviewInSupabase = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly draftId: string },
): Promise<void> => {
	// biome-ignore lint/suspicious/noExplicitAny: responder_runs/message_drafts metadata columns pending generated types refresh.
	const draftResult = await (admin as any)
		.from("message_drafts")
		.select(
			"id, workspace_id, status, reviewed_by, accepted_by, accepted_at, rejected_at, rejected_reason, metadata",
		)
		.eq("id", input.draftId)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();
	if (draftResult.error) {
		throw new Error(
			`responder run sync: load draft: ${draftResult.error.message}`,
		);
	}
	const draft = draftResult.data as {
		id: string;
		workspace_id: string;
		status: string;
		reviewed_by?: string | null;
		accepted_by?: string | null;
		accepted_at?: string | null;
		rejected_at?: string | null;
		rejected_reason?: string | null;
		metadata?: Record<string, unknown> | null;
	} | null;
	if (!draft) return;
	const metadata = draft.metadata ?? {};
	const acceptedMessageId =
		typeof metadata.acceptedMessageId === "string"
			? metadata.acceptedMessageId
			: null;
	const reviewOutcome =
		draft.status === "accepted"
			? "accepted"
			: draft.status === "rejected"
				? "rejected"
				: draft.status === "expired"
					? "expired"
					: null;
	if (!reviewOutcome) return;
	// biome-ignore lint/suspicious/noExplicitAny: responder_runs pending generated types refresh.
	const updateResult = await (admin as any)
		.from("responder_runs")
		.update({
			review_outcome: reviewOutcome,
			reviewed_by: draft.reviewed_by ?? draft.accepted_by ?? null,
			reviewed_at: draft.accepted_at ?? draft.rejected_at ?? null,
			accepted_at: draft.status === "accepted" ? draft.accepted_at : null,
			rejected_reason:
				draft.status === "rejected" ? draft.rejected_reason : null,
			outbound_message_id: acceptedMessageId,
			metadata: {
				draftStatus: draft.status,
				draftReviewedAt: draft.accepted_at ?? draft.rejected_at ?? null,
			},
		})
		.eq("workspace_id", input.workspaceId)
		.eq("draft_id", input.draftId);
	if (updateResult.error) {
		throw new Error(
			`responder run sync: update review outcome: ${updateResult.error.message}`,
		);
	}
};
