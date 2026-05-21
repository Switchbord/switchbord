import {
	createAdminClient,
	getOutboxDoctorSnapshotInSupabase,
} from "@repo/database";
import { NextResponse } from "next/server";
import { requireOperationsAccess } from "@/lib/settings-auth";

const clamp = (value: number, min: number, max: number) =>
	Math.max(min, Math.min(max, value));

const parseIntegerParam = (value: string | null, fallback: number) => {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) ? parsed : fallback;
};

export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireOperationsAccess();
		const { searchParams } = new URL(request.url);
		const sinceHours = Math.round(
			clamp(parseIntegerParam(searchParams.get("sinceHours"), 24), 1, 168),
		);
		const snapshot = await getOutboxDoctorSnapshotInSupabase(
			createAdminClient(),
			workspaceId,
			{ sinceHours },
		);
		return NextResponse.json(snapshot, {
			headers: {
				"Cache-Control": "no-store",
			},
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[outbox-doctor] Error:", error);
		return NextResponse.json(
			{ error: "outbox_doctor_failed" },
			{ status: 500 },
		);
	}
};
