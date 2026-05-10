import { auth } from "@repo/auth/server";
import { acceptInviteByToken } from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";

const acceptInviteSchema = z.object({
	token: z.string().min(1),
});

/**
 * POST /api/workspace/members/accept
 *
 * Accept a workspace invite by token. The authenticated user's email must
 * match the invite email.
 */
export const POST = async (request: Request) => {
	try {
		const authState = await auth();
		if (!authState.userId) {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		const body = acceptInviteSchema.parse(await request.json());
		const email = authState.user?.email;

		if (!email) {
			return NextResponse.json({ error: "email_required" }, { status: 400 });
		}

		const acceptedRole = await acceptInviteByToken({
			token: body.token,
			userId: authState.userId,
			email,
			metadata: authState.user?.user_metadata as Record<string, unknown> | null,
		});

		if (!acceptedRole) {
			return NextResponse.json(
				{ error: "invite_invalid_or_expired" },
				{ status: 404 },
			);
		}

		return NextResponse.json({ role: acceptedRole });
	} catch (error) {
		if (error instanceof Error && error.message === "invite_email_mismatch") {
			return NextResponse.json(
				{ error: "invite_email_mismatch" },
				{ status: 403 },
			);
		}
		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "invite_accept_failed",
			},
			{ status: 400 },
		);
	}
};
