import { updateWorkspaceProfile } from "@repo/database";
import { NextResponse } from "next/server";
import { workspaceProfileSchema } from "@/lib/settings-schemas";

export const POST = async (request: Request) => {
	try {
		const payload = workspaceProfileSchema.parse(await request.json());
		const overview = await updateWorkspaceProfile(payload);

		return NextResponse.json({ overview });
	} catch (error) {
		return NextResponse.json(
			{
				error:
					error instanceof Error ? error.message : "workspace_update_failed",
			},
			{ status: 400 },
		);
	}
};
