import { updateDeveloperIntegrations } from "@repo/database";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";
import { developerIntegrationsSchema } from "@/lib/settings-schemas";

export const POST = async (request: Request) => {
	try {
		await requireSettingsAccess();
		const payload = developerIntegrationsSchema.parse(await request.json());
		const overview = await updateDeveloperIntegrations(payload.integrations);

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
						: "developer_integrations_update_failed",
			},
			{ status: 400 },
		);
	}
};
