import { afterEach, describe, expect, it, vi } from "vitest";
import {
	clearAllTtlReadCaches,
	createTtlReadCache,
	MAX_READ_CACHE_TTL_MS,
	resolveReadCacheTtlMs,
} from "./read-cache";
import {
	createRequestScope,
	getRequestScope,
	instrumentedSupabaseFetch,
	memoizeInRequest,
	runInExistingOrNewRequestScope,
	runInRequestScope,
	snapshotRequestScope,
	trackSupabaseCall,
} from "./request-scope";

const call = (ms: number) =>
	trackSupabaseCall(() => new Promise((resolve) => setTimeout(resolve, ms)));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	clearAllTtlReadCaches();
});

describe("request scope (BORD-1088)", () => {
	it("counts calls and the longest time-sequential chain", async () => {
		const scope = createRequestScope("test");
		await runInRequestScope(scope, async () => {
			await call(2); // wave 1
			await Promise.all([
				call(2),
				call(6),
				(async () => {
					await call(2); // wave 2
					await call(2); // wave 3 (overlaps the 6 ms call of wave 2)
				})(),
			]);
			await call(1); // wave 4
		});
		const snapshot = snapshotRequestScope(scope);
		expect(snapshot.supabaseCalls).toBe(6);
		expect(snapshot.supabaseWaves).toBe(4);
		expect(snapshot.supabaseBusyMs).toBeGreaterThan(0);
	});

	it("is a passthrough without a scope", async () => {
		const fetchMock = vi.fn(async () => new Response("[]"));
		vi.stubGlobal("fetch", fetchMock);
		expect(getRequestScope()).toBeUndefined();
		await instrumentedSupabaseFetch("http://db.test/rest/v1/x");
		expect(fetchMock).toHaveBeenCalledWith(
			"http://db.test/rest/v1/x",
			undefined,
		);
		const load = vi.fn(async () => 1);
		await memoizeInRequest("k", load);
		await memoizeInRequest("k", load);
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("counts fetches made through the instrumented fetch", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("[]")),
		);
		const scope = createRequestScope("test");
		await runInRequestScope(scope, () =>
			Promise.all([
				instrumentedSupabaseFetch("http://db.test/a"),
				instrumentedSupabaseFetch("http://db.test/b"),
			]),
		);
		expect(scope.supabaseCalls).toBe(2);
		expect(scope.supabaseWaves).toBe(1);
	});

	it("memoises per request and forgets rejected loads", async () => {
		const scope = createRequestScope("test");
		await runInRequestScope(scope, async () => {
			const load = vi.fn(async () => ({ value: 1 }));
			const [a, b] = await Promise.all([
				memoizeInRequest("k", load),
				memoizeInRequest("k", load),
			]);
			expect(a).toBe(b);
			expect(load).toHaveBeenCalledTimes(1);

			const failing = vi
				.fn<() => Promise<number>>()
				.mockRejectedValueOnce(new Error("boom"))
				.mockResolvedValueOnce(2);
			await expect(memoizeInRequest("f", failing)).rejects.toThrow("boom");
			await expect(memoizeInRequest("f", failing)).resolves.toBe(2);
		});
		// A new request does not see the previous request's memo.
		const other = createRequestScope("other");
		const load = vi.fn(async () => 3);
		await runInRequestScope(other, () => memoizeInRequest("k", load));
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("nested entry points join the active scope", async () => {
		const outer = createRequestScope("outer");
		await runInRequestScope(outer, () =>
			runInExistingOrNewRequestScope(
				() => createRequestScope("inner"),
				async (scope) => {
					expect(scope).toBe(outer);
					await call(1);
				},
			),
		);
		expect(outer.supabaseCalls).toBe(1);
	});
});

describe("TTL read cache (BORD-1097)", () => {
	it("is off unless the TTL env var is a positive number, and is clamped", () => {
		expect(resolveReadCacheTtlMs(undefined)).toBe(0);
		expect(resolveReadCacheTtlMs("")).toBe(0);
		expect(resolveReadCacheTtlMs("0")).toBe(0);
		expect(resolveReadCacheTtlMs("-5")).toBe(0);
		expect(resolveReadCacheTtlMs("abc")).toBe(0);
		expect(resolveReadCacheTtlMs("15000")).toBe(15000);
		expect(resolveReadCacheTtlMs("999999")).toBe(MAX_READ_CACHE_TTL_MS);
	});

	it("reads through when off (default)", async () => {
		const cache = createTtlReadCache<number>({
			ttlEnvVar: "TEST_CACHE_TTL_MS",
		});
		const load = vi.fn(async () => 1);
		await cache.get("ws-1", load);
		await cache.get("ws-1", load);
		expect(load).toHaveBeenCalledTimes(2);
		expect(cache.size).toBe(0);
	});

	it("serves hits within the TTL, per key, and reloads after expiry", async () => {
		vi.stubEnv("TEST_CACHE_TTL_MS", "1000");
		let now = 0;
		const cache = createTtlReadCache<string>({
			ttlEnvVar: "TEST_CACHE_TTL_MS",
			now: () => now,
		});
		const load = vi.fn(async () => `v${load.mock.calls.length}`);
		expect(await cache.get("ws-1", load)).toBe("v1");
		expect(await cache.get("ws-1", load)).toBe("v1");
		expect(await cache.get("ws-2", load)).toBe("v2");
		now = 1001;
		expect(await cache.get("ws-1", load)).toBe("v3");
		expect(load).toHaveBeenCalledTimes(3);
	});

	it("evicts rejected loads and bounds the entry count", async () => {
		vi.stubEnv("TEST_CACHE_TTL_MS", "1000");
		const cache = createTtlReadCache<number>({
			ttlEnvVar: "TEST_CACHE_TTL_MS",
			maxEntries: 2,
		});
		await expect(
			cache.get("bad", async () => {
				throw new Error("down");
			}),
		).rejects.toThrow("down");
		await expect(cache.get("bad", async () => 7)).resolves.toBe(7);
		await cache.get("a", async () => 1);
		await cache.get("b", async () => 2);
		expect(cache.size).toBe(2);
	});

	it("does not keep a value shouldCache refuses (a degraded read)", async () => {
		vi.stubEnv("TEST_CACHE_TTL_MS", "1000");
		const cache = createTtlReadCache<{ degraded: boolean }>({
			ttlEnvVar: "TEST_CACHE_TTL_MS",
			shouldCache: (value) => !value.degraded,
		});
		const load = vi
			.fn<() => Promise<{ degraded: boolean }>>()
			.mockResolvedValueOnce({ degraded: true })
			.mockResolvedValue({ degraded: false });
		expect(await cache.get("ws-1", load)).toEqual({ degraded: true });
		// The degraded value went to its caller but was not kept.
		expect(await cache.get("ws-1", load)).toEqual({ degraded: false });
		expect(await cache.get("ws-1", load)).toEqual({ degraded: false });
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("a fixed ttlMs is on without any env var and is not clamped", async () => {
		let now = 0;
		const cache = createTtlReadCache<string>({
			ttlMs: 5 * 60_000,
			now: () => now,
		});
		const load = vi.fn(async () => `v${load.mock.calls.length}`);
		expect(await cache.get("user-1", load)).toBe("v1");
		now = MAX_READ_CACHE_TTL_MS + 1;
		expect(await cache.get("user-1", load)).toBe("v1");
		now = 5 * 60_000 + 1;
		expect(await cache.get("user-1", load)).toBe("v2");
		expect(load).toHaveBeenCalledTimes(2);
	});
});
