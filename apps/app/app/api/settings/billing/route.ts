import { updateBillingSettings } from "@repo/database";
import { NextResponse } from "next/server";
import { billingSettingsSchema } from "@/lib/settings-schemas";

export const POST = async (request: Request) => {
	try {
		const payload = billingSettingsSchema.parse(await request.json());
		const overview = await updateBillingSettings(payload);

		return NextResponse.json({ overview });
	} catch (error) {
		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "billing_update_failed",
			},
			{ status: 400 },
		);
	}
};
