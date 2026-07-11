import "fake-indexeddb/auto";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DexieInboxDraftsStore } from "./dexie-store";

let dbCounter = 0;
const uniqueDbName = () => `inbox-drafts-test-${dbCounter++}-${Date.now()}`;

describe("DexieInboxDraftsStore", () => {
	let store: DexieInboxDraftsStore;

	beforeEach(() => {
		store = new DexieInboxDraftsStore({ dbName: uniqueDbName() });
	});

	afterEach(async () => {
		// Best-effort cleanup; the unique dbName + fake-indexeddb's
		// per-worker isolation already keeps state from leaking
		// between cases, but explicitly closing matches the
		// cache-store test style.
		store = new DexieInboxDraftsStore({ dbName: uniqueDbName() });
	});

	it("returns undefined for a missing conversation", async () => {
		expect(await store.getDraft("missing")).toBeUndefined();
	});

	it("roundtrips a setDraft → getDraft", async () => {
		await store.setDraft("conv-1", "hello world");
		expect(await store.getDraft("conv-1")).toBe("hello world");
	});

	it("setDraft overwrites a previous value", async () => {
		await store.setDraft("conv-1", "first");
		await store.setDraft("conv-1", "second");
		expect(await store.getDraft("conv-1")).toBe("second");
	});

	it("clearDraft removes the entry", async () => {
		await store.setDraft("conv-1", "to clear");
		await store.clearDraft("conv-1");
		expect(await store.getDraft("conv-1")).toBeUndefined();
	});

	it("listAllDrafts returns the full map", async () => {
		await store.setDraft("conv-1", "alpha");
		await store.setDraft("conv-2", "beta");
		await store.setDraft("conv-3", "gamma");
		expect(await store.listAllDrafts()).toEqual({
			"conv-1": "alpha",
			"conv-2": "beta",
			"conv-3": "gamma",
		});
	});

	it("listAllDrafts is independent across store instances", async () => {
		await store.setDraft("conv-1", "alpha");
		// A new instance with a fresh DB should see nothing — the
		// singleton + lazy-import pattern means each store has its
		// own database.
		const other = new DexieInboxDraftsStore({ dbName: uniqueDbName() });
		expect(await other.listAllDrafts()).toEqual({});
		// And the original is unaffected.
		expect(await store.listAllDrafts()).toEqual({ "conv-1": "alpha" });
	});

	it("recovers from a Dexie open failure: deletes the DB and recreates it", async () => {
		const dbName = uniqueDbName();
		// Create the database at a FUTURE version (99). When our
		// store opens it (declaring v1), Dexie raises a
		// VersionError, which is the trigger for
		// recoverFromOpenFailure.
		const Dexie = (await import("dexie")).default;
		const futureDb = new Dexie(dbName);
		futureDb.version(99).stores({
			drafts: "&conversationId",
		});
		await futureDb.open();
		futureDb.close();

		const recovered = new DexieInboxDraftsStore({ dbName });
		// A normal call exercises ensureReady → open() fails →
		// recoverFromOpenFailure → retry open() succeeds.
		// Catch in case recovery itself surfaces an error
		// (some fake-indexeddb builds wrap VersionError
		// differently). Surface the error class so a test
		// failure tells us why.
		try {
			await recovered.setDraft("conv-1", "after recovery");
		} catch (error) {
			throw new Error(
				`expected setDraft to succeed via recovery; ` +
					`got error: ${(error as Error)?.name ?? "?"} / ` +
					`${(error as Error)?.message ?? error}`,
			);
		}

		// The retried write should have landed on the fresh
		// database.
		expect(await recovered.getDraft("conv-1")).toBe("after recovery");
	});
});
