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
	markInboxConversationOpenOncePerId,
	markInboxSelectionOncePerId,
	markInboxShellRenderedOnce,
	msSinceInboxConversationOpen,
	noteInboxConversationOpen,
	resetInboxBootObserversForTests,
	resetInboxSelectionClockForTests,
	shouldReportInboxRenderModel,
} from "./inbox-boot-marks";

describe("inbox-boot-marks", () => {
	beforeEach(() => {
		captureMock.mockReset();
		nowMock.mockReset();
		nowMock.mockReturnValue(1234.6);
		resetInboxSelectionClockForTests();
		resetInboxBootObserversForTests();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		resetInboxSelectionClockForTests();
		resetInboxBootObserversForTests();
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

	it("selection clock tracks ms since conversation_open", () => {
		nowMock.mockReturnValue(1000);
		noteInboxConversationOpen("c1");
		nowMock.mockReturnValue(1750.4);
		expect(msSinceInboxConversationOpen("c1")).toBeCloseTo(750.4);
		expect(msSinceInboxConversationOpen("other")).toBeNull();
	});

	it("markInboxConversationOpenOncePerId emits open + open_delta and starts clock", () => {
		const last = { current: null as string | null };
		nowMock.mockReturnValue(2000);
		expect(markInboxConversationOpenOncePerId(last, "c1")).toBe(true);
		expect(markInboxConversationOpenOncePerId(last, "c1")).toBe(false);
		expect(captureMock.mock.calls.map((c) => c[0])).toEqual([
			"conversation_open",
			"conversation_open_delta",
		]);
		expect(captureMock).toHaveBeenCalledWith("conversation_open_delta", {
			duration_ms: 0,
		});
		nowMock.mockReturnValue(2500);
		expect(msSinceInboxConversationOpen("c1")).toBe(500);
	});

	it("markInboxSelectionOncePerId emits nav-start mark + *_delta + path series", () => {
		const openLast = { current: null as string | null };
		const hydLast = { current: null as string | null };
		nowMock.mockReturnValue(3000);
		markInboxConversationOpenOncePerId(openLast, "c1");
		captureMock.mockClear();
		nowMock.mockReturnValue(3800);
		expect(
			markInboxSelectionOncePerId(
				hydLast,
				"c1",
				"thread_hydrated",
				{ phase: "cache" },
				{ hydratePath: "cache" },
			),
		).toBe(true);
		const names = captureMock.mock.calls.map((c) => c[0]);
		expect(names).toContain("thread_hydrated");
		expect(names).toContain("thread_hydrated_delta");
		expect(names).toContain("thread_hydrated_cache");
		expect(captureMock).toHaveBeenCalledWith("thread_hydrated_delta", {
			duration_ms: 800,
		});
		expect(captureMock).toHaveBeenCalledWith("thread_hydrated_cache", {
			duration_ms: 800,
		});
	});

	it("markInboxShellRenderedOnce emits shell + visibility/longtask companions once", () => {
		const fired = { current: false };
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			get: () => "visible",
		});
		expect(markInboxShellRenderedOnce(fired)).toBe(true);
		expect(markInboxShellRenderedOnce(fired)).toBe(false);
		const names = captureMock.mock.calls.map((c) => c[0]);
		expect(names).toContain("shell_rendered");
		expect(names).toContain("boot_hidden");
		expect(names).toContain("boot_longtask_count");
		expect(captureMock).toHaveBeenCalledWith("boot_hidden", {
			duration_ms: 0,
		});
	});
});
