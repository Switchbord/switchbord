import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getInboxCacheFlags } from "./flags";

describe("getInboxCacheFlags", () => {
	const originalEnv = process.env;
	beforeEach(() => {
		process.env = { ...originalEnv };
	});
	afterEach(() => {
		process.env = originalEnv;
	});

	it("defaults to cache mode (enabled + metrics ON) when no env vars set", () => {
		delete process.env.NEXT_PUBLIC_INBOX_REALTIME_MODE;
		delete process.env.NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED;
		delete process.env.NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS;
		const flags = getInboxCacheFlags();
		expect(flags.enabled).toBe(true);
		expect(flags.metrics).toBe(true);
	});

	it("respects broadcast mode", () => {
		process.env.NEXT_PUBLIC_INBOX_REALTIME_MODE = "broadcast";
		const flags = getInboxCacheFlags();
		expect(flags.enabled).toBe(false);
		expect(flags.metrics).toBe(false);
	});

	it("respects cache mode", () => {
		process.env.NEXT_PUBLIC_INBOX_REALTIME_MODE = "cache";
		const flags = getInboxCacheFlags();
		expect(flags.enabled).toBe(true);
		expect(flags.metrics).toBe(true);
	});

	it("respects full mode", () => {
		process.env.NEXT_PUBLIC_INBOX_REALTIME_MODE = "full";
		const flags = getInboxCacheFlags();
		expect(flags.enabled).toBe(true);
		expect(flags.metrics).toBe(true);
	});

	it("respects legacy ENABLED=false override even in cache mode", () => {
		process.env.NEXT_PUBLIC_INBOX_REALTIME_MODE = "cache";
		process.env.NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED = "false";
		const flags = getInboxCacheFlags();
		expect(flags.enabled).toBe(false);
	});

	it("respects legacy METRICS=false override even in cache mode", () => {
		process.env.NEXT_PUBLIC_INBOX_REALTIME_MODE = "cache";
		process.env.NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS = "false";
		const flags = getInboxCacheFlags();
		expect(flags.metrics).toBe(false);
	});
});
