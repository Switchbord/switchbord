/**
 * GET /api/operations?messageProviderId=wamid.xxx
 *
 * Simple delivery status poll for the onboarding welcome wizard (step 6).
 * Looks up the latest status of a message by its Meta provider_message_id.
 */
import { createAdminClient } from "@repo/database";
import { NextResponse } from "next/server";
import { requireOperationsAccess } from "@/lib/settings-auth";

export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireOperationsAccess();
		const { searchParams } = new URL(request.url);
		const providerMessageId = searchParams.get("messageProviderId");

		if (!providerMessageId) {
			return NextResponse.json({ error: "missing_param" }, { status: 400 });
		}

		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: messages table query
		const result = await (admin as any)
			.from("messages")
			.select("status")
			.eq("workspace_id", workspaceId)
			.eq("provider_message_id", providerMessageId)
			.order("created_at", { ascending: false })
			.limit(1)
			.maybeSingle();

		if (result.error || !result.data) {
			return NextResponse.json({ status: "pending" });
		}

		return NextResponse.json({ status: result.data.status ?? "pending" });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json({ status: "pending" });
	}
};
