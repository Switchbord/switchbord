import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const captureMock = vi.hoisted(() => vi.fn());
const nowMock = vi.hoisted(() => vi.fn(() => 1234.6));

vi.mock("@/lib/inbox-performance", () => ({
	captureInboxPerformance: captureMock,
	getInboxPerformanceNow: nowMock,
}));

import {
	markInboxBoot,
	markInboxBootOnce,
	markInboxBootOncePerId,
	shouldReportInboxRenderModel,
} from "./inbox-boot-marks";

describe("inbox-boot-marks", () => {
	beforeEach(() => {
		captureMock.mockReset();
		nowMock.mockReset();
		nowMock.mockReturnValue(1234.6);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("markInboxBoot sinks total_ms rounded from getInboxPerformanceNow", () => {
		markInboxBoot("shell_rendered", { phase: "mount" });
		expect(captureMock).toHaveBeenCalledWith("shell_rendered", {
			phase: "mount",
			total_ms: 1235,
		});
	});

	it("markInboxBootOnce fires only the first time", () => {
		const fired = { current: false };
		expect(markInboxBootOnce(fired, "list_rendered")).toBe(true);
		expect(markInboxBootOnce(fired, "list_rendered")).toBe(false);
		expect(captureMock).toHaveBeenCalledTimes(1);
		expect(captureMock).toHaveBeenCalledWith("list_rendered", {
			total_ms: 1235,
		});
	});

	it("markInboxBootOncePerId re-fires when conversation id changes", () => {
		const last = { current: null as string | null };
		expect(markInboxBootOncePerId(last, "a", "conversation_open")).toBe(true);
		expect(markInboxBootOncePerId(last, "a", "conversation_open")).toBe(false);
		expect(markInboxBootOncePerId(last, "b", "conversation_open")).toBe(true);
		expect(captureMock).toHaveBeenCalledTimes(2);
		expect(captureMock.mock.calls.map((c) => c[0])).toEqual([
			"conversation_open",
			"conversation_open",
		]);
	});

	it("markInboxBootOncePerId ignores empty conversation id", () => {
		const last = { current: null as string | null };
		expect(markInboxBootOncePerId(last, "", "thread_hydrated")).toBe(false);
		expect(captureMock).not.toHaveBeenCalled();
	});

	it("shouldReportInboxRenderModel keeps duration_ms >= 8", () => {
		expect(shouldReportInboxRenderModel(8)).toBe(true);
		expect(shouldReportInboxRenderModel(42)).toBe(true);
		expect(shouldReportInboxRenderModel(Number.NaN)).toBe(false);
		expect(shouldReportInboxRenderModel(-1)).toBe(false);
	});

	it("shouldReportInboxRenderModel samples ~1% of the fast path", () => {
		const randomSpy = vi.spyOn(Math, "random");
		randomSpy.mockReturnValue(0.009);
		expect(shouldReportInboxRenderModel(0)).toBe(true);
		randomSpy.mockReturnValue(0.01);
		expect(shouldReportInboxRenderModel(0)).toBe(false);
		randomSpy.mockReturnValue(0.5);
		expect(shouldReportInboxRenderModel(7)).toBe(false);
	});
});
