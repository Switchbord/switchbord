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

/**
 * Sweeps conversations linked to campaigns with auto_archive_after_hours set
 * and archives those that received no inbound response within the configured window.
 * Should be called every 15 minutes.
 */
export const runAutoArchiveSweep = async (
	admin: ReturnType<typeof createAdminClient>,
): Promise<void> => {
	const { data, error } = await asAutoArchiveRpcClient(admin).rpc(
		"auto_archive_campaign_conversations",
	);
	if (error) {
		console.error("[auto-archive-sweep] RPC error:", error.message);
		return;
	}
	const count = data as number;
	if (count > 0) {
		console.log(
			`[auto-archive-sweep] archived ${count} unreplied campaign conversations`,
		);
	}
};
