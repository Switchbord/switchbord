import { auth } from "@repo/auth/server";
import { getUserWorkspaces } from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
	clearCurrentWorkspaceCookie,
	setCurrentWorkspaceCookie,
} from "@/lib/workspace-cookie";

const switchWorkspaceSchema = z.object({
	workspaceId: z.uuid(),
});

export const POST = async (request: Request) => {
	try {
		const authState = await auth();
		if (!authState.userId) {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		const payload = switchWorkspaceSchema.parse(await request.json());
		const memberships = await getUserWorkspaces(authState.userId);
		const membership = memberships.find(
			(item) => item.workspace.id === payload.workspaceId,
		);

		if (!membership) {
			const forbiddenResponse = NextResponse.json(
				{ error: "forbidden" },
				{ status: 403 },
			);
			clearCurrentWorkspaceCookie(forbiddenResponse);
			return forbiddenResponse;
		}

		const response = NextResponse.json({
			workspace: membership.workspace,
			switched: true,
		});
		setCurrentWorkspaceCookie(response, payload.workspaceId);
		return response;
	} catch (error) {
		if (error instanceof z.ZodError) {
			return NextResponse.json(
				{ error: "invalid_payload", issues: error.flatten() },
				{ status: 400 },
			);
		}

		return NextResponse.json(
			{
				error:
					error instanceof Error ? error.message : "workspace_switch_failed",
			},
			{ status: 400 },
		);
	}
};
