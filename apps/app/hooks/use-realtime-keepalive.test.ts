import type { SupabaseClient } from "@supabase/supabase-js";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRealtimeKeepalive } from "./use-realtime-keepalive";

// Build a fake Supabase client whose realtime.isConnected() is controllable.
const makeClient = (connected: { value: boolean }): SupabaseClient =>
	({
		realtime: {
			isConnected: () => connected.value,
			connect: vi.fn(),
		},
	}) as unknown as SupabaseClient;

const setHidden = (hidden: boolean) => {
	Object.defineProperty(document, "hidden", {
		configurable: true,
		get: () => hidden,
	});
};

const setOnline = (online: boolean) => {
	Object.defineProperty(navigator, "onLine", {
		configurable: true,
		get: () => online,
	});
};

describe("useRealtimeKeepalive", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		setHidden(false);
		setOnline(true);
	});
	afterEach(() => {
		cleanup();
		vi.runOnlyPendingTimers();
		vi.useRealTimers();
	});

	it("reconnects and catches up when the tab becomes visible", () => {
		const connected = { value: true };
		const reconnect = vi.fn();
		const onReconnected = vi.fn();
		renderHook(() =>
			useRealtimeKeepalive({
				enabled: true,
				getClient: () => makeClient(connected),
				reconnect,
				onReconnected,
			}),
		);

		// Simulate the tab going to the background then returning to foreground.
		act(() => {
			setHidden(true);
			document.dispatchEvent(new Event("visibilitychange"));
		});
		act(() => {
			setHidden(false);
			document.dispatchEvent(new Event("visibilitychange"));
		});

		expect(reconnect).toHaveBeenCalledTimes(1);
		expect(onReconnected).toHaveBeenCalledTimes(1);
	});

	it("debounces a burst of wake events into a single recovery", () => {
		const connected = { value: true };
		const reconnect = vi.fn();
		const onReconnected = vi.fn();
		renderHook(() =>
			useRealtimeKeepalive({
				enabled: true,
				getClient: () => makeClient(connected),
				reconnect,
				onReconnected,
			}),
		);

		// visibilitychange + focus + online firing together (typical on wake).
		act(() => {
			document.dispatchEvent(new Event("visibilitychange"));
			window.dispatchEvent(new Event("focus"));
			window.dispatchEvent(new Event("online"));
		});

		expect(reconnect).toHaveBeenCalledTimes(1);
		expect(onReconnected).toHaveBeenCalledTimes(1);
	});

	it("heartbeat recovers when the socket reports disconnected while visible", () => {
		const connected = { value: true };
		const reconnect = vi.fn();
		const onReconnected = vi.fn();
		const { result } = renderHook(() =>
			useRealtimeKeepalive({
				enabled: true,
				getClient: () => makeClient(connected),
				reconnect,
				onReconnected,
				heartbeatMs: 1000,
			}),
		);

		// Socket dies silently.
		connected.value = false;
		act(() => {
			vi.advanceTimersByTime(1000);
		});

		expect(reconnect).toHaveBeenCalledTimes(1);
		expect(onReconnected).toHaveBeenCalledTimes(1);
		expect(result.current.connectionStatus).toBe("reconnecting");
	});

	it("does not recover via heartbeat while the socket is healthy", () => {
		const connected = { value: true };
		const reconnect = vi.fn();
		const onReconnected = vi.fn();
		const { result } = renderHook(() =>
			useRealtimeKeepalive({
				enabled: true,
				getClient: () => makeClient(connected),
				reconnect,
				onReconnected,
				heartbeatMs: 1000,
			}),
		);

		act(() => {
			vi.advanceTimersByTime(3000);
		});

		expect(reconnect).not.toHaveBeenCalled();
		expect(result.current.connectionStatus).toBe("connected");
	});

	it("reports offline and does not reconnect when navigator is offline", () => {
		const connected = { value: true };
		const reconnect = vi.fn();
		const onReconnected = vi.fn();
		const { result } = renderHook(() =>
			useRealtimeKeepalive({
				enabled: true,
				getClient: () => makeClient(connected),
				reconnect,
				onReconnected,
			}),
		);

		act(() => {
			setOnline(false);
			window.dispatchEvent(new Event("offline"));
		});
		expect(result.current.connectionStatus).toBe("offline");

		// A wake while offline should NOT attempt a reconnect.
		act(() => {
			document.dispatchEvent(new Event("visibilitychange"));
		});
		expect(reconnect).not.toHaveBeenCalled();
	});

	it("does nothing when disabled", () => {
		const connected = { value: false };
		const reconnect = vi.fn();
		const onReconnected = vi.fn();
		renderHook(() =>
			useRealtimeKeepalive({
				enabled: false,
				getClient: () => makeClient(connected),
				reconnect,
				onReconnected,
				heartbeatMs: 1000,
			}),
		);

		act(() => {
			vi.advanceTimersByTime(3000);
			document.dispatchEvent(new Event("visibilitychange"));
			window.dispatchEvent(new Event("focus"));
		});

		expect(reconnect).not.toHaveBeenCalled();
		expect(onReconnected).not.toHaveBeenCalled();
	});
});
