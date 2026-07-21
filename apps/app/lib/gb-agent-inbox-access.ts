import { getGbAgentAccessDecision } from "@repo/database";
import { GB_AGENT_CONNECTOR_ID } from "@repo/domain";

// BORD-PERF (a2): resolve GB-Agent UI access on the SERVER and hand it to the
// inbox as a prop, instead of the client re-fetching /api/inbox/gb-agent/access
// on every mount. That mount fetch (a) blocked the Pause Robot button behind a
// full network round-trip + re-render, and (b) re-ran getSettingsOverview —
// the exact query the inbox page already runs in SSR. The values are pure
// workspace+user config with zero client input, so they belong in the SSR
// payload. Server enforcement (webhook/worker re-check of robot_paused_until)
// is unchanged; this only controls UI visibility.

export interface GbAgentInboxAccess {
	/** Master gate: any GBCA mode allowed AND connector configured. Gates the
	 *  Pause Robot control + GBCA chrome in the inbox. */
	readonly anyAllowed: boolean;
	/** Human-review (amber) preview allowed. */
	readonly humanReview: boolean;
}

const MODES = ["draft_reply", "draft_with_me", "human_review_preview"] as const;

type OverviewIntegration = {
	readonly id?: unknown;
	readonly enabled?: unknown;
	readonly status?: unknown;
	readonly endpointUrl?: unknown;
};

type SettingsOverviewWithDeveloper = {
	readonly developer?: {
		readonly integrations?: readonly OverviewIntegration[];
	};
};

/** Mirror of the connector-configured check in /api/inbox/gb-agent/access. */
const isGbAgentConnectorConfigured = (settingsOverview: unknown): boolean => {
	const overview = settingsOverview as SettingsOverviewWithDeveloper;
	const integration = overview?.developer?.integrations?.find(
		(candidate) => candidate.id === GB_AGENT_CONNECTOR_ID,
	);
	return Boolean(
		integration?.enabled === true &&
			integration.status === "configured" &&
			typeof integration.endpointUrl === "string" &&
			integration.endpointUrl.trim(),
	);
};

/**
 * Resolve the GB-Agent inbox access booleans for one operator in one
 * workspace. Runs the three mode decisions in parallel; the connector check is
 * derived synchronously from the settingsOverview the page already fetched
 * (no extra DB query).
 *
 * Fails CLOSED (anyAllowed:false) if any decision errors — the Pause Robot
 * button simply hides rather than exposing a control the server would reject.
 */
export const resolveGbAgentInboxAccess = async (input: {
	workspaceId: string;
	userId: string;
	settingsOverview: unknown;
}): Promise<GbAgentInboxAccess> => {
	const connectorConfigured = isGbAgentConnectorConfigured(
		input.settingsOverview,
	);
	if (!connectorConfigured) {
		return { anyAllowed: false, humanReview: false };
	}

	try {
		const [draftReply, draftWithMe, humanReview] = await Promise.all(
			MODES.map((mode) =>
				getGbAgentAccessDecision({
					workspaceId: input.workspaceId,
					userId: input.userId,
					mode,
				}),
			),
		);
		const allowed = {
			draft_reply: draftReply?.allowed === true,
			draft_with_me: draftWithMe?.allowed === true,
			human_review_preview: humanReview?.allowed === true,
		};
		return {
			anyAllowed:
				allowed.draft_reply ||
				allowed.draft_with_me ||
				allowed.human_review_preview,
			humanReview: allowed.human_review_preview,
		};
	} catch {
		// Fail closed: a transient decision error must not expose the control.
		return { anyAllowed: false, humanReview: false };
	}
};
