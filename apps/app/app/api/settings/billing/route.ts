import { getSettingsOverview, updateBillingSettings } from "@repo/database";
import { NextResponse } from "next/server";
import { requireBillingAccess } from "@/lib/settings-auth";
import { billingSettingsSchema } from "@/lib/settings-schemas";

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireBillingAccess();
		const payload = billingSettingsSchema.parse(await request.json());
		const currentOverview = await getSettingsOverview(workspaceId);
		const overview = await updateBillingSettings({
			...currentOverview.billing,
			...payload,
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
				error: error instanceof Error ? error.message : "billing_update_failed",
			},
			{ status: 400 },
		);
	}
};
