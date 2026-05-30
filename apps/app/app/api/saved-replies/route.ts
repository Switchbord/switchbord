import { auth } from "@repo/auth/server";
import {
	createWorkspaceSavedReply,
	deleteWorkspaceSavedReply,
	listSavedReplies,
	searchWorkspaceSavedReplies,
	updateWorkspaceSavedReply,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const resolveInboxAccess = async () => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}

	return { userId: authState.userId, workspaceId: access.workspace.id };
};

/**
 * GET — list or search saved replies
 * Query params: ?q= (optional search query)
 */
export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const url = new URL(request.url);
		const query = url.searchParams.get("q")?.trim();

		const replies = query
			? await searchWorkspaceSavedReplies(workspaceId, query)
			: await listSavedReplies(workspaceId);

		return NextResponse.json({ replies });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[saved-replies-list] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "saved_replies_list_failed" },
			{ status: 500 },
		);
	}
};

/**
 * POST — create a new saved reply
 * Body: { name: string, body: string, shortcut?: string }
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId, userId } = await resolveInboxAccess();
		const payload = (await request.json()) as {
			name?: string;
			body?: string;
			shortcut?: string;
		};

		if (
			!payload.name ||
			typeof payload.name !== "string" ||
			payload.name.trim().length === 0
		) {
			return NextResponse.json({ error: "name_required" }, { status: 400 });
		}

		if (
			!payload.body ||
			typeof payload.body !== "string" ||
			payload.body.trim().length === 0
		) {
			return NextResponse.json({ error: "body_required" }, { status: 400 });
		}

		if (payload.name.trim().length > 128) {
			return NextResponse.json({ error: "name_too_long" }, { status: 400 });
		}

		const shortcut =
			payload.shortcut &&
			typeof payload.shortcut === "string" &&
			payload.shortcut.trim().length > 0
				? payload.shortcut.trim()
				: undefined;

		const reply = await createWorkspaceSavedReply(
			workspaceId,
			payload.name.trim(),
			payload.body.trim(),
			shortcut,
			userId,
		);

		return NextResponse.json({ reply }, { status: 201 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (
			error instanceof Error &&
			(error.message.includes("unique") || error.message.includes("duplicate"))
		) {
			return NextResponse.json({ error: "shortcut_exists" }, { status: 409 });
		}
		console.error("[saved-replies-create] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "saved_reply_create_failed" },
			{ status: 500 },
		);
	}
};

/**
 * PATCH — update a saved reply
 * Body: { id: string, name?: string, body?: string, shortcut?: string | null }
 */
export const PATCH = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const payload = (await request.json()) as {
			id?: string;
			name?: string;
			body?: string;
			shortcut?: string | null;
		};

		if (
			!payload.id ||
			typeof payload.id !== "string" ||
			payload.id.trim().length === 0
		) {
			return NextResponse.json({ error: "id_required" }, { status: 400 });
		}

		const updates: { name?: string; body?: string; shortcut?: string | null } =
			{};

		if (payload.name !== undefined) {
			if (
				typeof payload.name !== "string" ||
				payload.name.trim().length === 0
			) {
				return NextResponse.json({ error: "name_required" }, { status: 400 });
			}
			updates.name = payload.name.trim();
		}

		if (payload.body !== undefined) {
			if (
				typeof payload.body !== "string" ||
				payload.body.trim().length === 0
			) {
				return NextResponse.json({ error: "body_required" }, { status: 400 });
			}
			updates.body = payload.body.trim();
		}

		if (payload.shortcut !== undefined) {
			updates.shortcut =
				typeof payload.shortcut === "string" &&
				payload.shortcut.trim().length > 0
					? payload.shortcut.trim()
					: null;
		}

		const reply = await updateWorkspaceSavedReply(
			workspaceId,
			payload.id.trim(),
			updates,
		);

		return NextResponse.json({ reply });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (
			error instanceof Error &&
			(error.message.includes("unique") || error.message.includes("duplicate"))
		) {
			return NextResponse.json({ error: "shortcut_exists" }, { status: 409 });
		}
		console.error("[saved-replies-update] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "saved_reply_update_failed" },
			{ status: 500 },
		);
	}
};

/**
 * DELETE — delete a saved reply
 * Body: { id: string }
 */
export const DELETE = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const payload = (await request.json()) as { id?: string };

		if (
			!payload.id ||
			typeof payload.id !== "string" ||
			payload.id.trim().length === 0
		) {
			return NextResponse.json({ error: "id_required" }, { status: 400 });
		}

		await deleteWorkspaceSavedReply(workspaceId, payload.id.trim());

		return NextResponse.json({ success: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[saved-replies-delete] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "saved_reply_delete_failed" },
			{ status: 500 },
		);
	}
};
