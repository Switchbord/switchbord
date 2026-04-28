import { updateWorkspaceProfile } from "@repo/database";
import { NextResponse } from "next/server";
import { requireWorkspaceSettingsAccess } from "@/lib/settings-auth";
import { workspaceProfileSchema } from "@/lib/settings-schemas";

export const POST = async (request: Request) => {
	try {
		const session = await requireWorkspaceSettingsAccess();
		const payload = workspaceProfileSchema.parse(await request.json());
		const overview = await updateWorkspaceProfile({
			...payload,
			workspaceId: session.workspaceId,
		});

		return NextResponse.json({ overview });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		if (error instanceof Error && error.message === "workspace_slug_taken") {
			return NextResponse.json(
				{ error: "workspace_slug_taken" },
				{ status: 409 },
			);
		}

		return NextResponse.json(
			{
				error: "workspace_update_failed",
			},
			{ status: 400 },
		);
	}
};
