import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	capRecord,
	createGuardedInboxStorage,
	MAX_PERSISTED_DRAFT_SEEDS,
	MAX_PERSISTED_SOFT_DELETED_IDS,
} from "./inbox-persist-storage";

const quotaError = () => {
	const error = new Error("quota");
	error.name = "QuotaExceededError";
	return error;
};

const parseBlob = (raw: string | null) =>
	JSON.parse(raw ?? "null") as {
		state?: Record<string, unknown>;
		version?: number;
	} | null;

describe("capRecord", () => {
	it("returns the same record when under the cap", () => {
		const input = { a: 1, b: 2 };
		expect(capRecord(input, 2)).toBe(input);
	});

	it("drops the oldest-inserted keys beyond the cap", () => {
		const input = { a: 1, b: 2, c: 3 };
		expect(capRecord(input, 2)).toEqual({ b: 2, c: 3 });
	});

	it("keeps the most recent maxEntries entries", () => {
		const input: Record<string, number> = {};
		for (let i = 0; i < MAX_PERSISTED_DRAFT_SEEDS + 10; i += 1) {
			input[`k-${i}`] = i;
		}
		const capped = capRecord(input, MAX_PERSISTED_DRAFT_SEEDS);
		expect(Object.keys(capped)).toHaveLength(MAX_PERSISTED_DRAFT_SEEDS);
		expect(capped["k-0"]).toBeUndefined();
		expect(capped["k-9"]).toBeUndefined();
		expect(capped["k-10"]).toBe(10);
	});
});

describe("createGuardedInboxStorage", () => {
	beforeEach(() => {
		window.localStorage.clear();
		vi.restoreAllMocks();
	});

	it("persists a normal blob and reads it back", async () => {
		const storage = createGuardedInboxStorage<{ filters: { a: boolean } }>();
		await storage.setItem("k", {
			state: { filters: { a: true } },
			version: 0,
		});
		const read = await storage.getItem("k");
		expect(read?.state).toEqual({ filters: { a: true } });
	});

	it("REGRESSION (BORD-996): a wedged browser never throws out of setItem, and the blob shrinks to the slim filters-only shape", async () => {
		// Simulate a browser wedged at the quota cap: the first
		// setItem throws QuotaExceededError, the second (slim)
		// succeeds — matching how real browsers behave when the
		// replacement value is small enough to fit after eviction
		// of the entry being replaced.
		const setItemSpy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementationOnce(() => {
				throw quotaError();
			});

		const storage = createGuardedInboxStorage<{
			filters: { assignedToMe: boolean };
			draftSeeds: Record<string, { body: string }>;
			softDeletedMessageIds: Record<string, string>;
		}>();

		// Must not throw — this is the crash being fixed.
		await expect(
			storage.setItem("switchbord-inbox", {
				state: {
					filters: { assignedToMe: true },
					draftSeeds: { "conv-1": { body: "x".repeat(100_000) } },
					softDeletedMessageIds: { "msg-1": "2026-07-21T00:00:00Z" },
				},
				version: 0,
			}),
		).resolves.toBeUndefined();

		// The slim retry dropped the unbounded maps and kept
		// only filters — small enough to fit in a wedged
		// browser.
		expect(setItemSpy).toHaveBeenCalledTimes(2);
		const secondWrite = parseBlob(setItemSpy.mock.calls[1]?.[1] ?? null);
		expect(secondWrite?.state).toEqual({
			filters: { assignedToMe: true },
		});
		expect(secondWrite?.state).not.toHaveProperty("draftSeeds");
		expect(secondWrite?.state).not.toHaveProperty("softDeletedMessageIds");
	});

	it("swallows a quota error even when the slim retry also fails (quota consumed by other keys/origins)", async () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw quotaError();
		});
		const storage = createGuardedInboxStorage<{ filters: object }>();
		await expect(
			storage.setItem("switchbord-inbox", {
				state: { filters: {} },
				version: 0,
			}),
		).resolves.toBeUndefined();
	});

	it("swallows non-quota storage errors (SecurityError in private mode)", async () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			const error = new Error("denied");
			error.name = "SecurityError";
			throw error;
		});
		const storage = createGuardedInboxStorage<{ filters: object }>();
		await expect(
			storage.setItem("switchbord-inbox", {
				state: { filters: {} },
				version: 0,
			}),
		).resolves.toBeUndefined();
	});

	it("getItem returns null instead of throwing when storage is unreadable", async () => {
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("denied");
		});
		const storage = createGuardedInboxStorage<{ filters: object }>();
		await expect(storage.getItem("switchbord-inbox")).resolves.toBeNull();
	});

	it("removeItem swallows storage errors", async () => {
		vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
			throw new Error("denied");
		});
		const storage = createGuardedInboxStorage<{ filters: object }>();
		await expect(
			storage.removeItem("switchbord-inbox"),
		).resolves.toBeUndefined();
	});

	it("recognises the legacy Safari code-22 quota shape", async () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			// Safari throws DOMException code 22 without the
			// modern QuotaExceededError name.
			// biome-ignore lint/suspicious/noExplicitAny: test double for a legacy DOMException shape
			throw { code: 22 } as any;
		});
		const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
		const storage = createGuardedInboxStorage<{ filters: object }>();
		await expect(
			storage.setItem("switchbord-inbox", {
				state: { filters: {} },
				version: 0,
			}),
		).resolves.toBeUndefined();
		// Quota shape recognised → slim retry attempted (and also
		// throws, swallowed).
		expect(setItemSpy).toHaveBeenCalledTimes(2);
	});

	it("soft-delete and draft-seed caps are constants the store wiring enforces", () => {
		// Guard against accidental removal/large bumps: the caps
		// are the size guarantee behind the slim-blob math in the
		// module header comment.
		expect(MAX_PERSISTED_DRAFT_SEEDS).toBe(500);
		expect(MAX_PERSISTED_SOFT_DELETED_IDS).toBe(1000);
	});
});
