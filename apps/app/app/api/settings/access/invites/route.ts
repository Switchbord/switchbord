import { createWorkspaceInvite } from "@repo/database";
import { createLogger } from "@repo/observability/log";
import { validateEmailDryRun } from "@repo/security";
import { NextResponse } from "next/server";
import { requireAccessManagementAccess } from "@/lib/settings-auth";
import { workspaceInviteCreateSchema } from "@/lib/settings-schemas";

// BORD-756: this route's only log call is Arcjet security telemetry, which
// was previously emitted under the (then hardcoded) "security" service tag.
// Keep it tagged "security" explicitly so dashboards/filters keep working.
const log = createLogger("security");

export const POST = async (request: Request) => {
	try {
		const { userId, workspaceId } = await requireAccessManagementAccess();
		const payload = workspaceInviteCreateSchema.parse(await request.json());

		// BORD-588: Run Arcjet validateEmail in DRY_RUN mode to gather
		// baseline telemetry on disposable / invalid / no-MX-record
		// addresses before deciding whether to promote to LIVE enforcement.
		// Wrapped in try/catch as belt-and-suspenders: DRY_RUN is strictly
		// telemetry and MUST NEVER affect the invite happy path.
		try {
			await validateEmailDryRun(request, payload.email);
		} catch (validateEmailError) {
			log.warn("arcjet.validateEmail.dryRun.error", {
				error:
					validateEmailError instanceof Error
						? validateEmailError.message
						: String(validateEmailError),
			});
		}

		const overview = await createWorkspaceInvite({
			actorUserId: userId,
			email: payload.email,
			role: payload.role,
			expiresInDays: payload.expiresInDays,
			workspaceId,
		});

		return NextResponse.json({ overview });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "workspace_invite_create_failed",
			},
			{ status: 400 },
		);
	}
};
