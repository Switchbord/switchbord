import { handleJourneyCompatibility } from "@/lib/journey-compat";

interface RouteContext {
	readonly params: Promise<{
		readonly path?: string[];
	}>;
}

export const POST = async (request: Request, context: RouteContext) => {
	const { path = [] } = await context.params;
	return handleJourneyCompatibility({
		mode: "compat",
		request,
		route: path,
	});
};
