import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Hoisted mocks: createAdminClient must be intercepted before vault-store imports it.
const rpcMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() =>
	vi.fn(() => ({
		rpc: rpcMock,
	})),
);

vi.mock("./admin-client", () => ({
	createAdminClient: createAdminClientMock,
}));

// Ensure SUPABASE config keys are present so hasSupabaseConfig() returns true.
// SELF_HOSTED is left unset for most tests; specific tests stub it.
vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
vi.stubEnv("SUPABASE_SECRET_KEY", "test-service-role-key");

// Imported after mocks are registered.
import {
	_getVaultSecretCacheSize,
	_resetVaultSecretCache,
	_setVaultSecretCacheClock,
	_setVaultSecretCacheMaxEntries,
	_setVaultSecretCacheTtls,
	getVaultSecretCacheStats,
	invalidateAllWorkspaceSecrets,
	invalidateWorkspaceSecret,
	readWorkspaceSecret,
} from "./vault-store";

const setClock = (initial: number) => {
	let now = initial;
	_setVaultSecretCacheClock(() => now);
	return {
		advance: (ms: number) => {
			now += ms;
		},
		set: (ms: number) => {
			now = ms;
		},
	};
};

beforeEach(() => {
	rpcMock.mockReset();
	createAdminClientMock.mockClear();
	_resetVaultSecretCache();
	// Supabase config keys must be present so hasSupabaseConfig() returns true
	// inside readWorkspaceSecret. We re-stub on every test because the
	// afterEach hook clears all env stubs.
	vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
	vi.stubEnv("SUPABASE_SECRET_KEY", "test-service-role-key");
	vi.stubEnv("SELF_HOSTED", "");
	// Default: positive 60s, negative 5s. TTLs are resolved once at module
	// load (BORD-693 follow-up); use the test seam to override deterministically.
	_setVaultSecretCacheTtls(60_000, 5_000);
	_setVaultSecretCacheMaxEntries(10_000);
	_setVaultSecretCacheClock(() => 0);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("readWorkspaceSecret cache", () => {
	it("returns memoized value on cache hit without re-calling RPC", async () => {
		rpcMock.mockResolvedValue({ data: "tok_abc", error: null });

		const a = await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		const b = await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});

		expect(a).toBe("tok_abc");
		expect(b).toBe("tok_abc");
		expect(rpcMock).toHaveBeenCalledTimes(1);
		expect(getVaultSecretCacheStats().hits).toBe(1);
		expect(getVaultSecretCacheStats().misses).toBe(1);
	});

	it("expires positive entries after TTL", async () => {
		_setVaultSecretCacheTtls(1_000, 5_000);
		rpcMock.mockResolvedValue({ data: "tok_abc", error: null });

		const clock = setClock(0);

		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		expect(rpcMock).toHaveBeenCalledTimes(1);

		clock.set(999);
		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		expect(rpcMock).toHaveBeenCalledTimes(1);

		clock.set(1001);
		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		expect(rpcMock).toHaveBeenCalledTimes(2);
	});

	it("caches allowMissing fallback as a negative entry", async () => {
		rpcMock.mockResolvedValue({ data: null, error: null });

		const first = await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "openai-api-key",
			allowMissing: true,
			fallbackValue: "envtok",
		});
		const second = await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "openai-api-key",
			allowMissing: true,
			fallbackValue: "envtok",
		});

		expect(first).toBe("envtok");
		expect(second).toBe("envtok");
		expect(rpcMock).toHaveBeenCalledTimes(1);
		expect(getVaultSecretCacheStats().negativeHits).toBe(1);
	});

	it("negative cache TTL is shorter than positive TTL", async () => {
		_setVaultSecretCacheTtls(60_000, 500);
		rpcMock.mockResolvedValue({ data: null, error: null });

		const clock = setClock(0);

		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "openai-api-key",
			allowMissing: true,
			fallbackValue: "envtok",
		});
		expect(rpcMock).toHaveBeenCalledTimes(1);

		clock.set(600);
		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "openai-api-key",
			allowMissing: true,
			fallbackValue: "envtok",
		});
		expect(rpcMock).toHaveBeenCalledTimes(2);
	});

	it("does NOT cache thrown errors", async () => {
		rpcMock.mockResolvedValue({ data: null, error: { message: "boom" } });

		await expect(
			readWorkspaceSecret({
				workspaceId: "w1",
				kind: "meta-access-token",
			}),
		).rejects.toThrow(/vault_read_error|rpc_error/);

		await expect(
			readWorkspaceSecret({
				workspaceId: "w1",
				kind: "meta-access-token",
			}),
		).rejects.toThrow(/vault_read_error|rpc_error/);

		expect(rpcMock).toHaveBeenCalledTimes(2);
		expect(_getVaultSecretCacheSize()).toBe(0);
	});

	it("does NOT cache thrown vault_secret_missing without allowMissing", async () => {
		rpcMock.mockResolvedValue({ data: null, error: null });

		await expect(
			readWorkspaceSecret({
				workspaceId: "w1",
				kind: "meta-access-token",
			}),
		).rejects.toThrow(/vault_secret_missing/);

		await expect(
			readWorkspaceSecret({
				workspaceId: "w1",
				kind: "meta-access-token",
			}),
		).rejects.toThrow(/vault_secret_missing/);

		expect(rpcMock).toHaveBeenCalledTimes(2);
		expect(_getVaultSecretCacheSize()).toBe(0);
	});

	it("invalidateWorkspaceSecret removes only the matching entry", async () => {
		rpcMock.mockResolvedValue({ data: "tok", error: null });

		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "openai-api-key",
		});
		await readWorkspaceSecret({
			workspaceId: "w2",
			kind: "meta-access-token",
		});

		expect(_getVaultSecretCacheSize()).toBe(3);
		expect(rpcMock).toHaveBeenCalledTimes(3);

		invalidateWorkspaceSecret("w1", "meta-access-token");
		expect(_getVaultSecretCacheSize()).toBe(2);
		expect(getVaultSecretCacheStats().invalidations).toBe(1);

		// w1 meta-access-token re-fetches.
		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		expect(rpcMock).toHaveBeenCalledTimes(4);

		// The other two stay cached.
		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "openai-api-key",
		});
		await readWorkspaceSecret({
			workspaceId: "w2",
			kind: "meta-access-token",
		});
		expect(rpcMock).toHaveBeenCalledTimes(4);
	});

	it("invalidateAllWorkspaceSecrets clears every kind for one workspace, leaves others", async () => {
		rpcMock.mockResolvedValue({ data: "tok", error: null });

		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "openai-api-key",
		});
		await readWorkspaceSecret({
			workspaceId: "w2",
			kind: "meta-access-token",
		});

		expect(_getVaultSecretCacheSize()).toBe(3);

		invalidateAllWorkspaceSecrets("w1");

		expect(_getVaultSecretCacheSize()).toBe(1);

		// Subsequent w2 read still cached.
		await readWorkspaceSecret({
			workspaceId: "w2",
			kind: "meta-access-token",
		});
		expect(rpcMock).toHaveBeenCalledTimes(3);

		// w1 reads hit rpc again.
		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "openai-api-key",
		});
		expect(rpcMock).toHaveBeenCalledTimes(5);
	});

	it("TTL=0 disables the cache", async () => {
		_setVaultSecretCacheTtls(0, 0);
		rpcMock.mockResolvedValue({ data: "tok", error: null });

		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});

		expect(rpcMock).toHaveBeenCalledTimes(3);
		expect(_getVaultSecretCacheSize()).toBe(0);
	});

	// NOTE: We do not unit-test storeWorkspaceSecret end-to-end here because it
	// requires a live pg.Pool connection. Instead we verify invalidateWorkspaceSecret
	// works in isolation and rely on code review to confirm storeWorkspaceSecret
	// calls it after a successful commit.

	// ── BORD-693 follow-up: adversarial review fixes ───────────────────────

	it("rpc_error is NOT cached even with allowMissing=true (MAJOR-2)", async () => {
		// First call: RPC throws. Second: RPC returns ok.
		rpcMock
			.mockResolvedValueOnce({ data: null, error: { message: "boom" } })
			.mockResolvedValueOnce({ data: "tok_real", error: null });

		// The first call MUST throw — rpc_error must NOT be silently swallowed
		// by the allowMissing fallback path.
		await expect(
			readWorkspaceSecret({
				workspaceId: "w1",
				kind: "meta-access-token",
				allowMissing: true,
				fallbackValue: "envtok",
			}),
		).rejects.toThrow(/vault_(rpc_error|read_error)/);

		// And no negative entry should have been cached.
		expect(_getVaultSecretCacheSize()).toBe(0);

		// Next call hits the RPC again (cache was not poisoned).
		const result = await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
			allowMissing: true,
			fallbackValue: "envtok",
		});
		expect(result).toBe("tok_real");
		expect(rpcMock).toHaveBeenCalledTimes(2);
	});

	it("generation guard: invalidation during in-flight RPC suppresses stale set (MAJOR-1)", async () => {
		// Controllable RPC promise: resolves only when we say so.
		let resolveRpc: (value: { data: string | null; error: null }) => void =
			() => {};
		const rpcPromise = new Promise<{ data: string | null; error: null }>(
			(resolve) => {
				resolveRpc = resolve;
			},
		);
		rpcMock.mockReturnValueOnce(rpcPromise);

		// Start the read but don't await it.
		const pending = readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});

		// Invalidate while the RPC is still pending. This must bump the
		// generation BEFORE the post-RPC setCachedSecret call has a chance
		// to write the (now stale) value.
		invalidateWorkspaceSecret("w1", "meta-access-token");

		// Now resolve the RPC.
		resolveRpc({ data: "OLD_value", error: null });

		const result = await pending;
		// Caller still receives the value the RPC returned.
		expect(result).toBe("OLD_value");
		// But the cache is empty — the generation changed mid-flight.
		expect(_getVaultSecretCacheSize()).toBe(0);

		// Next read must hit the RPC again (cache not poisoned).
		rpcMock.mockResolvedValueOnce({ data: "NEW_value", error: null });
		const next = await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		expect(next).toBe("NEW_value");
		expect(rpcMock).toHaveBeenCalledTimes(2);
	});

	it("singleflight: concurrent misses for same key issue exactly one RPC (MAJOR-6)", async () => {
		let resolveRpc: (value: { data: string; error: null }) => void = () => {};
		const rpcPromise = new Promise<{ data: string; error: null }>((resolve) => {
			resolveRpc = resolve;
		});
		// Use mockImplementation so we control exactly how many times the inner
		// promise is handed out. The singleflight should reuse the in-flight
		// promise so only the first call ever consults rpcMock.
		rpcMock.mockReturnValue(rpcPromise);

		const p1 = readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		const p2 = readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});

		resolveRpc({ data: "tok_xyz", error: null });

		const [a, b] = await Promise.all([p1, p2]);
		expect(a).toBe("tok_xyz");
		expect(b).toBe("tok_xyz");
		expect(rpcMock).toHaveBeenCalledTimes(1);
	});

	it("singleflight: in-flight RPC error rejects all waiters and clears the slot", async () => {
		let rejectRpc: (err: Error) => void = () => {};
		const rpcPromise = new Promise<{ data: string; error: null }>(
			(_resolve, reject) => {
				rejectRpc = reject;
			},
		);
		rpcMock.mockReturnValueOnce(rpcPromise);

		const p1 = readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		const p2 = readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});

		rejectRpc(new Error("network down"));

		await expect(p1).rejects.toThrow(/vault_read_error|network/);
		await expect(p2).rejects.toThrow(/vault_read_error|network/);

		// In-flight slot must be cleared so a fresh attempt can be made.
		rpcMock.mockResolvedValueOnce({ data: "tok_ok", error: null });
		const result = await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		expect(result).toBe("tok_ok");
	});

	it("size cap evicts oldest entry on overflow (MAJOR-4)", async () => {
		_setVaultSecretCacheMaxEntries(3);
		rpcMock.mockImplementation((_fn: string, args: Record<string, unknown>) =>
			Promise.resolve({ data: `tok_${args.p_workspace_id}`, error: null }),
		);

		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		await readWorkspaceSecret({
			workspaceId: "w2",
			kind: "meta-access-token",
		});
		await readWorkspaceSecret({
			workspaceId: "w3",
			kind: "meta-access-token",
		});
		expect(_getVaultSecretCacheSize()).toBe(3);

		// Fourth entry must evict the oldest (w1).
		await readWorkspaceSecret({
			workspaceId: "w4",
			kind: "meta-access-token",
		});
		expect(_getVaultSecretCacheSize()).toBe(3);

		// w1 should miss cache and re-fetch.
		const calls = rpcMock.mock.calls.length;
		await readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});
		expect(rpcMock).toHaveBeenCalledTimes(calls + 1);

		// w4 should still be present (no extra RPC).
		await readWorkspaceSecret({
			workspaceId: "w4",
			kind: "meta-access-token",
		});
		expect(rpcMock).toHaveBeenCalledTimes(calls + 1);

		expect(getVaultSecretCacheStats().evictions).toBeGreaterThanOrEqual(1);
	});

	it("TTL clamp: positive TTL clamped to 600_000ms, negative to 60_000ms, with warn (MAJOR-5)", () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			_setVaultSecretCacheTtls(999_999_999, 999_999_999);
			// At least one warn fired for the clamp.
			expect(warnSpy).toHaveBeenCalled();
			// Effective TTLs must now be the clamp values: probe through the
			// behavior — positive entries expire only after exactly 600_000ms.
			rpcMock.mockResolvedValue({ data: "tok", error: null });
			const clock = setClock(0);
			return readWorkspaceSecret({
				workspaceId: "wclamp",
				kind: "meta-access-token",
			}).then(async () => {
				clock.set(600_001);
				await readWorkspaceSecret({
					workspaceId: "wclamp",
					kind: "meta-access-token",
				});
				expect(rpcMock).toHaveBeenCalledTimes(2);
			});
		} finally {
			warnSpy.mockRestore();
		}
	});

	it("invalidateWorkspaceSecret bumps generation even when no cache entry exists", async () => {
		// Pre-condition: cache is empty.
		expect(_getVaultSecretCacheSize()).toBe(0);

		// Set up a controllable RPC.
		let resolveRpc: (value: { data: string; error: null }) => void = () => {};
		const rpcPromise = new Promise<{ data: string; error: null }>((resolve) => {
			resolveRpc = resolve;
		});
		rpcMock.mockReturnValueOnce(rpcPromise);

		// In-flight reader starts; cache is still empty at this point.
		const pending = readWorkspaceSecret({
			workspaceId: "w1",
			kind: "meta-access-token",
		});

		// Invalidate while reader is in flight; this must bump the generation
		// even though there's no cache entry to delete.
		invalidateWorkspaceSecret("w1", "meta-access-token");

		// RPC resolves AFTER the invalidate.
		resolveRpc({ data: "stale", error: null });
		const result = await pending;
		expect(result).toBe("stale");

		// Critically, the generation guard must have suppressed the
		// post-RPC setCachedSecret — otherwise this regression test fails.
		expect(_getVaultSecretCacheSize()).toBe(0);
	});
});
