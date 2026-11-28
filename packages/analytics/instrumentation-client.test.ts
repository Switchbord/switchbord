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
vi.mock("posthog-js", () => ({ default: { init: initMock } }));

import { initializeAnalytics } from "./instrumentation-client";

const KEY = "phc_instrumentation_client_test";
const HOST = "https://eu.i.posthog.com";

beforeEach(() => {
	initMock.mockClear();
	vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", undefined);
	vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("initializeAnalytics", () => {
	it("initializes PostHog from the inlined NEXT_PUBLIC_* values", () => {
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", KEY);
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", HOST);

		initializeAnalytics();

		expect(initMock).toHaveBeenCalledWith(
			KEY,
			expect.objectContaining({
				api_host: HOST,
				autocapture: false,
				disable_session_recording: true,
			}),
		);
	});

	it("does nothing unless both the key and the host are set", () => {
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", KEY);
		initializeAnalytics();
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", undefined);
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", HOST);
		initializeAnalytics();
		expect(initMock).not.toHaveBeenCalled();
	});

	// keys(): key z.string().startsWith("phc_"), host z.url().
	it.each([
		["NEXT_PUBLIC_POSTHOG_KEY", "not-a-posthog-key", HOST],
		["NEXT_PUBLIC_POSTHOG_HOST", KEY, "not a url"],
	])("rejects an invalid %s with an error naming it", (name, key, host) => {
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", key);
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", host);
		expect(() => initializeAnalytics()).toThrow(name);
		expect(initMock).not.toHaveBeenCalled();
	});
});
