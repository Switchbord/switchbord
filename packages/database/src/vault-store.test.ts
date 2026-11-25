import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Hoisted mocks: createAdminClient must be intercepted before vault-store imports it.
const rpcMock = vi.hoisted(() => vi.fn());
const pinClaims = vi.hoisted(() => new Set<string>());
const claimTable = (table: string) => {
	if (table !== "audit_logs") throw new Error(`Unexpected table ${table}`);
	return {
		insert: async ({ id }: { id: string }) => {
			if (pinClaims.has(id)) return { error: { code: "23505" } };
			pinClaims.add(id);
			return { error: null };
		},
		delete: () => ({
			eq: (_column: string, id: string) => ({
				eq: async () => {
					pinClaims.delete(id);
					return { error: null };
				},
			}),
		}),
	};
};
const createAdminClientMock = vi.hoisted(() =>
	vi.fn(() => ({
		rpc: rpcMock,
		from: claimTable,
	})),
);

vi.mock("./admin-client", () => ({
	createAdminClient: createAdminClientMock,
}));

// BORD-1133: an in-memory stand-in for the pg write path so
// resolveOrCreateWorkspacePhonePin can be exercised end to end (store →
// cache invalidation → re-read). Synthetic values only.
const pgState = vi.hoisted(() => ({
	queries: [] as { readonly text: string; readonly values: unknown[] }[],
	storedSecret: undefined as string | undefined,
	failCreate: false,
}));
const PoolMock = vi.hoisted(() =>
	vi.fn(function Pool() {
		return {
			connect: async () => ({
				query: async (text: string, values: unknown[] = []) => {
					pgState.queries.push({ text, values });
					if (text.includes("vault.create_secret")) {
						if (pgState.failCreate) throw new Error("pg_create_failed");
						pgState.storedSecret = String(values[0]);
						return { rows: [{ create_secret: "vault-secret-1" }], rowCount: 1 };
					}
					if (text.includes("vault.update_secret")) {
						pgState.storedSecret = String(values[1]);
						return { rows: [], rowCount: 1 };
					}
					if (text.includes("for update")) {
						return pgState.storedSecret === undefined
							? { rows: [], rowCount: 0 }
							: {
									rows: [
										{ id: "binding-1", vault_secret_id: "vault-secret-1" },
									],
									rowCount: 1,
								};
					}
					return { rows: [], rowCount: 0 };
				},
				release: () => undefined,
			}),
			query: async () => ({ rows: [], rowCount: 0 }),
		};
	}),
);
vi.mock("pg", () => ({ Pool: PoolMock }));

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
	resolveOrCreateWorkspacePhonePin,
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
	pinClaims.clear();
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

// ── BORD-1133: resolveOrCreateWorkspacePhonePin (Vault backend) ────────────────

describe("resolveOrCreateWorkspacePhonePin (Vault backend)", () => {
	const WS = "0b0f6f3e-1000-4000-8000-000000000001";
	const ACTOR = "0b0f6f3e-2000-4000-8000-000000000002";
	const readCalls = () =>
		rpcMock.mock.calls.filter(([fn]) => fn === "sb_read_workspace_secret");

	beforeEach(() => {
		pgState.queries.length = 0;
		pgState.storedSecret = undefined;
		pgState.failCreate = false;
		vi.stubEnv("SUPABASE_DB_URL", "postgres://synthetic-test-db/none");
		rpcMock.mockImplementation(async (fn: string) =>
			fn === "sb_read_workspace_secret"
				? { data: pgState.storedSecret ?? null, error: null }
				: { data: null, error: null },
		);
	});

	it("returns an existing 6-digit PIN with no write", async () => {
		pgState.storedSecret = "482913";

		await expect(
			resolveOrCreateWorkspacePhonePin({ workspaceId: WS, actorUserId: ACTOR }),
		).resolves.toEqual({ pin: "482913", created: false });

		expect(readCalls()).toEqual([
			[
				"sb_read_workspace_secret",
				{ p_workspace_id: WS, p_secret_kind: "meta-phone-pin" },
			],
		]);
		expect(pgState.queries).toEqual([]);
	});

	it("creates a CSPRNG 6-digit PIN, stores it before returning and re-reads the stored value", async () => {
		const result = await resolveOrCreateWorkspacePhonePin({
			workspaceId: WS,
			actorUserId: ACTOR,
		});

		expect(result.created).toBe(true);
		expect(result.pin).toMatch(/^\d{6}$/);
		// Stored (vault.create_secret + binding insert, committed) before return.
		expect(pgState.storedSecret).toBe(result.pin);
		const texts = pgState.queries.map((query) => query.text.trim());
		expect(texts[0]).toBe("begin");
		expect(texts.some((text) => text.includes("vault.create_secret"))).toBe(
			true,
		);
		expect(texts.at(-1)).toBe("commit");
		const bindingInsert = pgState.queries.find((query) =>
			query.text.includes("insert into app_private.workspace_secret_bindings"),
		);
		expect(bindingInsert?.values).toEqual(
			expect.arrayContaining([WS, "meta-phone-pin", ACTOR]),
		);
		// The lookup is authoritative before and after acquiring the claim, then after storing.
		expect(readCalls()).toHaveLength(3);
	});

	it("uses the stored value when a concurrent writer won the race", async () => {
		rpcMock
			.mockResolvedValueOnce({ data: null, error: null })
			.mockResolvedValueOnce({ data: "777001", error: null });

		await expect(
			resolveOrCreateWorkspacePhonePin({ workspaceId: WS, actorUserId: ACTOR }),
		).resolves.toEqual({ pin: "777001", created: false });
		expect(pgState.queries).toEqual([]);
	});

	it("replaces a stored value that is not a 6-digit PIN", async () => {
		pgState.storedSecret = "12ab";

		const result = await resolveOrCreateWorkspacePhonePin({
			workspaceId: WS,
			actorUserId: ACTOR,
		});

		expect(result).toEqual({ pin: pgState.storedSecret, created: true });
		expect(result.pin).toMatch(/^\d{6}$/);
		expect(
			pgState.queries.some((query) =>
				query.text.includes("vault.update_secret"),
			),
		).toBe(true);
	});

	it("fails closed (no write) when the vault read errors", async () => {
		rpcMock.mockResolvedValue({ data: null, error: { message: "boom" } });

		await expect(
			resolveOrCreateWorkspacePhonePin({ workspaceId: WS, actorUserId: ACTOR }),
		).rejects.toThrow(/^vault_/);
		expect(pgState.queries).toEqual([]);
	});

	it("propagates a failed store and never returns an unstored PIN", async () => {
		pgState.failCreate = true;

		await expect(
			resolveOrCreateWorkspacePhonePin({ workspaceId: WS, actorUserId: ACTOR }),
		).rejects.toThrow("pg_create_failed");
		expect(pgState.queries.map((query) => query.text.trim())).toContain(
			"rollback",
		);
	});

	it("throws meta_phone_pin_unavailable when the stored PIN cannot be read back", async () => {
		rpcMock.mockResolvedValue({ data: null, error: null });

		await expect(
			resolveOrCreateWorkspacePhonePin({ workspaceId: WS, actorUserId: ACTOR }),
		).rejects.toThrow("meta_phone_pin_unavailable");
		expect(pgState.storedSecret).toMatch(/^\d{6}$/);
		const writes = pgState.queries.length;
		await expect(
			resolveOrCreateWorkspacePhonePin({ workspaceId: WS }),
		).rejects.toThrow("meta_phone_pin_unavailable");
		expect(pgState.queries).toHaveLength(writes);
		expect(pinClaims.size).toBe(1);
	});
});
