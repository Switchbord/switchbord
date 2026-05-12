import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useIsMobile } from "./use-media-query";

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("useIsMobile", () => {
	it("does not crash in browsers without window.matchMedia", () => {
		vi.stubGlobal("matchMedia", undefined);

		const { result } = renderHook(() => useIsMobile());

		expect(result.current).toBe(false);
	});

	it("uses legacy MediaQueryList listeners for older mobile Safari", async () => {
		const addListener = vi.fn();
		const removeListener = vi.fn();
		vi.stubGlobal(
			"matchMedia",
			vi.fn(() => ({
				matches: true,
				media: "(max-width: 767px)",
				addListener,
				removeListener,
				dispatchEvent: vi.fn(),
			})),
		);

		const { result, unmount } = renderHook(() => useIsMobile());

		await waitFor(() => expect(result.current).toBe(true));
		expect(addListener).toHaveBeenCalledTimes(1);

		unmount();

		expect(removeListener).toHaveBeenCalledTimes(1);
	});

	it("does not subscribe to an incomplete legacy listener pair", async () => {
		const addListener = vi.fn();
		vi.stubGlobal(
			"matchMedia",
			vi.fn(() => ({
				matches: true,
				media: "(max-width: 767px)",
				addListener,
				dispatchEvent: vi.fn(),
			})),
		);

		const { result, unmount } = renderHook(() => useIsMobile());

		await waitFor(() => expect(result.current).toBe(true));
		expect(addListener).not.toHaveBeenCalled();
		expect(() => unmount()).not.toThrow();
	});

	it("subscribes with modern change listeners when available", async () => {
		const addEventListener = vi.fn();
		const removeEventListener = vi.fn();
		vi.stubGlobal(
			"matchMedia",
			vi.fn(() => ({
				matches: true,
				media: "(max-width: 767px)",
				addEventListener,
				removeEventListener,
				dispatchEvent: vi.fn(),
			})),
		);

		const { result, unmount } = renderHook(() => useIsMobile());

		await waitFor(() => expect(result.current).toBe(true));
		expect(addEventListener).toHaveBeenCalledWith(
			"change",
			expect.any(Function),
		);

		unmount();

		expect(removeEventListener).toHaveBeenCalledWith(
			"change",
			expect.any(Function),
		);
	});

	it("does not subscribe to an incomplete modern listener pair", async () => {
		const addEventListener = vi.fn();
		vi.stubGlobal(
			"matchMedia",
			vi.fn(() => ({
				matches: true,
				media: "(max-width: 767px)",
				addEventListener,
				dispatchEvent: vi.fn(),
			})),
		);

		const { result, unmount } = renderHook(() => useIsMobile());

		await waitFor(() => expect(result.current).toBe(true));
		expect(addEventListener).not.toHaveBeenCalled();
		expect(() => unmount()).not.toThrow();
	});
});
