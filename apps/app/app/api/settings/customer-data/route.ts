import { updateCustomerDataSettings } from "@repo/database";
import { NextResponse } from "next/server";
import { customerDataSettingsSchema } from "@/lib/settings-schemas";

export const POST = async (request: Request) => {
	try {
		const payload = customerDataSettingsSchema.parse(await request.json());
		const overview = await updateCustomerDataSettings(payload);

		return NextResponse.json({ overview });
	} catch (error) {
		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "customer_data_update_failed",
			},
			{ status: 400 },
		);
	}
};
