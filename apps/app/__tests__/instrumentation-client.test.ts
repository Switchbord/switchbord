import type { PostHog } from "posthog-js";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * instrumentation-client.ts loads posthog-js from its idle callback (through
 * `initializeAnalytics`), and PostHog calls made before that are replayed.
 */
const { client, initializeAnalytics, initializeSentry } = vi.hoisted(() => {
	const client = {
		capture: vi.fn(),
		identify: vi.fn(),
		register: vi.fn(),
	};
	return {
		client,
		initializeAnalytics: vi.fn(async () => client),
		initializeSentry: vi.fn(),
	};
});

vi.mock("@repo/analytics/instrumentation-client", () => ({
	initializeAnalytics,
}));
vi.mock("@repo/observability/client", () => ({
	initializeSentry,
	onRouterTransitionStart: vi.fn(),
}));

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe("instrumentation-client", () => {
	it("loads PostHog in the idle callback and replays earlier calls", async () => {
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_instrumentation_test");
		const idle: (() => void)[] = [];
		vi.stubGlobal(
			"requestIdleCallback",
			vi.fn((callback: () => void) => {
				idle.push(callback);
			}),
		);
		vi.resetModules();
		const facade = await import("@/lib/posthog");
		await import("../instrumentation-client");

		// Before the idle slot: nothing is loaded, calls are queued.
		facade.identifyPostHogUser("user-1", { email: "operator@example.test" });
		facade.capturePostHogEvent("early_event");
		expect(initializeAnalytics).not.toHaveBeenCalled();
		expect(idle).toHaveLength(1);

		idle[0]();
		// Returns the load the idle callback started (this init is not used).
		await facade.startPostHog(async () => null as PostHog | null);

		expect(initializeSentry).toHaveBeenCalledTimes(1);
		expect(initializeAnalytics).toHaveBeenCalledTimes(1);
		expect(client.identify).toHaveBeenCalledWith("user-1", {
			email: "operator@example.test",
			$email: "operator@example.test",
		});
		expect(client.capture).toHaveBeenCalledWith("early_event", undefined);
	});
});
