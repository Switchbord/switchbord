import { afterEach, describe, expect, it, vi } from "vitest";
import {
	APP_PACKAGE_VERSION,
	getAppVersionTag,
	resolveAppBuildId,
} from "./app-version";

const clearVersionEnv = () => {
	vi.stubEnv("BUILD_VERSION", "");
	vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
	vi.stubEnv("RAILWAY_GIT_COMMIT_SHA", "");
	vi.stubEnv("GITHUB_SHA", "");
	vi.stubEnv("npm_package_version", "");
};

describe("app-version", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("includes the package version in the app version tag", () => {
		clearVersionEnv();

		expect(getAppVersionTag()).toBe(`${APP_PACKAGE_VERSION}+dev`);
	});

	it("prefers explicit BUILD_VERSION", () => {
		clearVersionEnv();
		vi.stubEnv("BUILD_VERSION", "release-20260502-abcdef");
		vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "0123456789abcdef");

		expect(resolveAppBuildId()).toBe("release-2026");
	});

	it("uses a short Vercel git sha when no explicit build version exists", () => {
		clearVersionEnv();
		vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "0123456789abcdef");

		expect(resolveAppBuildId()).toBe("0123456789ab");
	});

	it("falls back to dev when deployment env vars are absent", () => {
		clearVersionEnv();

		expect(resolveAppBuildId()).toBe("dev");
	});
});
