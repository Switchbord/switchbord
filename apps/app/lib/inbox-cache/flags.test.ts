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
		delete process.env.NEXT_PUBLIC_INBOX_BRIDGE_ENABLED;
		delete process.env.NEXT_PUBLIC_INBOX_BRIDGE_PAYLOAD_DIRECT;
		const flags = getInboxCacheFlags();
		expect(flags.enabled).toBe(true);
		expect(flags.metrics).toBe(true);
		expect(flags.bridgeEnabled).toBe(false);
		expect(flags.bridgePayloadDirect).toBe(false);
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

	// BORD-512 P2-C-1: bridge gate defaults OFF; only opt-in via the env
	// var or the runtime override flips it ON.
	it("bridgeEnabled defaults to false when env var unset", () => {
		delete process.env.NEXT_PUBLIC_INBOX_BRIDGE_ENABLED;
		const flags = getInboxCacheFlags();
		expect(flags.bridgeEnabled).toBe(false);
	});

	it("bridgeEnabled flips ON when NEXT_PUBLIC_INBOX_BRIDGE_ENABLED=true", () => {
		process.env.NEXT_PUBLIC_INBOX_BRIDGE_ENABLED = "true";
		const flags = getInboxCacheFlags();
		expect(flags.bridgeEnabled).toBe(true);
	});

	it("bridgeEnabled stays OFF for non-true values", () => {
		process.env.NEXT_PUBLIC_INBOX_BRIDGE_ENABLED = "yes";
		expect(getInboxCacheFlags().bridgeEnabled).toBe(false);
		process.env.NEXT_PUBLIC_INBOX_BRIDGE_ENABLED = "1";
		expect(getInboxCacheFlags().bridgeEnabled).toBe(false);
		process.env.NEXT_PUBLIC_INBOX_BRIDGE_ENABLED = "false";
		expect(getInboxCacheFlags().bridgeEnabled).toBe(false);
	});

	// BORD-782 P2-C-3: payload-direct bridge mode is a separate kill switch
	// from the bridge mount itself. Defaults OFF so server producers can roll
	// out envelopes before clients consume them.
	it("bridgePayloadDirect defaults to false when env var unset (BORD-782)", () => {
		delete process.env.NEXT_PUBLIC_INBOX_BRIDGE_PAYLOAD_DIRECT;
		expect(getInboxCacheFlags().bridgePayloadDirect).toBe(false);
	});

	it("bridgePayloadDirect flips ON when NEXT_PUBLIC_INBOX_BRIDGE_PAYLOAD_DIRECT=true (BORD-782)", () => {
		process.env.NEXT_PUBLIC_INBOX_BRIDGE_PAYLOAD_DIRECT = "true";
		expect(getInboxCacheFlags().bridgePayloadDirect).toBe(true);
	});

	it("bridgePayloadDirect stays OFF for non-true values (BORD-782)", () => {
		process.env.NEXT_PUBLIC_INBOX_BRIDGE_PAYLOAD_DIRECT = "yes";
		expect(getInboxCacheFlags().bridgePayloadDirect).toBe(false);
		process.env.NEXT_PUBLIC_INBOX_BRIDGE_PAYLOAD_DIRECT = "1";
		expect(getInboxCacheFlags().bridgePayloadDirect).toBe(false);
		process.env.NEXT_PUBLIC_INBOX_BRIDGE_PAYLOAD_DIRECT = "false";
		expect(getInboxCacheFlags().bridgePayloadDirect).toBe(false);
	});

	// BORD-780 P2-A: liveQuery gate defaults OFF; only opt-in via the env
	// var or the runtime override flips it ON.
	it("liveQuery defaults to false when env var unset (BORD-780)", () => {
		delete process.env.NEXT_PUBLIC_INBOX_LIVE_QUERY;
		expect(getInboxCacheFlags().liveQuery).toBe(false);
	});

	it("liveQuery flips ON when NEXT_PUBLIC_INBOX_LIVE_QUERY=true (BORD-780)", () => {
		process.env.NEXT_PUBLIC_INBOX_LIVE_QUERY = "true";
		expect(getInboxCacheFlags().liveQuery).toBe(true);
	});

	it("liveQuery stays OFF for non-true values (BORD-780)", () => {
		process.env.NEXT_PUBLIC_INBOX_LIVE_QUERY = "yes";
		expect(getInboxCacheFlags().liveQuery).toBe(false);
		process.env.NEXT_PUBLIC_INBOX_LIVE_QUERY = "1";
		expect(getInboxCacheFlags().liveQuery).toBe(false);
		process.env.NEXT_PUBLIC_INBOX_LIVE_QUERY = "false";
		expect(getInboxCacheFlags().liveQuery).toBe(false);
	});
});
