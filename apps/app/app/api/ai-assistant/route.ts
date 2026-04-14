// AI assistant route — placeholder until Margaret Phase 1 (MG-002)
import { NextResponse } from "next/server";

export async function POST() {
	return NextResponse.json(
		{ error: "Margaret is coming soon. See docs/PRD_MARGARET.md." },
		{ status: 501 },
	);
}
