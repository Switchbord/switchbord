import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

export const POST = async () => {
	try {
		await requireChannelConfigAccess();
		const bytes = randomBytes(32);
		const token =
			"swb_" +
			bytes
				.toString("base64")
				.replace(/\+/g, "-")
				.replace(/\//g, "_")
				.replace(/=/g, "");
		return NextResponse.json({ token });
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
					error instanceof Error ? error.message : "token_generation_failed",
			},
			{ status: 400 },
		);
	}
};
