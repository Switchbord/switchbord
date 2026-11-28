import { readFileSync } from "node:fs";
import path from "node:path";
import type { PostHog } from "posthog-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * posthog-js loads with a dynamic import from the idle-time init, behind the
 * queueing facade in lib/posthog.ts. Calls made before it has loaded must be
 * replayed after init, in order, not dropped.
 */
const POSTHOG_KEY = "phc_facade_test";

const fakeClient = () => {
	const calls: unknown[][] = [];
	const record =
		(name: string) =>
		(...args: unknown[]) => {
			calls.push([name, ...args]);
		};
	const client = {
		capture: vi.fn(record("capture")),
		identify: vi.fn(record("identify")),
		register: vi.fn(record("register")),
		unregister: vi.fn(record("unregister")),
		reset: vi.fn(record("reset")),
	};
	return { client: client as unknown as PostHog, calls };
};

// lib/posthog.ts reads the key at module load, so load it fresh per test.
const loadFacade = async () => {
	vi.resetModules();
	return import("./posthog");
};

beforeEach(() => {
	vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", POSTHOG_KEY);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("PostHog facade", () => {
	it("queues calls made before posthog-js loads and replays them in order", async () => {
		const facade = await loadFacade();
		const { client, calls } = fakeClient();

		facade.setPostHogWorkspaceId("00000000-0000-4000-8000-0000000000aa");
		facade.identifyPostHogUser("user-1", { email: "operator@example.test" });
		facade.posthog.register({ fp_visitor_id: "fp-1" });
		facade.capturePostHogEvent("inbox_opened", { source: "test" });
		expect(calls).toEqual([]);

		let resolveLoad: (loaded: PostHog) => void = () => {};
		const started = facade.startPostHog(
			() =>
				new Promise<PostHog>((resolve) => {
					resolveLoad = resolve;
				}),
		);
		// Still loading: keep queueing.
		facade.capturePostHogEvent("still_loading");
		expect(calls).toEqual([]);

		resolveLoad(client);
		await expect(started).resolves.toBe(client);

		expect(calls).toEqual([
			["register", { workspace_id: "00000000-0000-4000-8000-0000000000aa" }],
			[
				"identify",
				"user-1",
				{ email: "operator@example.test", $email: "operator@example.test" },
			],
			["register", { fp_visitor_id: "fp-1" }],
			["capture", "inbox_opened", { source: "test" }],
			["capture", "still_loading", undefined],
		]);

		// Loaded: calls go straight through, and the queue is empty.
		facade.resetPostHogUser();
		expect(calls.at(-1)).toEqual(["reset"]);
		expect(calls).toHaveLength(6);
	});

	it("identify still sends $email and the fingerprint super-properties", async () => {
		const facade = await loadFacade();
		const { client } = fakeClient();
		await facade.startPostHog(async () => client);

		facade.identifyPostHogUser("user-2", { email: "a@example.test" });
		facade.posthog.identify("user-2", { fp_visitor_id: "fp-2" });
		facade.identifyPostHogUser("user-2");

		expect(client.identify).toHaveBeenNthCalledWith(1, "user-2", {
			email: "a@example.test",
			$email: "a@example.test",
		});
		expect(client.identify).toHaveBeenNthCalledWith(2, "user-2", {
			fp_visitor_id: "fp-2",
		});
		expect(client.identify).toHaveBeenNthCalledWith(3, "user-2", undefined);
	});

	it("loads posthog-js once", async () => {
		const facade = await loadFacade();
		const { client } = fakeClient();
		const init = vi.fn(async () => client);
		const first = facade.startPostHog(init);
		const second = facade.startPostHog(init);
		expect(second).toBe(first);
		await first;
		expect(init).toHaveBeenCalledTimes(1);
	});

	it("drops the queue, and stops queueing, when PostHog does not load", async () => {
		for (const init of [
			async () => null,
			async () => {
				throw new Error("chunk load failed");
			},
		]) {
			const facade = await loadFacade();
			facade.capturePostHogEvent("before");
			await expect(facade.startPostHog(init)).resolves.toBeNull();
			facade.capturePostHogEvent("after");
			const { client, calls } = fakeClient();
			// Nothing was kept for a later client.
			await expect(facade.startPostHog(async () => client)).resolves.toBeNull();
			expect(calls).toEqual([]);
		}
	});

	it("bounds the queue while posthog-js has not loaded", async () => {
		const facade = await loadFacade();
		for (let index = 0; index < facade.MAX_QUEUED_POSTHOG_CALLS + 50; index++) {
			facade.capturePostHogEvent(`event-${index}`);
		}
		const { client, calls } = fakeClient();
		await facade.startPostHog(async () => client);
		expect(calls).toHaveLength(facade.MAX_QUEUED_POSTHOG_CALLS);
		expect(calls[0]).toEqual(["capture", "event-0", undefined]);
	});

	it("does nothing without a PostHog key", async () => {
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "");
		const facade = await loadFacade();
		facade.capturePostHogEvent("ignored");
		const { client, calls } = fakeClient();
		await facade.startPostHog(async () => client);
		expect(calls).toEqual([]);
	});

	it("has no static posthog-js import on the client path", () => {
		const repo = path.resolve(import.meta.dirname, "../../..");
		const staticImport = /^import\s+(?!type\b)[^;]*from\s+["']posthog-js["']/m;
		for (const file of [
			"apps/app/lib/posthog.ts",
			"apps/app/instrumentation-client.ts",
			"packages/analytics/instrumentation-client.ts",
		]) {
			expect(readFileSync(path.join(repo, file), "utf8"), file).not.toMatch(
				staticImport,
			);
		}
	});
});
