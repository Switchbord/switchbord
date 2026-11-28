/**
 * posthog-js is loaded by `initializeAnalytics`, with a dynamic import, instead
 * of being imported statically: it is the idle-time init, so a static import
 * only put the SDK (~181 KB raw) in every route's first-load JS.
 *
 * It also registers the Sentry <-> PostHog super-properties after init. They
 * lived in apps/app `initPostHog`, which nothing called, so they were never
 * registered.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { calls, initMock, registerMock, posthogJsLoads } = vi.hoisted(() => {
	const calls: string[] = [];
	return {
		calls,
		initMock: vi.fn(() => {
			calls.push("init");
		}),
		registerMock: vi.fn(() => {
			calls.push("register");
		}),
		posthogJsLoads: { count: 0 },
	};
});

vi.mock("posthog-js", () => {
	posthogJsLoads.count += 1;
	const posthog = { init: initMock, register: registerMock };
	return { default: posthog, posthog };
});

import { initializeAnalytics } from "./instrumentation-client";

const KEY = "phc_initialize_analytics_test";
const HOST = "https://eu.i.posthog.com";
// Synthetic DSN: https://<public key>@<host>/<project id>
const SENTRY_DSN = "https://publickey000@sentry.example.test/4500000000000001";

beforeEach(() => {
	calls.length = 0;
	initMock.mockClear();
	registerMock.mockClear();
	vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", undefined);
	vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", undefined);
	vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

const configure = () => {
	vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", KEY);
	vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", HOST);
};

describe("initializeAnalytics", () => {
	it("imports posthog-js only when it runs, then initializes and returns it", async () => {
		expect(posthogJsLoads.count).toBe(0);
		configure();

		const client = await initializeAnalytics();

		expect(posthogJsLoads.count).toBe(1);
		expect(client).toEqual({ init: initMock, register: registerMock });
		expect(initMock).toHaveBeenCalledWith(
			KEY,
			expect.objectContaining({
				api_host: HOST,
				autocapture: false,
				disable_session_recording: true,
			}),
		);
	});

	it("resolves null without initializing when PostHog is not configured", async () => {
		vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", KEY);
		vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", SENTRY_DSN);
		await expect(initializeAnalytics()).resolves.toBeNull();
		expect(initMock).not.toHaveBeenCalled();
		expect(registerMock).not.toHaveBeenCalled();
	});

	it("registers the Sentry super-properties after init", async () => {
		configure();
		vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", SENTRY_DSN);

		await initializeAnalytics();

		expect(calls).toEqual(["init", "register"]);
		expect(registerMock).toHaveBeenCalledWith({
			$sentry_dsn: SENTRY_DSN,
			$sentry_organization: "switchbord",
			$sentry_project_id: "4500000000000001",
		});
	});

	it("leaves out a project id that is not numeric, and registers nothing without a DSN", async () => {
		configure();
		vi.stubEnv(
			"NEXT_PUBLIC_SENTRY_DSN",
			"https://publickey000@sentry.example.test/",
		);
		await initializeAnalytics();
		expect(registerMock).toHaveBeenCalledWith({
			$sentry_dsn: "https://publickey000@sentry.example.test/",
			$sentry_organization: "switchbord",
		});

		registerMock.mockClear();
		vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", undefined);
		await initializeAnalytics();
		expect(registerMock).not.toHaveBeenCalled();
	});

	it("has no static posthog-js import", () => {
		const source = readFileSync(
			path.join(__dirname, "instrumentation-client.ts"),
			"utf8",
		);
		expect(source).not.toMatch(
			/^import\s+(?!type\b)[^;]*from\s+["']posthog-js["']/m,
		);
	});
});
