const BETTER_STACK_HEARTBEAT_URL = process.env.BETTER_STACK_HEARTBEAT_URL;

/**
 * Ping the Better Stack heartbeat endpoint.
 * No-op if BETTER_STACK_HEARTBEAT_URL is not configured.
 *
 * Better Stack Uptime monitoring expects a periodic GET/HEAD request
 * to a unique heartbeat URL. If the request stops arriving,
 * Better Stack triggers an incident.
 */
export const pingBetterStackHeartbeat = async (): Promise<{
	ok: boolean;
	status?: number;
	error?: string;
}> => {
	if (!BETTER_STACK_HEARTBEAT_URL) {
		return { ok: true }; // No-op when not configured
	}

	try {
		const response = await fetch(BETTER_STACK_HEARTBEAT_URL, {
			method: "HEAD",
			signal: AbortSignal.timeout(10_000), // 10s timeout
		});

		if (!response.ok) {
			return {
				ok: false,
				status: response.status,
				error: `Heartbeat ping returned ${response.status}`,
			};
		}

		return { ok: true, status: response.status };
	} catch (err) {
		const message =
			err instanceof Error ? err.message : "Unknown error pinging heartbeat";
		return { ok: false, error: message };
	}
};

/**
 * Check if Better Stack heartbeat is configured.
 */
export const isBetterStackConfigured = (): boolean => {
	return Boolean(BETTER_STACK_HEARTBEAT_URL);
};
