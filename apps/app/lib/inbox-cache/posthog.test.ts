import type { PostHog } from "posthog-js";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Inbox cache telemetry used to read `window.posthog`, which the npm
 * posthog-js build never sets, so every inbox_cache_* and bridge event was
 * dropped. It now goes through the PostHog facade, which queues events until
 * posthog-js has loaded.
 */
const loadModules = async () => {
	vi.resetModules();
	const facade = await import("@/lib/posthog");
	const telemetry = await import("./posthog");
	return { facade, telemetry };
};

afterEach(() => {
	vi.unstubAllEnvs();
	delete (window as { posthog?: unknown }).posthog;
});

describe("inbox cache telemetry", () => {
	it("sends cache and bridge events through the PostHog facade", async () => {
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_inbox_cache_test");
		// Not consulted any more: posthog-js never sets it.
		const windowCapture = vi.fn();
		(window as { posthog?: unknown }).posthog = { capture: windowCapture };
		const { facade, telemetry } = await loadModules();

		// Before posthog-js has loaded: queued.
		telemetry.captureCacheEvent("inbox_cache_hit", { workspace_id: "ws-1" });
		telemetry.captureCacheClearEvent({
			reason: "schema_bump",
		} as never);

		const capture = vi.fn();
		await facade.startPostHog(async () => ({ capture }) as unknown as PostHog);

		// After: straight through.
		telemetry.captureBridgeDispatch({
			workspace_id: "ws-1",
			conversation_id: "conv-1",
			latency_ms: 12,
			queue_wait_ms: 2,
			sync_ms: 10,
			outcome: "ok",
			payload_present: true,
			payload_applied: true,
			fallback_used: false,
			sync_status: "synced",
		});
		telemetry.captureBridgeQueueDrop({
			workspace_id: "ws-1",
			conversation_id: "conv-1",
			queue_depth: 5,
			in_flight: 2,
		});
		telemetry.captureBridgeLruEvict({
			workspace_id: "ws-1",
			conversation_id: "conv-1",
			map_size: 512,
		});

		expect(capture.mock.calls.map(([name]) => name)).toEqual([
			"inbox_cache_hit",
			"inbox_cache_clear",
			telemetry.INBOX_CACHE_BRIDGE_DISPATCH_EVENT,
			telemetry.INBOX_CACHE_BRIDGE_QUEUE_DROP_EVENT,
			telemetry.INBOX_CACHE_BRIDGE_LRU_EVICT_EVENT,
		]);
		expect(capture.mock.calls[0]).toEqual([
			"inbox_cache_hit",
			{ workspace_id: "ws-1" },
		]);
		expect(windowCapture).not.toHaveBeenCalled();
	});

	it("never throws into the inbox when the SDK throws", async () => {
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_inbox_cache_test");
		const { facade, telemetry } = await loadModules();
		await facade.startPostHog(
			async () =>
				({
					capture: () => {
						throw new Error("sdk failure");
					},
				}) as unknown as PostHog,
		);
		expect(() => telemetry.captureCacheEvent("inbox_cache_miss")).not.toThrow();
	});
});
