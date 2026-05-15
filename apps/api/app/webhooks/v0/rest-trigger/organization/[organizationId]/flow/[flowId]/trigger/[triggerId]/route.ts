import { handleJourneyCompatibility } from "@/lib/journey-compat";
import {
	rejectUnauthorizedLegacyCompatRequest,
	validateLegacyCompatSecret,
} from "@/lib/legacy-compat-auth";

interface RouteContext {
	readonly params: Promise<{
		readonly flowId: string;
		readonly organizationId: string;
		readonly triggerId: string;
	}>;
}

export const POST = async (request: Request, context: RouteContext) => {
	if (!validateLegacyCompatSecret(request)) {
		return rejectUnauthorizedLegacyCompatRequest();
	}

	const { flowId, organizationId, triggerId } = await context.params;
	const workspaceId = new URL(request.url).searchParams.get("w");
	if (!workspaceId) {
		return Response.json({ error: "missing workspace id" }, { status: 400 });
	}

	return handleJourneyCompatibility({
		mode: "legacy",
		request,
		route: [
			"organization",
			organizationId,
			"flow",
			flowId,
			"trigger",
			triggerId,
		],
		workspaceId,
	});
};
