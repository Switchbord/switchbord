import { auth } from "@repo/auth/server";
import { getGbAgentAccessDecision, getSettingsOverview } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

export const runtime = "nodejs";

const GB_AGENT_CONNECTOR_ID = "gb-customer-agent" as const;
const MODES = ["draft_reply", "draft_with_me", "human_review_preview"] as const;

type OverviewIntegration = {
	readonly id?: unknown;
	readonly status?: unknown;
	readonly enabled?: unknown;
	readonly endpointUrl?: unknown;
};

type SettingsOverviewWithDeveloper = {
	readonly developer?: {
		readonly integrations?: readonly OverviewIntegration[];
	};
};

const resolveInboxAccess = async (request: Request) => {
	const authState = await auth();
	if (!authState.userId) throw new Error("unauthenticated");

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		request,
		userMetadata: authState.user?.user_metadata as
			| Record<string, unknown>
			| undefined,
	});
	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}
	return { userId: authState.userId, workspaceId: access.workspace.id };
};

const getConnectorConfigured = async (workspaceId: string) => {
	const overview = (await getSettingsOverview(
		workspaceId,
	)) as SettingsOverviewWithDeveloper;
	const integration = overview.developer?.integrations?.find(
		(candidate) => candidate.id === GB_AGENT_CONNECTOR_ID,
	);
	return Boolean(
		integration?.enabled === true &&
			integration.status === "configured" &&
			typeof integration.endpointUrl === "string" &&
			integration.endpointUrl.trim(),
	);
};

export const GET = async (request: Request) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess(request);
		const [connectorConfigured, ...decisions] = await Promise.all([
			getConnectorConfigured(workspaceId),
			...MODES.map((mode) =>
				getGbAgentAccessDecision({ workspaceId, userId, mode }),
			),
		]);
		return NextResponse.json({
			connectorConfigured,
			modes: Object.fromEntries(
				MODES.map((mode, index) => {
					const decision = decisions[index];
					return [
						mode,
						{
							allowed: Boolean(connectorConfigured && decision?.allowed),
							reason: connectorConfigured
								? (decision?.reason ?? null)
								: "connector_not_configured",
						},
					];
				}),
			),
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureException(error);
		return NextResponse.json(
			{ error: "gb_agent_access_failed" },
			{ status: 500 },
		);
	}
};
