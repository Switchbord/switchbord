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
	// Default: positive 60s, negative 5s.
	vi.stubEnv("VAULT_SECRET_CACHE_TTL_MS", "60000");
	vi.stubEnv("VAULT_SECRET_CACHE_NEG_TTL_MS", "5000");
	vi.stubEnv("SELF_HOSTED", "");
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
		vi.stubEnv("VAULT_SECRET_CACHE_TTL_MS", "1000");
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
		vi.stubEnv("VAULT_SECRET_CACHE_TTL_MS", "60000");
		vi.stubEnv("VAULT_SECRET_CACHE_NEG_TTL_MS", "500");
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
		vi.stubEnv("VAULT_SECRET_CACHE_TTL_MS", "0");
		vi.stubEnv("VAULT_SECRET_CACHE_NEG_TTL_MS", "0");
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
});
