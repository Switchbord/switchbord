const DEFAULT_GB_TRAVIO_WORKSPACE_IDS = [
	"e8dc1516-d796-48e1-a717-a69e0f6ae27c",
	"bd30c663-ab2a-4d2c-962e-8ee59d79f427",
	"235ddbc4-cd9e-43e3-abbc-b711db8e9897",
] as const;

const FALSE_VALUES = new Set(["0", "false", "off", "disabled", "no"]);
const TRUE_VALUES = new Set(["1", "true", "on", "enabled", "yes"]);

const parseList = (value: string | undefined) =>
	(value ?? "")
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean);

/**
 * Narrow server-side rollout gate for the temporary GB Travio practice-link
 * card. It is intentionally workspace-id based so URL/cookie/user input cannot
 * opt another tenant into receiving Travio context in API responses.
 */
export const isGbTravioClientContextEnabled = (
	workspaceId: string | null | undefined,
): boolean => {
	if (!workspaceId) return false;
	const rawFlag = (
		process.env.GB_TRAVIO_CLIENT_CONTEXT_ENABLED ??
		process.env.NEXT_PUBLIC_GB_TRAVIO_CLIENT_CONTEXT_ENABLED ??
		""
	)
		.trim()
		.toLowerCase();
	if (FALSE_VALUES.has(rawFlag)) return false;

	const configuredIds = parseList(
		process.env.GB_TRAVIO_CLIENT_CONTEXT_WORKSPACE_IDS,
	);
	const allowedIds =
		configuredIds.length > 0
			? configuredIds
			: [...DEFAULT_GB_TRAVIO_WORKSPACE_IDS];
	const flagAllowsDefault = TRUE_VALUES.has(rawFlag) || rawFlag === "";

	// Default-on only for the known GB workspaces. Setting the env flag to a
	// true value still does not bypass the allowlist; it merely documents intent.
	return flagAllowsDefault && allowedIds.includes(workspaceId);
};

export const stripClientContextUnlessEnabled = <
	T extends { readonly clientContext?: unknown },
>(
	conversation: T,
	workspaceId: string | null | undefined,
): T =>
	isGbTravioClientContextEnabled(workspaceId)
		? conversation
		: ({ ...conversation, clientContext: undefined } as T);
