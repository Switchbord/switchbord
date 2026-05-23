// BORD-512/BORD-513 P1: getInboxCacheStore() returns the same instance
// for the lifetime of the tab. Tests can drop the cached instance via
// resetInboxCacheStoreForTests().

import "fake-indexeddb/auto";

import { afterEach, describe, expect, it } from "vitest";
import {
	getInboxCacheStore,
	resetInboxCacheStoreForTests,
} from "./create-store";

describe("getInboxCacheStore singleton", () => {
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
