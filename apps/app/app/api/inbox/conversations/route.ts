import {
	getConversationById,
	listConversationEnvelopesByIds,
	listConversationsKeyset,
	markConversationRead,
	startConversationForContact,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withConversationContactDisplayMedia } from "@/lib/contact-display";
import { stripClientContextUnlessEnabled } from "@/lib/gb-travio-client-context";
import {
	getRequestAuth,
	getRequestOperatorAccess,
	withInboxServerTiming,
} from "@/lib/request-scope";

const MAX_INBOX_PAGE_SIZE = 500;
const MAX_ID_FILTERS = 100;
const MAX_FILTER_VALUES = 50;

const startConversationSchema = z.object({
	contactId: z.string().min(1).max(128),
	channelId: z.string().min(1).max(128).optional(),
});

const parseBoundedInteger = (
	value: string | null,
	defaults: {
		readonly fallback: number;
		readonly min: number;
		readonly max: number;
	},
) => {
	const parsed = Number.parseInt(value ?? "", 10);
	if (!Number.isFinite(parsed)) {
		return defaults.fallback;
	}
	return Math.min(Math.max(parsed, defaults.min), defaults.max);
};

const parseConversationIds = (raw: string | null): string[] => {
	if (!raw) {
		return [];
	}

	const ids = raw
		.split(",")
		.map((value) => value.trim())
		.filter(Boolean);

	if (ids.length > MAX_ID_FILTERS) {
		throw new Error("invalid_ids");
	}

	const uniqueIds = Array.from(new Set(ids));
	if (uniqueIds.some((id) => id.length > 128)) {
		throw new Error("invalid_ids");
	}

	return uniqueIds;
};

const parseRepeatedStrings = (
	params: URLSearchParams,
	keys: readonly string[],
) => {
	const rawValues = keys
		.flatMap((key) => params.getAll(key))
		.flatMap((value) => value.split(","))
		.map((value) => value.trim())
		.filter((value) => value.length > 0);
	if (
		rawValues.length > MAX_FILTER_VALUES ||
		rawValues.some((value) => value.length > 128)
	) {
		throw new Error("invalid_filters");
	}
	return Array.from(new Set(rawValues));
};

const resolveInboxAccess = async (request: Request) => {
	const authState = await getRequestAuth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await getRequestOperatorAccess({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		request,
	});

	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}

	return { workspaceId: access.workspace.id };
};

const inboxErrorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (error instanceof Error && error.message === "invalid_ids") {
		return NextResponse.json({ error: "invalid_ids" }, { status: 400 });
	}
	if (error instanceof Error && error.message === "invalid_filters") {
		return NextResponse.json({ error: "invalid_filters" }, { status: 400 });
	}
	if (error instanceof Error && error.message === "contact_not_found") {
		return NextResponse.json({ error: "contact_not_found" }, { status: 404 });
	}
	if (error instanceof Error && error.message === "channel_not_found") {
		return NextResponse.json({ error: "channel_not_found" }, { status: 409 });
	}
	if (error instanceof z.ZodError) {
		return NextResponse.json(
			{ error: "validation_error", issues: error.issues },
			{ status: 400 },
		);
	}
	captureException(error);
	return NextResponse.json(
		{ error: "inbox_conversations_failed" },
		{ status: 500 },
	);
};

const listInboxConversations = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess(request);
		const url = new URL(request.url);
		const limit = parseBoundedInteger(url.searchParams.get("limit"), {
			fallback: 50,
			min: 1,
			max: MAX_INBOX_PAGE_SIZE,
		});
		const ids = parseConversationIds(url.searchParams.get("ids"));
		const envelopeOnly = url.searchParams.get("envelopeOnly") === "1";
		const markReadId = url.searchParams.get("markReadId")?.trim();
		const includeArchived = url.searchParams.get("includeArchived") === "1";
		const archivedOnly = url.searchParams.get("archivedOnly") === "1";
		const groupsOnly = url.searchParams.get("groupsOnly") === "1";
		const labelIds = parseRepeatedStrings(url.searchParams, [
			"labelId",
			"labelIds",
		]);
		const labelNames = parseRepeatedStrings(url.searchParams, [
			"label",
			"labels",
		]);
		const assigneeIds = parseRepeatedStrings(url.searchParams, [
			"assigneeId",
			"assigneeIds",
			"userId",
			"userIds",
		]);
		// Keyset cursor: both halves of the (last_message_at, id) cursor must be
		// present together. A list request opts into keyset paging by sending a
		// cursor or `useKeyset=1`; we always return `nextCursor` on list responses
		// so the client can page without the old offset window (which skipped/
		// duplicated rows whenever realtime reordered the list).
		const cursorLastMessageAt = url.searchParams
			.get("cursorLastMessageAt")
			?.trim();
		const cursorId = url.searchParams.get("cursorId")?.trim();
		// v0.18.205: `cursorTier` names the order a cursor belongs to: "main" /
		// "unsorted" are the two tiers of the INBOX_SORT_KEY=inbox_sort_at order
		// ("unsorted": conversations without inbox activity yet, listed after
		// all others). Absent or unknown = the recency order. The server hands
		// tagged cursors out in `nextCursor` and restarts the list when a
		// cursor's order does not match the one it serves.
		const rawCursorTier = url.searchParams.get("cursorTier")?.trim();
		const cursorTier: "main" | "unsorted" | null =
			rawCursorTier === "main"
				? "main"
				: rawCursorTier === "unsorted"
					? "unsorted"
					: null;
		const cursor =
			cursorLastMessageAt && cursorId
				? {
						lastMessageAt: cursorLastMessageAt,
						id: cursorId,
						...(cursorTier ? { tier: cursorTier } : {}),
					}
				: null;

		if (ids.length === 0) {
			const hasLabelFilter = labelIds.length > 0 || labelNames.length > 0;
			const hasAssigneeFilter = assigneeIds.length > 0;
			const { conversations, nextCursor } = await listConversationsKeyset(
				workspaceId,
				{
					limit,
					cursor,
					includeArchived,
					archivedOnly,
					...(groupsOnly ? { groupsOnly } : {}),
					...(hasLabelFilter ? { labelIds, labelNames } : {}),
					...(hasAssigneeFilter ? { assigneeIds } : {}),
				},
			);
			// BORD-1128: contact avatars as authorized /api/media paths.
			return NextResponse.json({
				conversations: conversations.map((conversation) =>
					withConversationContactDisplayMedia(conversation),
				),
				nextCursor,
			});
		}

		if (envelopeOnly) {
			// One `.in("id")` read and one batch hydration for all ids, with the
			// list's one-message preview (was one full-thread hydration per id).
			const envelopes = await listConversationEnvelopesByIds(workspaceId, ids, {
				markReadId,
			});
			return NextResponse.json({
				conversations: envelopes.map((conversation) => ({
					...withConversationContactDisplayMedia(conversation),
					// SECURITY: envelope refreshes are metadata-only and must not
					// carry GB/Travio customer context or workspace-defined contact
					// attributes. The selected-conversation detail route owns those
					// sensitive hydration paths.
					clientContext: undefined,
					contactContextRows: undefined,
					messages: conversation.messages.slice(-1),
				})),
			});
		}

		const requestedConversations = await Promise.all(
			ids.map(async (conversationId) => {
				if (conversationId === markReadId) {
					return markConversationRead(conversationId, workspaceId);
				}
				return getConversationById(conversationId, workspaceId);
			}),
		);

		const filteredConversations = requestedConversations.filter(
			(conversation) => conversation !== null,
		);

		return NextResponse.json({
			conversations: filteredConversations.map((conversation) =>
				withConversationContactDisplayMedia(
					stripClientContextUnlessEnabled(conversation, workspaceId),
				),
			),
		});
	} catch (error) {
		return inboxErrorResponse(error);
	}
};

const startInboxConversation = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess(request);
		const payload = startConversationSchema.parse(
			await request.json().catch(() => ({})),
		);
		const result = await startConversationForContact(
			workspaceId,
			payload.contactId,
			payload.channelId,
		);
		return NextResponse.json(
			{
				...result,
				conversation: withConversationContactDisplayMedia(result.conversation),
			},
			{
				status: result.mode === "created" ? 201 : 200,
			},
		);
	} catch (error) {
		return inboxErrorResponse(error);
	}
};

export const GET = withInboxServerTiming(
	"inbox.conversations.list",
	listInboxConversations,
);

export const POST = withInboxServerTiming(
	"inbox.conversations.start",
	startInboxConversation,
);
