import type { createAdminClient } from "@repo/database";

// BORD-617 / BORD-1089: narrow type shim until Supabase type generation
// includes the lease RPCs. Mirrors the auto-archive sweep pattern here.
type LeaseSweepRpcClient = ReturnType<typeof createAdminClient> & {
	rpc(
		fn: "release_expired_outbox_leases",
		args?: { p_legacy_max_age?: string },
	): Promise<{
		data: ReadonlyArray<{
			released_count: number;
			dead_lettered_count: number;
		}> | null;
		error: { message: string } | null;
	}>;
};

const asLeaseSweepRpcClient = (
	admin: ReturnType<typeof createAdminClient>,
): LeaseSweepRpcClient => admin as unknown as LeaseSweepRpcClient;

/**
 * Re-queues outbox jobs whose lease expired (worker crashed, or a shutdown
 * deadline left them running). Leased rows expire at lease_expires_at, which
 * heartbeats keep extending while the job is alive, so long jobs are never
 * re-queued underneath a live worker (WRK-05). Rows claimed by the legacy
 * pickers keep the age rule (`maxAgeMinutes` since started_at). Exhausted rows
 * are dead-lettered.
 *
 * Safe to run from every worker task concurrently: the SQL uses
 * SELECT FOR UPDATE SKIP LOCKED.
 */
export const runStaleOutboxLeaseSweep = async (
	admin: ReturnType<typeof createAdminClient>,
	options: { readonly maxAgeMinutes?: number } = {},
): Promise<{
	released: number;
	deadLettered: number;
}> => {
	const maxAgeMinutes = options.maxAgeMinutes ?? 10;
	const { data, error } = await asLeaseSweepRpcClient(admin).rpc(
		"release_expired_outbox_leases",
		{ p_legacy_max_age: `${maxAgeMinutes} minutes` },
	);
	if (error) {
		console.error("[stale-lease-sweep] RPC error:", error.message);
		return { released: 0, deadLettered: 0 };
	}
	const row = data?.[0];
	const released = row?.released_count ?? 0;
	const deadLettered = row?.dead_lettered_count ?? 0;
	if (released > 0 || deadLettered > 0) {
		console.log(
			`[stale-lease-sweep] released ${released} jobs back to pending; dead-lettered ${deadLettered} (lease expired)`,
		);
	}
	return { released, deadLettered };
};
