import { handleJourneyCompatibility } from "@/lib/journey-compat";

interface RouteContext {
	readonly params: Promise<{
		readonly flowId: string;
		readonly organizationId: string;
		readonly triggerId: string;
	}>;
}

export const POST = async (request: Request, context: RouteContext) => {
	const { flowId, organizationId, triggerId } = await context.params;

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
	});
};
