import { validateWorkspaceSecrets } from "@repo/database";
import { NextResponse } from "next/server";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

export const POST = async () => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const overview = await validateWorkspaceSecrets(workspaceId);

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
					error instanceof Error ? error.message : "secret_validation_failed",
			},
			{ status: 400 },
		);
	}
};
