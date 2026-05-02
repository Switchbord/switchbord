import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const useVisitorDataMock = vi.hoisted(() => vi.fn());
const posthogRegisterMock = vi.hoisted(() => vi.fn());
const posthogIdentifyMock = vi.hoisted(() => vi.fn());

vi.mock("@fingerprint/react", () => ({
	useVisitorData: useVisitorDataMock,
}));

vi.mock("@/lib/posthog", () => ({
	posthog: {
		register: posthogRegisterMock,
		identify: posthogIdentifyMock,
	},
}));

import { useFingerprintIdentify } from "./use-fingerprint-identify";

const PSEUDO_KEY = "inbox_pseudo_visitor_id";

describe("useFingerprintIdentify", () => {
	let warnSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		useVisitorDataMock.mockReset();
		posthogRegisterMock.mockReset();
		posthogIdentifyMock.mockReset();
		window.localStorage.clear();
		warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
	});

	afterEach(() => {
		warnSpy.mockRestore();
	});

	it("passes a 10s timeout to useVisitorData", () => {
		useVisitorDataMock.mockReturnValue({
			data: undefined,
			isLoading: true,
			error: undefined,
		});

		renderHook(() => useFingerprintIdentify("user-1"));

		expect(useVisitorDataMock).toHaveBeenCalledWith({
			immediate: true,
			timeout: 10_000,
		});
	});

	it("registers fp_visitor_id on success and does not log a warning", () => {
		useVisitorDataMock.mockReturnValue({
			data: { visitor_id: "visitor-abc", event_id: "event-xyz" },
			isLoading: false,
			error: undefined,
		});

		renderHook(() => useFingerprintIdentify(null));

		expect(posthogRegisterMock).toHaveBeenCalledWith({
			fp_visitor_id: "visitor-abc",
			fp_request_id: "event-xyz",
		});
		expect(warnSpy).not.toHaveBeenCalled();
	});

	it("falls back to a localStorage pseudo id on FingerprintError timeout", () => {
		const timeoutError = Object.assign(new Error("Client timeout"), {
			name: "FingerprintError",
		});
		useVisitorDataMock.mockReturnValue({
			data: undefined,
			isLoading: false,
			error: timeoutError,
		});

		renderHook(() => useFingerprintIdentify("user-42"));

		const stored = window.localStorage.getItem(PSEUDO_KEY);
		expect(stored).toBeTruthy();

		expect(posthogRegisterMock).toHaveBeenCalledWith({
			fp_pseudo_visitor_id: stored,
		});
		expect(posthogIdentifyMock).toHaveBeenCalledWith("user-42", {
			fp_pseudo_visitor_id: stored,
		});

		// Structured, grep-able log line for on-call.
		expect(warnSpy).toHaveBeenCalledWith("[fingerprint] visitor-data timeout");
	});

	it("reuses the same pseudo id across mounts", () => {
		const error = Object.assign(new Error("Client timeout"), {
			name: "FingerprintError",
		});
		useVisitorDataMock.mockReturnValue({
			data: undefined,
			isLoading: false,
			error,
		});

		const first = renderHook(() => useFingerprintIdentify("user-1"));
		first.unmount();
		const id1 = window.localStorage.getItem(PSEUDO_KEY);

		renderHook(() => useFingerprintIdentify("user-1"));
		const id2 = window.localStorage.getItem(PSEUDO_KEY);

		expect(id1).toBeTruthy();
		expect(id2).toBe(id1);
	});

	it("logs the structured error format for non-timeout failures", () => {
		const error = Object.assign(new Error("invalid public key"), {
			name: "FingerprintError",
		});
		useVisitorDataMock.mockReturnValue({
			data: undefined,
			isLoading: false,
			error,
		});

		renderHook(() => useFingerprintIdentify(null));

		expect(warnSpy).toHaveBeenCalledWith(
			"[fingerprint] visitor-data error: invalid public key",
		);
	});
});
