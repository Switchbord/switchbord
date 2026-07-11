import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
const { useInboxStore, rehydrateInboxDrafts } = await import("./inbox-store");

type RehydrateInboxDraftsFn = typeof rehydrateInboxDrafts;

const resetStore = () => {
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

	it("setDraft fires a Dexie write", async () => {
		fakeDraftsStore.setDraft.mockResolvedValueOnce();
		useInboxStore.getState().setDraft("conv-1", "hello");
		// Wait a microtask for the promise chain to settle — the
		// mutator calls .setDraft(...).catch(...) without awaiting.
		await Promise.resolve();
		expect(fakeDraftsStore.setDraft).toHaveBeenCalledWith("conv-1", "hello");
	});

	it("setDraft swallows Dexie write errors", async () => {
		fakeDraftsStore.setDraft.mockRejectedValueOnce(new Error("quota"));
		// Should not throw — the in-memory update happens first, then
		// the rejected Dexie promise is swallowed by the .catch.
		expect(() =>
			useInboxStore.getState().setDraft("conv-1", "hello"),
		).not.toThrow();
		// Drain microtasks so the .catch handler has a chance to
		// observe the rejection (otherwise the unhandled-rejection
		// warning pollutes test output).
		await Promise.resolve();
		await Promise.resolve();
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
