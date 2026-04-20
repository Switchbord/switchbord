import { acceptWorkspaceInviteByTokenRaw } from "@repo/database";
import { auth } from "@repo/auth/server";
import { NextResponse } from "next/server";

/**
 * POST /api/workspace/members/accept
 *
 * Accept a workspace invite by token (invite ID).
 * Requires the user to be authenticated. The user's email must match
 * the invite email.
 */
export const POST = async (request: Request) => {
	try {
		const authState = await auth();

		if (!authState.userId) {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		const body = (await request.json()) as { token?: string };
		const token = body.token;

		if (!token || typeof token !== "string") {
			return NextResponse.json(
				{ error: "token_required" },
				{ status: 400 },
			);
		}

		const email = authState.user?.email;

		if (!email) {
			return NextResponse.json(
				{ error: "email_required" },
				{ status: 400 },
			);
		}

		const acceptedRole = await acceptWorkspaceInviteByTokenRaw({
			token,
			userId: authState.userId,
			email,
		});

		if (!acceptedRole) {
			return NextResponse.json(
				{ error: "invite_invalid_or_expired" },
				{ status: 404 },
			);
		}

		return NextResponse.json({ role: acceptedRole });
	} catch (error) {
		if (
			error instanceof Error &&
			error.message === "invite_email_mismatch"
		) {
			return NextResponse.json(
				{ error: "invite_email_mismatch" },
				{ status: 403 },
			);
		}

		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "invite_accept_failed",
			},
			{ status: 400 },
		);
	}
};
