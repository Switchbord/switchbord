import { describe, expect, it, vi } from "vitest";
import { runStaleOutboxLeaseSweep } from "./stale-lease-sweep";

const buildMockAdmin = (
	rpcImpl: (
		fn: string,
		args?: { p_legacy_max_age?: string },
	) => Promise<{
		data: ReadonlyArray<{
			released_count: number;
			dead_lettered_count: number;
		}> | null;
		error: { message: string } | null;
	}>,
) =>
	({ rpc: rpcImpl }) as unknown as Parameters<
		typeof runStaleOutboxLeaseSweep
	>[0];

describe("runStaleOutboxLeaseSweep", () => {
	it("calls release_expired_outbox_leases with the legacy max age", async () => {
		const rpc = vi.fn().mockResolvedValue({
			data: [{ released_count: 0, dead_lettered_count: 0 }],
			error: null,
		});
		const admin = buildMockAdmin(rpc);

		await runStaleOutboxLeaseSweep(admin, { maxAgeMinutes: 7 });

		expect(rpc).toHaveBeenCalledWith("release_expired_outbox_leases", {
			p_legacy_max_age: "7 minutes",
		});
	});

	it("defaults the legacy max age to 10 minutes", async () => {
		const rpc = vi.fn().mockResolvedValue({
			data: [{ released_count: 0, dead_lettered_count: 0 }],
			error: null,
		});
		await runStaleOutboxLeaseSweep(buildMockAdmin(rpc));
		expect(rpc).toHaveBeenCalledWith("release_expired_outbox_leases", {
			p_legacy_max_age: "10 minutes",
		});
	});

	it("returns the released and dead-lettered counts from the RPC", async () => {
		const admin = buildMockAdmin(
			vi.fn().mockResolvedValue({
				data: [{ released_count: 4, dead_lettered_count: 1 }],
				error: null,
			}),
		);
		const result = await runStaleOutboxLeaseSweep(admin);
		expect(result).toEqual({ released: 4, deadLettered: 1 });
	});

	it("swallows RPC errors and returns zero counts (sweep must never crash the worker loop)", async () => {
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		const admin = buildMockAdmin(
			vi.fn().mockResolvedValue({ data: null, error: { message: "rpc down" } }),
		);
		const result = await runStaleOutboxLeaseSweep(admin);
		expect(result).toEqual({ released: 0, deadLettered: 0 });
		expect(consoleSpy).toHaveBeenCalledWith(
			expect.stringContaining("[stale-lease-sweep]"),
			"rpc down",
		);
		consoleSpy.mockRestore();
	});

	it("is silent when nothing was released or dead-lettered (no log noise)", async () => {
		const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const admin = buildMockAdmin(
			vi.fn().mockResolvedValue({
				data: [{ released_count: 0, dead_lettered_count: 0 }],
				error: null,
			}),
		);
		await runStaleOutboxLeaseSweep(admin);
		expect(consoleSpy).not.toHaveBeenCalled();
		consoleSpy.mockRestore();
	});

	it("logs a summary line when work was done", async () => {
		const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
		const admin = buildMockAdmin(
			vi.fn().mockResolvedValue({
				data: [{ released_count: 3, dead_lettered_count: 2 }],
				error: null,
			}),
		);
		await runStaleOutboxLeaseSweep(admin);
		expect(consoleSpy).toHaveBeenCalledWith(
			expect.stringMatching(
				/released 3 jobs back to pending; dead-lettered 2 \(lease expired\)/,
			),
		);
		consoleSpy.mockRestore();
	});
});
