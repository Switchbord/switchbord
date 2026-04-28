import { validateWhatsappFlow } from "@repo/database";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

type Params = {
	readonly params: Promise<{ readonly flowId: string }>;
};

const authError = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	return null;
};

export const POST = async (_request: Request, { params }: Params) => {
	try {
		const session = await requireSettingsAccess();
		const { flowId } = await params;
		const result = await validateWhatsappFlow(session.workspaceId, flowId);
		return NextResponse.json({ result });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		if (error instanceof Error && error.message === "flow_not_found") {
			return NextResponse.json({ error: "not_found" }, { status: 404 });
		}
		return NextResponse.json({ error: "validate_failed" }, { status: 400 });
	}
};
