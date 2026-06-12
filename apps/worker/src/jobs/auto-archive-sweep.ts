import type { createAdminClient } from "@repo/database";

// Temporary generated-type-lag shim until Supabase types include this app RPC.
type AutoArchiveRpcClient = ReturnType<typeof createAdminClient> & {
	rpc(
		fn: "auto_archive_campaign_conversations",
	): Promise<{ data: number | null; error: { message: string } | null }>;
};

const asAutoArchiveRpcClient = (
	admin: ReturnType<typeof createAdminClient>,
): AutoArchiveRpcClient => admin as unknown as AutoArchiveRpcClient;

// BORD-833: the sweep runs every 15 minutes; if the RPC is missing/broken the
// same error would repeat forever and flood the logs. Log each distinct error
// message once, then stay quiet until it changes (or recovers).
let lastLoggedRpcError: string | null = null;

/** Test-only: reset the error-dedupe state between test cases. */
export const resetAutoArchiveSweepErrorState = (): void => {
	lastLoggedRpcError = null;
};

/**
 * Sweeps conversations linked to campaigns with auto_archive_after_hours set
 * and archives those that received no inbound response within the configured window.
 * Should be called every 15 minutes.
 *
 * Calls public.auto_archive_campaign_conversations() (zero-arg, bounded to
 * 500 rows per call — see supabase/migrations/20260612100000_*.sql). Never
 * throws: RPC/schema errors are logged (deduped) and swallowed so the sweep
 * can't crash the worker loop.
 *
 * @returns the number of conversations archived (0 on error).
 */
export const runAutoArchiveSweep = async (
	admin: ReturnType<typeof createAdminClient>,
): Promise<number> => {
	const { data, error } = await asAutoArchiveRpcClient(admin).rpc(
		"auto_archive_campaign_conversations",
	);
	if (error) {
		if (error.message !== lastLoggedRpcError) {
			lastLoggedRpcError = error.message;
			console.error("[auto-archive-sweep] RPC error:", error.message);
		}
		return 0;
	}
	if (lastLoggedRpcError !== null) {
		lastLoggedRpcError = null;
		console.log("[auto-archive-sweep] RPC recovered");
	}
	const count = data ?? 0;
	if (count > 0) {
		console.log(
			`[auto-archive-sweep] archived ${count} unreplied campaign conversations`,
		);
	}
	return count;
};
