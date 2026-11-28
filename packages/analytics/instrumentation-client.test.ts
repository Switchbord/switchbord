/**
 * The browser PostHog init must not load keys() (createEnv + zod): it runs on
 * every route, so zod (~264 KB raw) shipped to all of them, sign-in included.
 * Importing any of these modules from instrumentation-client.ts fails this file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { initMock } = vi.hoisted(() => ({ initMock: vi.fn() }));

vi.mock("zod", () => {
	throw new Error("the browser analytics init must not import zod");
});
vi.mock("@t3-oss/env-nextjs", () => {
	throw new Error("the browser analytics init must not import createEnv");
});
vi.mock("./keys", () => {
	throw new Error("the browser analytics init must not import keys()");
});
vi.mock("posthog-js", () => {
	const posthog = { init: initMock, register: vi.fn() };
	return { default: posthog, posthog };
});

import { initializeAnalytics } from "./instrumentation-client";

const KEY = "phc_instrumentation_client_test";
const HOST = "https://eu.i.posthog.com";

beforeEach(() => {
	initMock.mockClear();
	vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", undefined);
	vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", undefined);
	vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("initializeAnalytics", () => {
	it("initializes PostHog from the inlined NEXT_PUBLIC_* values", async () => {
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", KEY);
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", HOST);

		await initializeAnalytics();

		expect(initMock).toHaveBeenCalledWith(
			KEY,
			expect.objectContaining({
				api_host: HOST,
				autocapture: false,
				disable_session_recording: true,
			}),
		);
	});

	it("does nothing unless both the key and the host are set", async () => {
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", KEY);
		await expect(initializeAnalytics()).resolves.toBeNull();
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", undefined);
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", HOST);
		await expect(initializeAnalytics()).resolves.toBeNull();
		expect(initMock).not.toHaveBeenCalled();
	});

	// keys(): key z.string().startsWith("phc_"), host z.url().
	it.each([
		["NEXT_PUBLIC_POSTHOG_KEY", "not-a-posthog-key", HOST],
		["NEXT_PUBLIC_POSTHOG_HOST", KEY, "not a url"],
	])("rejects an invalid %s with an error naming it", async (name, key, host) => {
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", key);
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", host);
		await expect(initializeAnalytics()).rejects.toThrow(name);
		expect(initMock).not.toHaveBeenCalled();
	});
});
