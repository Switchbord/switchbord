import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { getOrCreateConversationLabel } from "./conversation-labels";
import {
	type ConversationNoteWithAuthor,
	createConversationNote,
} from "./conversation-notes";
import { expectData, nowIso } from "./shared";

export const CONVERSATION_REVIEW_LABEL_NAME = "Review";
export const CONVERSATION_REVIEW_LABEL_COLOR = "#7c3aed";

export interface ConversationReviewRequest {
	id: string;
	workspace_id: string;
	conversation_id: string;
	assigned_by: string;
	assigned_at: string;
	closed_by: string | null;
	closed_at: string | null;
	note_id: string | null;
	created_at: string;
	updated_at: string | null;
}

const mapReviewRow = (
	row: Record<string, unknown>,
): ConversationReviewRequest => ({
	id: row.id as string,
	workspace_id: row.workspace_id as string,
	conversation_id: row.conversation_id as string,
	assigned_by: row.assigned_by as string,
	assigned_at: row.assigned_at as string,
	closed_by: (row.closed_by as string | null | undefined) ?? null,
	closed_at: (row.closed_at as string | null | undefined) ?? null,
	note_id: (row.note_id as string | null | undefined) ?? null,
	created_at: row.created_at as string,
	updated_at: (row.updated_at as string | null | undefined) ?? null,
});

const selectReviewColumns =
	"id, workspace_id, conversation_id, assigned_by, assigned_at, closed_by, closed_at, note_id, created_at, updated_at";

const assertConversationInWorkspace = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationId: string,
) => {
	const result = await admin
		.from("conversations")
		.select("id")
		.eq("workspace_id", workspaceId)
		.eq("id", conversationId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`verify conversation for review: ${result.error.message}`);
	}
	if (!result.data) {
		throw new Error("conversation not found in workspace");
	}
};

export const getActiveConversationReview = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationId: string,
): Promise<ConversationReviewRequest | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: conversation_review_requests generated types may lag migrations.
	const result = await (admin as any)
		.from("conversation_review_requests")
		.select(selectReviewColumns)
		.eq("workspace_id", workspaceId)
		.eq("conversation_id", conversationId)
		.is("closed_at", null)
		.order("assigned_at", { ascending: false })
		.maybeSingle();
	if (result.error) {
		throw new Error(`get active conversation review: ${result.error.message}`);
	}
	return result.data
		? mapReviewRow(result.data as Record<string, unknown>)
		: null;
};

export const fetchActiveReviewRequestsByConversationIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationIds: readonly string[],
): Promise<Map<string, ConversationReviewRequest>> => {
	const uniqueConversationIds = [...new Set(conversationIds.filter(Boolean))];
	const reviewsByConversation = new Map<string, ConversationReviewRequest>();
	if (uniqueConversationIds.length === 0) return reviewsByConversation;

	let result: { data?: unknown[] | null; error?: { message: string } | null };
	try {
		// biome-ignore lint/suspicious/noExplicitAny: conversation_review_requests generated types may lag migrations.
		result = await (admin as any)
			.from("conversation_review_requests")
			.select(selectReviewColumns)
			.eq("workspace_id", workspaceId)
			.is("closed_at", null)
			.in("conversation_id", uniqueConversationIds)
			.order("assigned_at", { ascending: false });
	} catch (error) {
		if (
			error instanceof Error &&
			error.message.includes("conversation_review_requests")
		) {
			return reviewsByConversation;
		}
		throw error;
	}
	if (result.error) {
		// Older deployments/tests may not have the review table yet; active review
		// metadata is additive and must not break base conversation hydration.
		if (String(result.error.message).includes("conversation_review_requests")) {
			return reviewsByConversation;
		}
		throw new Error(
			`fetch active conversation reviews: ${result.error.message}`,
		);
	}
	for (const row of (result.data ?? []) as Record<string, unknown>[]) {
		const review = mapReviewRow(row);
		if (!reviewsByConversation.has(review.conversation_id)) {
			reviewsByConversation.set(review.conversation_id, review);
		}
	}
	return reviewsByConversation;
};

export const getConversationReviewAssignedUserIds = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationId: string,
): Promise<string[]> => {
	const assignedUserIds = new Set<string>();
	// biome-ignore lint/suspicious/noExplicitAny: conversation_assignees generated types may lag migrations.
	const additiveResult = await (admin as any)
		.from("conversation_assignees")
		.select("user_id")
		.eq("workspace_id", workspaceId)
		.eq("conversation_id", conversationId);
	if (additiveResult.error) {
		throw new Error(`get review assignees: ${additiveResult.error.message}`);
	}
	for (const row of (additiveResult.data ?? []) as Array<{
		user_id?: unknown;
	}>) {
		if (typeof row.user_id === "string") assignedUserIds.add(row.user_id);
	}

	const legacyResult = await admin
		.from("conversations")
		.select("assignee_user_id")
		.eq("workspace_id", workspaceId)
		.eq("id", conversationId)
		.maybeSingle();
	if (legacyResult.error) {
		throw new Error(
			`get review legacy assignee: ${legacyResult.error.message}`,
		);
	}
	if (typeof legacyResult.data?.assignee_user_id === "string") {
		assignedUserIds.add(legacyResult.data.assignee_user_id);
	}
	return [...assignedUserIds];
};

export const requestConversationReview = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationId: string,
	assignedBy: string,
): Promise<ConversationReviewRequest> => {
	await assertConversationInWorkspace(admin, workspaceId, conversationId);
	const label = await getOrCreateConversationLabel(
		admin,
		workspaceId,
		CONVERSATION_REVIEW_LABEL_NAME,
		CONVERSATION_REVIEW_LABEL_COLOR,
	);
	// Keep the Review tag forever unless an operator explicitly removes it from
	// the label picker. Closing review only closes the active request/highlight.
	// biome-ignore lint/suspicious/noExplicitAny: conversation_label_links generated types may lag migrations.
	const linkResult = await (admin as any)
		.from("conversation_label_links")
		.upsert(
			{ conversation_id: conversationId, label_id: label.id },
			{ onConflict: "conversation_id,label_id" },
		);
	if (linkResult.error) {
		throw new Error(`link review label: ${linkResult.error.message}`);
	}

	const existing = await getActiveConversationReview(
		admin,
		workspaceId,
		conversationId,
	);
	if (existing) return existing;

	// biome-ignore lint/suspicious/noExplicitAny: conversation_review_requests generated types may lag migrations.
	const insertResult = await (admin as any)
		.from("conversation_review_requests")
		.insert({
			workspace_id: workspaceId,
			conversation_id: conversationId,
			assigned_by: assignedBy,
			assigned_at: nowIso(),
		})
		.select(selectReviewColumns)
		.single();
	if (insertResult.error) {
		const raced = await getActiveConversationReview(
			admin,
			workspaceId,
			conversationId,
		);
		if (raced) return raced;
		throw new Error(
			`request conversation review: ${insertResult.error.message}`,
		);
	}
	return mapReviewRow(
		expectData(
			insertResult.data as Record<string, unknown> | null,
			insertResult.error,
			"request conversation review",
		),
	);
};

export const closeConversationReview = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationId: string,
	closedBy: string,
	noteBody: string,
	assignedUserIds?: readonly string[],
): Promise<{
	review: ConversationReviewRequest;
	note: ConversationNoteWithAuthor;
}> => {
	await assertConversationInWorkspace(admin, workspaceId, conversationId);
	const assigneeIds =
		assignedUserIds ??
		(await getConversationReviewAssignedUserIds(
			admin,
			workspaceId,
			conversationId,
		));
	if (!assigneeIds.includes(closedBy)) {
		throw new Error("review closer must be assigned to conversation");
	}

	const activeReview = await getActiveConversationReview(
		admin,
		workspaceId,
		conversationId,
	);
	if (!activeReview) {
		throw new Error("active review not found");
	}

	const trimmedBody = noteBody.trim();
	if (!trimmedBody) {
		throw new Error("review note required");
	}

	const note = await createConversationNote(
		admin,
		workspaceId,
		conversationId,
		closedBy,
		trimmedBody,
	);
	const closedAt = nowIso();
	// biome-ignore lint/suspicious/noExplicitAny: conversation_review_requests generated types may lag migrations.
	const updateResult = await (admin as any)
		.from("conversation_review_requests")
		.update({
			closed_by: closedBy,
			closed_at: closedAt,
			note_id: note.id,
			updated_at: closedAt,
		})
		.eq("id", activeReview.id)
		.eq("workspace_id", workspaceId)
		.is("closed_at", null)
		.select(selectReviewColumns)
		.single();
	if (updateResult.error) {
		throw new Error(`close conversation review: ${updateResult.error.message}`);
	}
	return {
		review: mapReviewRow(
			expectData(
				updateResult.data as Record<string, unknown> | null,
				updateResult.error,
				"close conversation review",
			),
		),
		note,
	};
};
