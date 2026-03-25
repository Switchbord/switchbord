import { updateDeveloperIntegrations } from "@repo/database";
import { NextResponse } from "next/server";
import { developerIntegrationsSchema } from "@/lib/settings-schemas";

export const POST = async (request: Request) => {
	try {
		const payload = developerIntegrationsSchema.parse(await request.json());
		const overview = await updateDeveloperIntegrations(payload.integrations);

		return NextResponse.json({ overview });
	} catch (error) {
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
