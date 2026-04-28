import { updateCustomerDataSettings } from "@repo/database";
import { NextResponse } from "next/server";
import { requireCustomerDataAccess } from "@/lib/settings-auth";
import { customerDataSettingsSchema } from "@/lib/settings-schemas";

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireCustomerDataAccess();
		const payload = customerDataSettingsSchema.parse(await request.json());
		const overview = await updateCustomerDataSettings({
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
				error:
					error instanceof Error
						? error.message
						: "customer_data_update_failed",
			},
			{ status: 400 },
		);
	}
};
