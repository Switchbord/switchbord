// POST /api/samples/template — idempotent, workspace-scoped sample seeding (BORD-268)
//
// Seeds the 'order_update' sample template into the caller's workspace.
// Only inserts if the workspace has zero templates (idempotent).

import { insertSampleTemplate } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const POST = async () => {
	try {
		const session = await requireSettingsAccess();
		await insertSampleTemplate(session.workspaceId);
		return NextResponse.json({ success: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		captureException(error);
		return NextResponse.json({ error: "sample_seed_failed" }, { status: 500 });
	}
};
