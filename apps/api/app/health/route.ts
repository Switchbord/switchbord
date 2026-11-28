import { getRuntimeIdentity } from "@repo/database";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

/**
 * Public liveness check (uptime monitors, the docker-compose healthcheck).
 * One read: the workspace lookup (`limit(1)`) is the database probe, so an
 * unreachable or empty database still answers 503. The body needs only build
 * and environment, which need no query: the three `count: "exact"` queries
 * getRuntimeStatus ran here were never returned (they stay on /ready).
 */
export const GET = async () => {
	const workspaceId = await resolveDefaultWorkspaceId();
	if (!workspaceId) {
		return Response.json({ ok: false, error: "no_workspace" }, { status: 503 });
	}
	const runtime = getRuntimeIdentity();

	return Response.json({
		ok: true,
		service: "api",
		buildVersion: runtime.buildVersion,
		environment: runtime.environment,
		timestamp: new Date().toISOString(),
	});
};
