import { updateWorkspaceSecrets } from "@repo/database";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";
import { workspaceSecretUpdateSchema } from "@/lib/settings-schemas";

export const POST = async (request: Request) => {
	try {
		const { userId } = await requireSettingsAccess();
		const payload = workspaceSecretUpdateSchema.parse(await request.json());
		const overview = await updateWorkspaceSecrets({
			actorUserId: userId,
			secrets: payload.secrets,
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
				error: error instanceof Error ? error.message : "secret_update_failed",
			},
			{ status: 400 },
		);
	}
};
