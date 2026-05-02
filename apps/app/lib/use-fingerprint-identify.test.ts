import { renderHook, waitFor } from "@testing-library/react";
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

/**
 * Helper to build a useVisitorData mock return value with a stub `getData`.
 * Tests can override `getData` to assert call counts / inject errors.
 */
const makeHookReturn = (overrides: {
	data?: unknown;
	isLoading?: boolean;
	error?: unknown;
	getData?: ReturnType<typeof vi.fn>;
}) => ({
	data: overrides.data,
	isLoading: overrides.isLoading ?? false,
	error: overrides.error,
	getData: overrides.getData ?? vi.fn().mockResolvedValue(undefined),
});

describe("useFingerprintIdentify", () => {
	let warnSpy: ReturnType<typeof vi.spyOn>;
	let errorSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		useVisitorDataMock.mockReset();
		posthogRegisterMock.mockReset();
		posthogIdentifyMock.mockReset();
		window.localStorage.clear();
		warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		warnSpy.mockRestore();
		errorSpy.mockRestore();
	});

	it("passes immediate:false and a 10s timeout to useVisitorData", () => {
		useVisitorDataMock.mockReturnValue(
			makeHookReturn({ isLoading: true }),
		);

		renderHook(() => useFingerprintIdentify("user-1"));

		expect(useVisitorDataMock).toHaveBeenCalledWith({
			immediate: false,
			timeout: 10_000,
		});
	});

	it("manually calls getData on mount (does not rely on immediate:true)", async () => {
		const getData = vi.fn().mockResolvedValue(undefined);
		useVisitorDataMock.mockReturnValue(
			makeHookReturn({ isLoading: true, getData }),
		);

		renderHook(() => useFingerprintIdentify("user-1"));

		await waitFor(() => {
			expect(getData).toHaveBeenCalledTimes(1);
		});
	});

	it("does not log console.error from the library — only structured warn", async () => {
		const timeoutError = Object.assign(new Error("Client timeout"), {
			name: "FingerprintError",
		});
		const getData = vi.fn().mockRejectedValue(timeoutError);
		// Hook returns initial loading state; our manual catch drives the warn.
		useVisitorDataMock.mockReturnValue(
			makeHookReturn({ isLoading: true, getData }),
		);

		renderHook(() => useFingerprintIdentify("user-7"));

		await waitFor(() => {
			expect(warnSpy).toHaveBeenCalledWith(
				"[fingerprint] visitor-data timeout",
			);
		});

		// The library's hardcoded `console.error("Failed to fetch visitor data
		// on mount: …")` must not fire — that is the whole point of the fix.
		expect(errorSpy).not.toHaveBeenCalled();
	});

	it("registers fp_visitor_id on success and does not log a warning", async () => {
		useVisitorDataMock.mockReturnValue(
			makeHookReturn({
				data: { visitor_id: "visitor-abc", event_id: "event-xyz" },
				isLoading: false,
			}),
		);

		renderHook(() => useFingerprintIdentify(null));

		await waitFor(() => {
			expect(posthogRegisterMock).toHaveBeenCalledWith({
				fp_visitor_id: "visitor-abc",
				fp_request_id: "event-xyz",
			});
		});
		expect(warnSpy).not.toHaveBeenCalled();
		expect(errorSpy).not.toHaveBeenCalled();
	});

	it("falls back to a localStorage pseudo id on FingerprintError timeout (via hook error state)", async () => {
		const timeoutError = Object.assign(new Error("Client timeout"), {
			name: "FingerprintError",
		});
		// getData resolves cleanly (no throw) so only the hook's `error` state
		// path drives the fallback — exercises the data/isLoading/error effect.
		useVisitorDataMock.mockReturnValue(
			makeHookReturn({
				data: undefined,
				isLoading: false,
				error: timeoutError,
				getData: vi.fn().mockResolvedValue(undefined),
			}),
		);

		renderHook(() => useFingerprintIdentify("user-42"));

		await waitFor(() => {
			expect(window.localStorage.getItem(PSEUDO_KEY)).toBeTruthy();
		});
		const stored = window.localStorage.getItem(PSEUDO_KEY);

		expect(posthogRegisterMock).toHaveBeenCalledWith({
			fp_pseudo_visitor_id: stored,
		});
		expect(posthogIdentifyMock).toHaveBeenCalledWith("user-42", {
			fp_pseudo_visitor_id: stored,
		});

		// Structured, grep-able log line for on-call.
		expect(warnSpy).toHaveBeenCalledWith("[fingerprint] visitor-data timeout");
	});

	it("only applies the pseudo-id fallback once even if both paths fire", async () => {
		const timeoutError = Object.assign(new Error("Client timeout"), {
			name: "FingerprintError",
		});
		// Both: manual getData throws AND the hook surfaces error state.
		useVisitorDataMock.mockReturnValue(
			makeHookReturn({
				data: undefined,
				isLoading: false,
				error: timeoutError,
				getData: vi.fn().mockRejectedValue(timeoutError),
			}),
		);

		renderHook(() => useFingerprintIdentify("user-99"));

		await waitFor(() => {
			expect(posthogRegisterMock).toHaveBeenCalledTimes(1);
		});

		// Single warn line, single posthog.register, single posthog.identify.
		const fingerprintWarns = warnSpy.mock.calls.filter(
			(args: unknown[]) =>
				typeof args[0] === "string" && args[0].startsWith("[fingerprint]"),
		);
		expect(fingerprintWarns).toHaveLength(1);
		expect(posthogIdentifyMock).toHaveBeenCalledTimes(1);
	});

	it("reuses the same pseudo id across mounts", async () => {
		const error = Object.assign(new Error("Client timeout"), {
			name: "FingerprintError",
		});
		useVisitorDataMock.mockReturnValue(
			makeHookReturn({
				data: undefined,
				isLoading: false,
				error,
			}),
		);

		const first = renderHook(() => useFingerprintIdentify("user-1"));
		await waitFor(() => {
			expect(window.localStorage.getItem(PSEUDO_KEY)).toBeTruthy();
		});
		first.unmount();
		const id1 = window.localStorage.getItem(PSEUDO_KEY);

		renderHook(() => useFingerprintIdentify("user-1"));
		const id2 = window.localStorage.getItem(PSEUDO_KEY);

		expect(id1).toBeTruthy();
		expect(id2).toBe(id1);
	});

	it("logs the structured error format for non-timeout failures", async () => {
		const error = Object.assign(new Error("invalid public key"), {
			name: "FingerprintError",
		});
		useVisitorDataMock.mockReturnValue(
			makeHookReturn({
				data: undefined,
				isLoading: false,
				error,
			}),
		);

		renderHook(() => useFingerprintIdentify(null));

		await waitFor(() => {
			expect(warnSpy).toHaveBeenCalledWith(
				"[fingerprint] visitor-data error: invalid public key",
			);
		});
	});
});
