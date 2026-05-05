import type { createAdminClient } from "@repo/database";

// BORD-617: temporary type shim until Supabase type generation includes the
// new RPC. Mirrors the auto-archive sweep pattern in this directory.
type StaleLeaseRpcClient = ReturnType<typeof createAdminClient> & {
	rpc(
		fn: "release_stuck_outbox_jobs",
		args?: { p_max_age?: string },
	): Promise<{
		data: ReadonlyArray<{
			released_count: number;
			failed_count: number;
		}> | null;
		error: { message: string } | null;
	}>;
};

const asStaleLeaseRpcClient = (
	admin: ReturnType<typeof createAdminClient>,
): StaleLeaseRpcClient => admin as unknown as StaleLeaseRpcClient;

/**
 * Releases outbox jobs whose worker leases have expired (status='running' for
 * longer than `maxAgeMinutes`). Jobs with retries remaining return to
 * 'pending'; exhausted jobs are marked 'failed' with a diagnostic note.
 *
 * Should be called every 5 minutes from the worker. Safe to call concurrently
 * across multiple worker replicas — uses SELECT FOR UPDATE SKIP LOCKED in the
 * underlying SQL function.
 */
export const runStaleOutboxLeaseSweep = async (
	admin: ReturnType<typeof createAdminClient>,
	options: { readonly maxAgeMinutes?: number } = {},
): Promise<{
	released: number;
	failed: number;
}> => {
	const maxAgeMinutes = options.maxAgeMinutes ?? 10;
	const { data, error } = await asStaleLeaseRpcClient(admin).rpc(
		"release_stuck_outbox_jobs",
		{ p_max_age: `${maxAgeMinutes} minutes` },
	);
	if (error) {
		console.error("[stale-lease-sweep] RPC error:", error.message);
		return { released: 0, failed: 0 };
	}
	const row = data?.[0];
	const released = row?.released_count ?? 0;
	const failed = row?.failed_count ?? 0;
	if (released > 0 || failed > 0) {
		console.log(
			`[stale-lease-sweep] released ${released} jobs back to pending; marked ${failed} as failed (lease expired)`,
		);
	}
	return { released, failed };
};
