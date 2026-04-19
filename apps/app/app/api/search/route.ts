import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	searchMessages,
	searchConversations,
} from "@repo/database";
import type {
	MessageSearchResult,
	ConversationSearchResult,
} from "@repo/database";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const MAX_SEARCH_LIMIT = 100;

const parseBoundedInteger = (
	value: string | null,
	fallback: number,
	min: number,
	max: number,
): number => {
	const parsed = Number.parseInt(value ?? "", 10);
	if (!Number.isFinite(parsed)) {
		return fallback;
	}
	return Math.min(Math.max(parsed, min), max);
};

const resolveSearchAccess = async (request: Request) => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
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

export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await resolveSearchAccess(request);
		const url = new URL(request.url);

		const query = url.searchParams.get("q") ?? "";
		const type = url.searchParams.get("type") ?? "messages";
		const limit = parseBoundedInteger(
			url.searchParams.get("limit"),
			20,
			1,
			MAX_SEARCH_LIMIT,
		);
		const offset = parseBoundedInteger(
			url.searchParams.get("offset"),
			0,
			0,
			Number.MAX_SAFE_INTEGER,
		);
		const conversationId = url.searchParams.get("conversationId") ?? undefined;
		const startDate = url.searchParams.get("startDate") ?? undefined;
		const endDate = url.searchParams.get("endDate") ?? undefined;

		if (!query.trim()) {
			return NextResponse.json({ results: [], total: 0 });
		}

		const admin = createAdminClient();
		const searchOptions = {
			limit,
			offset,
			conversationId,
			startDate,
			endDate,
		};

		if (type === "conversations") {
			const { results, total } = await searchConversations(
				admin,
				workspaceId,
				query,
				searchOptions,
			);
			return NextResponse.json({ results, total });
		}

		const { results, total } = await searchMessages(
			admin,
			workspaceId,
			query,
			searchOptions,
		);
		return NextResponse.json({ results, total });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{ error: "search_failed" },
			{ status: 500 },
		);
	}
};
