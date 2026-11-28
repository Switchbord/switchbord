import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	MAX_PERSISTED_DRAFT_SEEDS,
	MAX_PERSISTED_SOFT_DELETED_IDS,
} from "@/lib/inbox-persist-storage";

// Replace the real Dexie store with an in-memory fake BEFORE
// importing the inbox-store module. The factory's
// `getInboxDraftsStore()` returns this same fake on every call, so
// the test can inspect `fake.setDraft.mock.calls` and assert that
// the zustand mutator fired the expected async write.
const fakeDraftsStore = {
	getDraft: vi.fn<(conversationId: string) => Promise<string | undefined>>(),
	setDraft: vi.fn<(conversationId: string, body: string) => Promise<void>>(),
	clearDraft: vi.fn<(conversationId: string) => Promise<void>>(),
	listAllDrafts: vi.fn<() => Promise<Record<string, string>>>(async () => ({})),
};

vi.mock("@/lib/inbox-drafts-store", () => ({
	getInboxDraftsStore: () => fakeDraftsStore,
	isIndexedDBAvailable: () => true,
	resetInboxDraftsStoreForTests: () => {},
}));

// Importing AFTER vi.mock so the module picks up the mocked
// getInboxDraftsStore.
const {
	DRAFT_WRITE_DEBOUNCE_MS,
	DRAFT_WRITE_MAX_WAIT_MS,
	flushPendingInboxDraftWrites,
	mergeInboxFilters,
	useInboxStore,
	rehydrateInboxDrafts,
} = await import("./inbox-store");

type RehydrateInboxDraftsFn = typeof rehydrateInboxDrafts;

const resetStore = () => {
	// Drop debounced draft writes left by the previous case before the
	// mocks are reset, so they cannot land in the next one.
	flushPendingInboxDraftWrites();
	// Wipe state between cases. setState with the initial values
	// keeps subscribers (and any internal refs) intact — using
	// `useInboxStore = create(...)` again would create a brand-new
	// store and break the test's handle.
	useInboxStore.setState({
		drafts: {},
		draftSeeds: {},
		selectedTemplateIds: {},
		filters: {
			assignedToMe: false,
			assigneeIds: [],
			campaignIds: [],
			labelIds: [],
			groupsOnly: false,
			showArchived: false,
		},
		softDeletedMessageIds: {},
		pendingAssignments: {},
	});
	fakeDraftsStore.getDraft.mockReset();
	fakeDraftsStore.setDraft.mockReset();
	fakeDraftsStore.clearDraft.mockReset();
	fakeDraftsStore.listAllDrafts.mockReset();
	// Always return a resolved promise so the `.catch` chain on
	// the mutator side is safe to call — the production code
	// does `getInboxDraftsStore().setDraft(...).catch(...)` and
	// would throw if the mock returned undefined.
	fakeDraftsStore.getDraft.mockResolvedValue(undefined);
	fakeDraftsStore.setDraft.mockResolvedValue(undefined);
	fakeDraftsStore.clearDraft.mockResolvedValue(undefined);
	fakeDraftsStore.listAllDrafts.mockResolvedValue({});
};

beforeEach(() => {
	resetStore();
});

afterEach(() => {
	resetStore();
});

describe("useInboxStore — drafts", () => {
	it("setDraft mutates the in-memory drafts synchronously", () => {
		useInboxStore.getState().setDraft("conv-1", "hello");
		expect(useInboxStore.getState().drafts).toEqual({
			"conv-1": "hello",
		});
		expect(useInboxStore.getState().getDraft("conv-1")).toBe("hello");
	});

	it("setDraft fires a Dexie write once typing pauses (frontend audit #7)", async () => {
		vi.useFakeTimers();
		try {
			fakeDraftsStore.setDraft.mockResolvedValueOnce();
			useInboxStore.getState().setDraft("conv-1", "h");
			useInboxStore.getState().setDraft("conv-1", "he");
			useInboxStore.getState().setDraft("conv-1", "hello");
			// In memory right away, in IndexedDB after the debounce.
			expect(useInboxStore.getState().drafts["conv-1"]).toBe("hello");
			expect(fakeDraftsStore.setDraft).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(DRAFT_WRITE_DEBOUNCE_MS);
			expect(fakeDraftsStore.setDraft).toHaveBeenCalledTimes(1);
			expect(fakeDraftsStore.setDraft).toHaveBeenCalledWith("conv-1", "hello");
		} finally {
			vi.useRealTimers();
		}
	});

	it("continuous typing still writes the draft at least every max-wait interval", async () => {
		vi.useFakeTimers();
		try {
			let text = "";
			// 3 s of keystrokes 100 ms apart: the debounce alone never fires.
			for (let index = 0; index < 30; index += 1) {
				text += "x";
				useInboxStore.getState().setDraft("conv-1", text);
				await vi.advanceTimersByTimeAsync(100);
			}
			expect(fakeDraftsStore.setDraft.mock.calls.length).toBeGreaterThanOrEqual(
				Math.floor(3_000 / DRAFT_WRITE_MAX_WAIT_MS),
			);
			await vi.advanceTimersByTimeAsync(DRAFT_WRITE_DEBOUNCE_MS);
			expect(fakeDraftsStore.setDraft.mock.calls.at(-1)).toEqual([
				"conv-1",
				text,
			]);
			expect(fakeDraftsStore.setDraft.mock.calls.length).toBeLessThanOrEqual(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it("flushPendingInboxDraftWrites writes every pending draft now, once", async () => {
		vi.useFakeTimers();
		try {
			useInboxStore.getState().setDraft("conv-1", "one");
			useInboxStore.getState().setDraft("conv-2", "two");
			flushPendingInboxDraftWrites();
			expect(fakeDraftsStore.setDraft.mock.calls).toEqual([
				["conv-1", "one"],
				["conv-2", "two"],
			]);
			await vi.advanceTimersByTimeAsync(DRAFT_WRITE_MAX_WAIT_MS);
			expect(fakeDraftsStore.setDraft).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("pagehide and a hidden tab write the pending draft without waiting", () => {
		useInboxStore.getState().setDraft("conv-1", "before unload");
		window.dispatchEvent(new Event("pagehide"));
		expect(fakeDraftsStore.setDraft).toHaveBeenCalledWith(
			"conv-1",
			"before unload",
		);
		useInboxStore.getState().setDraft("conv-1", "before hide");
		const visibility = vi
			.spyOn(document, "visibilityState", "get")
			.mockReturnValue("hidden");
		document.dispatchEvent(new Event("visibilitychange"));
		visibility.mockRestore();
		expect(fakeDraftsStore.setDraft).toHaveBeenLastCalledWith(
			"conv-1",
			"before hide",
		);
	});

	it("clearDraft drops a pending debounced write, so the draft cannot come back", async () => {
		vi.useFakeTimers();
		try {
			useInboxStore.getState().setDraft("conv-1", "sent text");
			useInboxStore.getState().clearDraft("conv-1");
			await vi.advanceTimersByTimeAsync(DRAFT_WRITE_MAX_WAIT_MS);
			expect(fakeDraftsStore.setDraft).not.toHaveBeenCalled();
			expect(fakeDraftsStore.clearDraft).toHaveBeenCalledWith("conv-1");
		} finally {
			vi.useRealTimers();
		}
	});

	it("typing never rewrites the persisted localStorage blob (frontend audit #7)", () => {
		const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
		try {
			for (const text of ["h", "he", "hel", "hell", "hello"]) {
				useInboxStore.getState().setDraft("conv-1", text);
			}
			const inboxWrites = () =>
				setItemSpy.mock.calls.filter(([key]) => key === "switchbord-inbox")
					.length;
			expect(inboxWrites()).toBe(0);
			// A change to a persisted field is still written.
			useInboxStore.getState().setFilters({ labelIds: ["label-1"] });
			expect(inboxWrites()).toBe(1);
		} finally {
			setItemSpy.mockRestore();
		}
	});

	it("setDraft swallows Dexie write errors", async () => {
		fakeDraftsStore.setDraft.mockRejectedValueOnce(new Error("quota"));
		// Should not throw — the in-memory update happens first, then
		// the rejected Dexie promise is swallowed by the .catch.
		expect(() => {
			useInboxStore.getState().setDraft("conv-1", "hello");
			flushPendingInboxDraftWrites();
		}).not.toThrow();
		// Drain microtasks so the .catch handler has a chance to
		// observe the rejection (otherwise the unhandled-rejection
		// warning pollutes test output).
		await Promise.resolve();
		await Promise.resolve();
		expect(fakeDraftsStore.setDraft).toHaveBeenCalledTimes(1);
		expect(useInboxStore.getState().drafts["conv-1"]).toBe("hello");
	});

	it("clearDraft removes the key from drafts", () => {
		useInboxStore.getState().setDraft("conv-1", "hello");
		expect(useInboxStore.getState().drafts["conv-1"]).toBe("hello");
		useInboxStore.getState().clearDraft("conv-1");
		expect(useInboxStore.getState().drafts["conv-1"]).toBeUndefined();
		expect(useInboxStore.getState().getDraft("conv-1")).toBe("");
	});

	it("clearDraft fires a Dexie write", async () => {
		fakeDraftsStore.clearDraft.mockResolvedValueOnce();
		useInboxStore.getState().setDraft("conv-1", "hello");
		await Promise.resolve();
		fakeDraftsStore.clearDraft.mockClear();
		useInboxStore.getState().clearDraft("conv-1");
		await Promise.resolve();
		expect(fakeDraftsStore.clearDraft).toHaveBeenCalledWith("conv-1");
	});
});

describe("useInboxStore — filters (frontend audit #2)", () => {
	it("setFilters keeps the same filters object when the content is unchanged", () => {
		const before = useInboxStore.getState().filters;
		useInboxStore.getState().setFilters({
			assignedToMe: false,
			assigneeIds: [],
			campaignIds: [],
			labelIds: [],
			groupsOnly: false,
			showArchived: false,
		});
		expect(useInboxStore.getState().filters).toBe(before);
	});

	it("setFilters replaces the object when a value changes", () => {
		const before = useInboxStore.getState().filters;
		useInboxStore.getState().setFilters({ labelIds: ["label-1"] });
		const after = useInboxStore.getState().filters;
		expect(after).not.toBe(before);
		expect(after.labelIds).toEqual(["label-1"]);
		useInboxStore.getState().setFilters({ labelIds: ["label-1"] });
		expect(useInboxStore.getState().filters).toBe(after);
	});

	it("mergeInboxFilters compares arrays by content and order", () => {
		const current = {
			assignedToMe: false,
			assigneeIds: ["a", "b"],
			campaignIds: [],
			labelIds: [],
			groupsOnly: false,
			showArchived: false,
		};
		expect(mergeInboxFilters(current, { assigneeIds: ["a", "b"] })).toBe(
			current,
		);
		expect(mergeInboxFilters(current, { assigneeIds: ["b", "a"] })).toEqual({
			...current,
			assigneeIds: ["b", "a"],
		});
		expect(mergeInboxFilters(current, { groupsOnly: true }).groupsOnly).toBe(
			true,
		);
	});
});

describe("useInboxStore — persist config", () => {
	it("partialize output does not include drafts", () => {
		// Reach into zustand's persist middleware to grab the
		// configured partialize fn and run it against a fake
		// state. Asserting the absence of `drafts` is the
		// load-bearing guarantee that the localStorage blob can
		// never grow past the 5 MB cap.
		const persistApi = (
			useInboxStore as unknown as {
				persist: { getOptions: () => { partialize?: (s: unknown) => unknown } };
			}
		).persist;
		const partialize = persistApi.getOptions().partialize;
		expect(partialize).toBeDefined();
		const partial = partialize?.({
			drafts: { "conv-1": "lots of text" },
			draftSeeds: {},
			selectedTemplateIds: {},
			filters: {
				assignedToMe: false,
				assigneeIds: [],
				campaignIds: [],
				labelIds: [],
				groupsOnly: false,
				showArchived: false,
			},
			softDeletedMessageIds: {},
			pendingAssignments: {},
		});
		expect(partial).not.toHaveProperty("drafts");
	});

	it("partialize caps the unbounded maps even if a code path bypasses the mutation-site caps", () => {
		const persistApi = (
			useInboxStore as unknown as {
				persist: { getOptions: () => { partialize?: (s: unknown) => unknown } };
			}
		).persist;
		const partialize = persistApi.getOptions().partialize;
		const bigSeeds: Record<string, { body: string; inboundMessageId: null }> =
			{};
		const bigSoftDeletes: Record<string, string> = {};
		for (let i = 0; i < 1200; i += 1) {
			bigSeeds[`conv-${i}`] = { body: "seed", inboundMessageId: null };
			bigSoftDeletes[`msg-${i}`] = "2026-07-21T00:00:00Z";
		}
		const partial = partialize?.({
			drafts: {},
			draftSeeds: bigSeeds,
			selectedTemplateIds: {},
			filters: {
				assignedToMe: false,
				assigneeIds: [],
				campaignIds: [],
				labelIds: [],
				groupsOnly: false,
				showArchived: false,
			},
			softDeletedMessageIds: bigSoftDeletes,
			pendingAssignments: {},
		}) as {
			draftSeeds: Record<string, unknown>;
			softDeletedMessageIds: Record<string, unknown>;
		};
		expect(Object.keys(partial.draftSeeds)).toHaveLength(
			MAX_PERSISTED_DRAFT_SEEDS,
		);
		expect(Object.keys(partial.softDeletedMessageIds)).toHaveLength(
			MAX_PERSISTED_SOFT_DELETED_IDS,
		);
		// FIFO eviction: the oldest keys are gone, the newest remain.
		expect(partial.draftSeeds["conv-0"]).toBeUndefined();
		expect(partial.softDeletedMessageIds["msg-0"]).toBeUndefined();
		expect(partial.draftSeeds["conv-1199"]).toBeDefined();
		expect(partial.softDeletedMessageIds["msg-1199"]).toBeDefined();
	});

	it("uses the guarded storage adapter so quota errors cannot escape into callers", () => {
		// The adapter instance is captured at store creation;
		// assert it is present and is NOT the raw default
		// localStorage JSON adapter by checking it survives a
		// wedged setItem without throwing (exercised end-to-end
		// in inbox-persist-storage.test.ts).
		const persistApi = (
			useInboxStore as unknown as {
				persist: {
					getOptions: () => {
						storage?: {
							setItem: (name: string, value: unknown) => unknown;
						};
					};
				};
			}
		).persist;
		const storage = persistApi.getOptions().storage;
		expect(storage).toBeDefined();
		expect(typeof storage?.setItem).toBe("function");
	});
});

describe("useInboxStore — quota guard end-to-end (BORD-996)", () => {
	it("clearDraft does not throw when localStorage is wedged, and the persisted blob shrinks to the slim filters-only shape", async () => {
		// Wedge the browser on the LAST persist write (the one
		// triggered by clearDraft below): earlier writes succeed,
		// the wedged write throws QuotaExceededError, and the
		// adapter's slim retry succeeds. This mirrors production,
		// where the drafts-carrying pre-v0.18.116 blob filled the
		// browser over time and then EVERY subsequent write
		// threw.
		const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

		useInboxStore.getState().setDraft("conv-1", "hello");
		const writesBeforeClear = setItemSpy.mock.calls.filter(
			([key]) => key === "switchbord-inbox",
		).length;
		setItemSpy.mockImplementationOnce(() => {
			const error = new Error("quota");
			error.name = "QuotaExceededError";
			throw error;
		});

		expect(() => useInboxStore.getState().clearDraft("conv-1")).not.toThrow();
		// Drain the adapter's promise chain.
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();

		const inboxWrites = setItemSpy.mock.calls.filter(
			([key]) => key === "switchbord-inbox",
		);
		// wedged attempt + slim retry on top of the earlier
		// successful writes.
		expect(inboxWrites.length).toBe(writesBeforeClear + 2);
		const lastWrite = JSON.parse(inboxWrites.at(-1)?.[1] ?? "{}") as {
			state?: Record<string, unknown>;
		};
		expect(lastWrite.state).not.toHaveProperty("drafts");
		expect(lastWrite.state).not.toHaveProperty("draftSeeds");
		expect(lastWrite.state).not.toHaveProperty("softDeletedMessageIds");
		expect(lastWrite.state).toHaveProperty("filters");
	});

	it("setDraftSeed evicts the oldest seeds beyond the cap", () => {
		for (let i = 0; i < MAX_PERSISTED_DRAFT_SEEDS + 5; i += 1) {
			useInboxStore.getState().setDraftSeed(`conv-${i}`, {
				body: `seed-${i}`,
				inboundMessageId: null,
			});
		}
		const seeds = useInboxStore.getState().draftSeeds;
		expect(Object.keys(seeds)).toHaveLength(MAX_PERSISTED_DRAFT_SEEDS);
		expect(seeds["conv-0"]).toBeUndefined();
		expect(seeds["conv-4"]).toBeUndefined();
		expect(seeds[`conv-${MAX_PERSISTED_DRAFT_SEEDS + 4}`]).toBeDefined();
	});

	it("softDeleteMessage evicts the oldest entries beyond the cap", () => {
		for (let i = 0; i < MAX_PERSISTED_SOFT_DELETED_IDS + 5; i += 1) {
			useInboxStore
				.getState()
				.softDeleteMessage(`msg-${i}`, "2026-07-21T00:00:00Z");
		}
		const ids = useInboxStore.getState().softDeletedMessageIds;
		expect(Object.keys(ids)).toHaveLength(MAX_PERSISTED_SOFT_DELETED_IDS);
		expect(ids["msg-0"]).toBeUndefined();
		expect(ids[`msg-${MAX_PERSISTED_SOFT_DELETED_IDS + 4}`]).toBeDefined();
	});
});

describe("useInboxStore — onRehydrateStorage", () => {
	// The rehydrate logic is extracted into the exported
	// `rehydrateInboxDrafts` helper so we can exercise it directly
	// without reloading the entire module graph. Each test seeds
	// its own localStorage + drafts-store state and calls the
	// helper with a `setDrafts` / `getCurrentDrafts` pair.
	const fakeDraftsStore = {
		listAllDrafts: vi.fn<() => Promise<Record<string, string>>>(),
		setDraft: vi.fn<(cid: string, body: string) => Promise<void>>(),
		getDraft: vi.fn<(cid: string) => Promise<string | undefined>>(),
		clearDraft: vi.fn<(cid: string) => Promise<void>>(),
	};

	beforeEach(() => {
		window.localStorage.clear();
		fakeDraftsStore.listAllDrafts.mockReset();
		fakeDraftsStore.setDraft.mockReset();
		fakeDraftsStore.getDraft.mockReset();
		fakeDraftsStore.clearDraft.mockReset();
		fakeDraftsStore.listAllDrafts.mockResolvedValue({});
		fakeDraftsStore.setDraft.mockResolvedValue(undefined);
		fakeDraftsStore.getDraft.mockResolvedValue(undefined);
		fakeDraftsStore.clearDraft.mockResolvedValue(undefined);
	});

	// Re-import the module to pick up a fresh drafts-store mock.
	// Each test re-binds `rehydrateInboxDrafts` to a closure that
	// uses `fakeDraftsStore`.
	const importFresh = async () => {
		vi.resetModules();
		vi.doMock("@/lib/inbox-drafts-store", () => ({
			getInboxDraftsStore: () => fakeDraftsStore,
			isIndexedDBAvailable: () => true,
			resetInboxDraftsStoreForTests: () => {},
		}));
		return import("./inbox-store");
	};

	const seedLegacy = (drafts: Record<string, string>) => {
		window.localStorage.setItem(
			"switchbord-inbox",
			JSON.stringify({
				state: {
					drafts,
					draftSeeds: {},
					selectedTemplateIds: {},
					filters: {},
					softDeletedMessageIds: {},
					pendingAssignments: {},
				},
				version: 0,
			}),
		);
	};

	// Re-import the module AND re-seed localStorage AFTER the
	// production rehydrate settles. The production
	// `onRehydrateStorage` callback fires during `importFresh`
	// and (because the new `partialize` omits `drafts`) rewrites
	// the localStorage blob without `state.drafts` — so any
	// seed the test set BEFORE `importFresh` is gone by the
	// time the test's explicit rehydrate runs. Re-seeding after
	// the production settle ensures the test sees a clean
	// legacy state.
	const rehydrateWithSeed = async (
		seed: Record<string, string>,
		idbDrafts: Record<string, string>,
		run: (rehydrate: RehydrateInboxDraftsFn) => Promise<void>,
	) => {
		const mod = await importFresh();
		await new Promise((r) => setTimeout(r, 0));
		fakeDraftsStore.setDraft.mockClear();
		fakeDraftsStore.listAllDrafts.mockClear();
		window.localStorage.clear();
		if (Object.keys(seed).length > 0) {
			seedLegacy(seed);
		}
		fakeDraftsStore.listAllDrafts.mockResolvedValue(idbDrafts);
		await run(mod.rehydrateInboxDrafts);
		await new Promise((r) => setTimeout(r, 0));
	};

	it("merges legacy localStorage drafts into the in-memory map", async () => {
		fakeDraftsStore.listAllDrafts.mockResolvedValue({});
		const captured: Record<string, string>[] = [];
		await rehydrateWithSeed(
			{ "conv-A": "from localStorage" },
			{},
			async (rehydrate) => {
				await rehydrate(
					(drafts) => {
						captured.push(drafts);
					},
					() => ({}),
				);
			},
		);
		expect(captured[0]).toEqual({ "conv-A": "from localStorage" });
	});

	it("IDB drafts win over legacy localStorage drafts on key collision", async () => {
		let captured: Record<string, string> = {};
		await rehydrateWithSeed(
			{ "conv-A": "from localStorage" },
			{ "conv-A": "from IDB" },
			async (rehydrate) => {
				await rehydrate(
					(drafts) => {
						captured = drafts;
					},
					() => ({}),
				);
			},
		);
		expect(captured["conv-A"]).toBe("from IDB");
	});

	it("in-progress typing during the rehydrate window wins over loaded drafts", async () => {
		// The BLOCKER fix: setDrafts is called with
		// `{...merged, ...getCurrentDrafts()}` so any drafts the
		// user has typed BEFORE the rehydrate completes WIN over
		// the loaded map. This simulates the production race
		// where a fast keystroke fires between the IIFE start
		// and the `await listAllDrafts()` resolution.
		let captured: Record<string, string> = {};
		const currentDrafts = { "conv-A": "user typed" };
		await rehydrateWithSeed(
			{ "conv-A": "from localStorage" },
			{ "conv-A": "from IDB" },
			async (rehydrate) => {
				await rehydrate(
					(drafts) => {
						captured = drafts;
					},
					() => currentDrafts,
				);
			},
		);
		expect(captured["conv-A"]).toBe("user typed");
	});

	it("ignores a corrupt localStorage blob and continues rehydrating from IDB", async () => {
		let captured: Record<string, string> = {};
		await rehydrateWithSeed(
			{ __corrupt: true } as unknown as Record<string, string>, // ignored by rehydrateWithSeed
			{ "conv-A": "from IDB" },
			async (rehydrate) => {
				// Re-seed with a corrupt blob AFTER the helper's
				// seedLegacy (which we skipped via the marker).
				window.localStorage.setItem("switchbord-inbox", "{not json");
				await rehydrate(
					(drafts) => {
						captured = drafts;
					},
					() => ({}),
				);
			},
		);
		expect(captured).toEqual({ "conv-A": "from IDB" });
	});

	it("ignores a localStorage blob with a non-string drafts entry", async () => {
		let captured: Record<string, string> | null = null;
		await rehydrateWithSeed({}, {}, async (rehydrate) => {
			// Re-seed with a malformed blob AFTER the helper's seedLegacy.
			window.localStorage.setItem(
				"switchbord-inbox",
				JSON.stringify({ state: { drafts: { key: 42 } } }),
			);
			await rehydrate(
				(drafts) => {
					captured = drafts;
				},
				() => ({}),
			);
		});
		// `setDrafts` is NOT called when both legacy and IDB are
		// empty (the helper returns early at `if (Object.keys(merged).length === 0) return;`).
		expect(captured).toBeNull();
	});

	it("fires a fire-and-forget Dexie setDraft for each legacy-only key", async () => {
		await rehydrateWithSeed(
			{
				"conv-A": "from localStorage",
				"conv-B": "from localStorage",
			},
			{ "conv-B": "already in IDB" },
			async (rehydrate) => {
				await rehydrate(
					() => {},
					() => ({ "conv-C": "user typed" }),
				);
			},
		);
		// conv-A is legacy-only and not in the user's in-memory
		// map → should be imported.
		expect(fakeDraftsStore.setDraft).toHaveBeenCalledWith(
			"conv-A",
			"from localStorage",
		);
		// conv-B is in IDB → should be skipped.
		expect(fakeDraftsStore.setDraft).not.toHaveBeenCalledWith(
			"conv-B",
			expect.anything(),
		);
		// conv-C is in the in-memory map (current user state) → should be skipped.
		expect(fakeDraftsStore.setDraft).not.toHaveBeenCalledWith(
			"conv-C",
			expect.anything(),
		);
	});
});
