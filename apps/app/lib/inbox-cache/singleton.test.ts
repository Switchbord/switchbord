// BORD-512/BORD-513 P1: getInboxCacheStore() returns the same instance
// for the lifetime of the tab. Tests can drop the cached instance via
// resetInboxCacheStoreForTests().

import "fake-indexeddb/auto";

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
	getInboxCacheStore,
	resetInboxCacheStoreForTests,
} from "./create-store";

describe("getInboxCacheStore singleton", () => {
	// getInboxCacheStore() starts a lazy `import("./dexie-store")` (then
	// "./posthog") that these synchronous tests never await. On a slow
	// machine the file's environment was torn down before that import
	// loaded: three Vitest `EnvironmentTeardownError`s ("Cannot load
	// .../dexie/import-wrapper.mjs ... after the environment was torn
	// down") failed the switchbord-app Vercel build of PR #1620. Loading
	// both modules up front makes the lazy import resolve from the module
	// cache, so nothing is loaded after teardown.
	beforeAll(async () => {
		await import("./dexie-store");
		await import("./posthog");
	});

	afterEach(() => {
		resetInboxCacheStoreForTests();
	});

	it("returns the same instance across two calls", () => {
		const first = getInboxCacheStore();
		const second = getInboxCacheStore();
		expect(second).toBe(first);
	});

	it("returns a fresh instance after resetInboxCacheStoreForTests()", () => {
		const first = getInboxCacheStore();
		resetInboxCacheStoreForTests();
		const second = getInboxCacheStore();
		expect(second).not.toBe(first);
	});
});
