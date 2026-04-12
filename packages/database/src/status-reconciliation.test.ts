import { describe, expect, it } from "vitest";
import {
	getStatusPriority,
	type MessageStatus,
	shouldProgressStatus,
} from "./status-reconciliation";

// ---------------------------------------------------------------------------
// getStatusPriority
// ---------------------------------------------------------------------------

describe("getStatusPriority", () => {
	it("returns monotonically increasing values for the happy path", () => {
		const happyPath: MessageStatus[] = [
			"draft",
			"queued",
			"accepted",
			"sent",
			"delivered",
			"read",
		];
		for (let i = 1; i < happyPath.length; i++) {
			const current = happyPath[i];
			const previous = happyPath[i - 1];
			if (!current || !previous) {
				continue;
			}
			expect(getStatusPriority(current)).toBeGreaterThan(
				getStatusPriority(previous),
			);
		}
	});

	it("returns -1 for failed", () => {
		expect(getStatusPriority("failed")).toBe(-1);
	});
});

// ---------------------------------------------------------------------------
// shouldProgressStatus — happy-path forward transitions
// ---------------------------------------------------------------------------

describe("shouldProgressStatus", () => {
	describe("happy-path forward transitions", () => {
		const forwardCases: [MessageStatus, MessageStatus][] = [
			["draft", "queued"],
			["queued", "accepted"],
			["accepted", "sent"],
			["sent", "delivered"],
			["delivered", "read"],
			["draft", "sent"], // skip steps (provider may skip accepted)
			["queued", "delivered"],
			["accepted", "read"],
		];

		for (const [from, to] of forwardCases) {
			it(`allows ${from} → ${to}`, () => {
				expect(shouldProgressStatus(from, to)).toBe(true);
			});
		}
	});

	describe("rejects backward transitions", () => {
		const backwardCases: [MessageStatus, MessageStatus][] = [
			["read", "delivered"],
			["read", "sent"],
			["delivered", "sent"],
			["delivered", "accepted"],
			["sent", "queued"],
			["accepted", "queued"],
			["queued", "draft"],
		];

		for (const [from, to] of backwardCases) {
			it(`rejects ${from} → ${to}`, () => {
				expect(shouldProgressStatus(from, to)).toBe(false);
			});
		}
	});

	describe("same status is a no-op", () => {
		const statuses: MessageStatus[] = [
			"draft",
			"queued",
			"accepted",
			"sent",
			"delivered",
			"read",
			"failed",
		];

		for (const s of statuses) {
			it(`${s} → ${s} returns false`, () => {
				expect(shouldProgressStatus(s, s)).toBe(false);
			});
		}
	});

	describe("transitions to failed", () => {
		it("allows queued → failed", () => {
			expect(shouldProgressStatus("queued", "failed")).toBe(true);
		});

		it("allows sent → failed", () => {
			expect(shouldProgressStatus("sent", "failed")).toBe(true);
		});

		it("allows delivered → failed", () => {
			expect(shouldProgressStatus("delivered", "failed")).toBe(true);
		});

		it("rejects read → failed (read is terminal for failure)", () => {
			expect(shouldProgressStatus("read", "failed")).toBe(false);
		});

		it("allows draft → failed", () => {
			expect(shouldProgressStatus("draft", "failed")).toBe(true);
		});

		it("allows accepted → failed", () => {
			expect(shouldProgressStatus("accepted", "failed")).toBe(true);
		});
	});

	describe("transitions from failed (late-arriving progress)", () => {
		it("allows failed → sent (late delivery confirmation)", () => {
			expect(shouldProgressStatus("failed", "sent")).toBe(true);
		});

		it("allows failed → delivered", () => {
			expect(shouldProgressStatus("failed", "delivered")).toBe(true);
		});

		it("allows failed → read", () => {
			expect(shouldProgressStatus("failed", "read")).toBe(true);
		});

		it("allows failed → queued", () => {
			expect(shouldProgressStatus("failed", "queued")).toBe(true);
		});

		it("allows failed → accepted", () => {
			expect(shouldProgressStatus("failed", "accepted")).toBe(true);
		});
	});
});
