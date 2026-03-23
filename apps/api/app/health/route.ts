import { getRuntimeStatus } from "@repo/database";

export const GET = async () => {
	const runtime = await getRuntimeStatus();

	return Response.json({
		ok: true,
		service: "api",
		buildVersion: runtime.buildVersion,
		environment: runtime.environment,
		timestamp: new Date().toISOString(),
	});
};
