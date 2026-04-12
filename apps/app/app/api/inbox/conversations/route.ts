import { auth } from "@repo/auth/server";
import {
	getWorkspaceContext,
	listConversations,
	resolveOperatorWorkspaceAccess,
} from "@repo/database";
import { NextResponse } from "next/server";

const MAX_INBOX_PAGE_SIZE = 200;
const MAX_ID_FILTERS = 100;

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

const resolveInboxAccess = async () => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const [access, workspaceContext] = await Promise.all([
		resolveOperatorWorkspaceAccess({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		}),
		getWorkspaceContext(),
	]);

	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}

	if (access.workspace.id !== workspaceContext.id) {
		throw new Error("forbidden");
	}
};

export const GET = async (request: Request) => {
	try {
		await resolveInboxAccess();
		const url = new URL(request.url);
		const limit = parseBoundedInteger(url.searchParams.get("limit"), {
			fallback: 50,
			min: 1,
			max: MAX_INBOX_PAGE_SIZE,
		});
		const offset = parseBoundedInteger(url.searchParams.get("offset"), {
			fallback: 0,
			min: 0,
			max: Number.MAX_SAFE_INTEGER,
		});
		const ids = parseConversationIds(url.searchParams.get("ids"));

		const conversations = await listConversations(limit, offset);
		if (ids.length === 0) {
			return NextResponse.json({ conversations });
		}

		const idSet = new Set(ids);
		return NextResponse.json({
			conversations: conversations.filter((conversation) =>
				idSet.has(conversation.id),
			),
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof Error && error.message === "invalid_ids") {
			return NextResponse.json({ error: "invalid_ids" }, { status: 400 });
		}
		return NextResponse.json(
			{ error: "inbox_conversations_failed" },
			{ status: 500 },
		);
	}
};
