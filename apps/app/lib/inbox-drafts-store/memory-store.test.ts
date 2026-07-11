import { describe, expect, it } from "vitest";
import { MemoryInboxDraftsStore } from "./memory-store";

describe("MemoryInboxDraftsStore", () => {
	it("returns undefined for a missing conversation", async () => {
		const store = new MemoryInboxDraftsStore();
		expect(await store.getDraft("missing")).toBeUndefined();
	});

	it("roundtrips a setDraft → getDraft", async () => {
		const store = new MemoryInboxDraftsStore();
		await store.setDraft("conv-1", "hello");
		expect(await store.getDraft("conv-1")).toBe("hello");
	});

	it("setDraft overwrites a previous value", async () => {
		const store = new MemoryInboxDraftsStore();
		await store.setDraft("conv-1", "first");
		await store.setDraft("conv-1", "second");
		expect(await store.getDraft("conv-1")).toBe("second");
	});

	it("clearDraft removes the entry", async () => {
		const store = new MemoryInboxDraftsStore();
		await store.setDraft("conv-1", "to clear");
		await store.clearDraft("conv-1");
		expect(await store.getDraft("conv-1")).toBeUndefined();
	});

	it("clearDraft is a no-op for missing keys", async () => {
		const store = new MemoryInboxDraftsStore();
		await store.clearDraft("never-existed");
		expect(await store.getDraft("never-existed")).toBeUndefined();
	});

	it("listAllDrafts returns the full map", async () => {
		const store = new MemoryInboxDraftsStore();
		await store.setDraft("conv-1", "alpha");
		await store.setDraft("conv-2", "beta");
		expect(await store.listAllDrafts()).toEqual({
			"conv-1": "alpha",
			"conv-2": "beta",
		});
	});

	it("listAllDrafts is independent across store instances", async () => {
		const a = new MemoryInboxDraftsStore();
		await a.setDraft("conv-1", "alpha");
		const b = new MemoryInboxDraftsStore();
		expect(await b.listAllDrafts()).toEqual({});
	});
});
