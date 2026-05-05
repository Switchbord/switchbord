import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Mock Supabase browser client so we can assert realtime subscription + drive
// postgres_changes events through the captured handler.
const captured: {
	handler?: (payload: { new?: { version?: string | null } }) => void;
	removed: boolean;
} = { removed: false };

vi.mock("@repo/auth/client", () => ({
	createBrowserSupabaseClient: () => ({
		channel: () => {
			const chain = {
				on: (
					_event: string,
					_filter: unknown,
					handler: (payload: { new?: { version?: string | null } }) => void,
				) => {
					captured.handler = handler;
					return chain;
				},
				subscribe: () => chain,
			};
			return chain;
		},
		removeChannel: () => {
			captured.removed = true;
		},
	}),
}));

// Mock sonner so we can drive action/cancel clicks synchronously.
const toastCalls: Array<{
	id?: string;
	message: string;
	opts?: {
		action?: { label: string; onClick: () => void };
		cancel?: { label: string; onClick: () => void };
		duration?: number;
	};
}> = [];

vi.mock("sonner", () => ({
	toast: Object.assign(
		(message: string, opts?: Record<string, unknown>) => {
			toastCalls.push({
				id: opts?.id as string | undefined,
				message,
				opts: opts as (typeof toastCalls)[number]["opts"],
			});
		},
		{ dismiss: vi.fn() },
	),
}));

import {
	createUpdateNotifier,
	isEditableElement,
	shouldHardRefreshForVersion,
	VersionRefreshBoundary,
} from "./version-refresh-boundary";

const jsonResponse = (version: string) =>
	new Response(JSON.stringify({ version }), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});

describe("version refresh helpers", () => {
	it("only refreshes when both versions are present and different", () => {
		expect(shouldHardRefreshForVersion("1.0.0+a", "1.0.0+a")).toBe(false);
		expect(shouldHardRefreshForVersion("1.0.0+a", null)).toBe(false);
		expect(shouldHardRefreshForVersion("1.0.0+a", "1.0.0+b")).toBe(true);
	});

	it("detects editable elements", () => {
		const input = document.createElement("input");
		const div = document.createElement("div");
		const editor = document.createElement("div");
		editor.setAttribute("contenteditable", "true");

		expect(isEditableElement(input)).toBe(true);
		expect(isEditableElement(editor)).toBe(true);
		expect(isEditableElement(div)).toBe(false);
	});
});

describe("createUpdateNotifier state machine", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		sessionStorage.clear();
		toastCalls.length = 0;
	});

	afterEach(() => {
		vi.useRealTimers();
		sessionStorage.clear();
	});

	it("does nothing when the latest version matches the current bundle", () => {
		const onReload = vi.fn();
		const notifier = createUpdateNotifier({
			currentVersion: "1.0.0+a",
			onReload,
		});
		notifier.notifyLatestVersion("1.0.0+a");
		expect(toastCalls).toHaveLength(0);
		expect(onReload).not.toHaveBeenCalled();
		notifier.cleanup();
	});

	it("shows a refresh toast exactly once per new version", () => {
		const notifier = createUpdateNotifier({
			currentVersion: "1.0.0+a",
			onReload: vi.fn(),
		});
		notifier.notifyLatestVersion("1.0.0+b");
		notifier.notifyLatestVersion("1.0.0+b");
		expect(toastCalls).toHaveLength(1);
		expect(toastCalls[0]?.opts?.action?.label).toBe("Refresh now");
		expect(toastCalls[0]?.opts?.cancel?.label).toBe("Later");
		notifier.cleanup();
	});

	it("refreshes immediately when the user clicks Refresh now", () => {
		const onReload = vi.fn();
		const notifier = createUpdateNotifier({
			currentVersion: "1.0.0+a",
			onReload,
		});
		notifier.notifyLatestVersion("1.0.0+b");
		toastCalls[0]?.opts?.action?.onClick();
		expect(onReload).toHaveBeenCalledTimes(1);
		notifier.cleanup();
	});

	it("promotes the toast to a persistent banner 30 minutes after Later is clicked", () => {
		const onReload = vi.fn();
		const notifier = createUpdateNotifier({
			currentVersion: "1.0.0+a",
			onReload,
		});
		notifier.notifyLatestVersion("1.0.0+b");
		toastCalls[0]?.opts?.cancel?.onClick();

		// Subsequent pollers hit for the same version — do NOT re-toast
		// because the user explicitly dismissed.
		notifier.notifyLatestVersion("1.0.0+b");
		expect(
			toastCalls.filter((t) => t.id === "switchbord-update-available"),
		).toHaveLength(1);

		// Simulate the user being continuously active during the 30 min so
		// the independent 10-min idle auto-reload never fires. Activity every
		// 5 min resets the idle timer; banner timer is not reset by activity.
		for (let i = 0; i < 29; i += 1) {
			vi.advanceTimersByTime(60 * 1000);
			notifier.onUserActivity();
		}
		expect(
			toastCalls.filter((t) => t.id === "switchbord-update-reminder"),
		).toHaveLength(0);
		expect(onReload).not.toHaveBeenCalled();

		// 30-min mark → banner appears.
		vi.advanceTimersByTime(60 * 1000);
		const banners = toastCalls.filter(
			(t) => t.id === "switchbord-update-reminder",
		);
		expect(banners).toHaveLength(1);
		expect(banners[0]?.opts?.action?.label).toBe("Refresh");

		// Banner Refresh click reloads.
		banners[0]?.opts?.action?.onClick();
		expect(onReload).toHaveBeenCalledTimes(1);
		notifier.cleanup();
	});

	it("auto-reloads after 10 minutes of inactivity once an update is pending", () => {
		const onReload = vi.fn();
		const notifier = createUpdateNotifier({
			currentVersion: "1.0.0+a",
			onReload,
		});
		notifier.notifyLatestVersion("1.0.0+b");
		// No activity, time passes.
		vi.advanceTimersByTime(10 * 60 * 1000);
		expect(onReload).toHaveBeenCalledTimes(1);
		notifier.cleanup();
	});

	it("defers the idle auto-reload when the user keeps interacting", () => {
		const onReload = vi.fn();
		const notifier = createUpdateNotifier({
			currentVersion: "1.0.0+a",
			onReload,
		});
		notifier.notifyLatestVersion("1.0.0+b");
		// Activity every 5 min — never hits the 10-min idle threshold.
		for (let i = 0; i < 10; i += 1) {
			vi.advanceTimersByTime(5 * 60 * 1000);
			notifier.onUserActivity();
		}
		expect(onReload).not.toHaveBeenCalled();
		notifier.cleanup();
	});

	it("does not auto-reload while the user is focused in an editable element", () => {
		const onReload = vi.fn();
		const input = document.createElement("input");
		document.body.append(input);
		input.focus();

		const notifier = createUpdateNotifier({
			currentVersion: "1.0.0+a",
			onReload,
		});
		notifier.notifyLatestVersion("1.0.0+b");
		vi.advanceTimersByTime(10 * 60 * 1000);
		expect(onReload).not.toHaveBeenCalled();

		input.blur();
		input.remove();
		notifier.cleanup();
	});
});

describe("VersionRefreshBoundary (integration)", () => {
	beforeEach(() => {
		sessionStorage.clear();
		toastCalls.length = 0;
		captured.handler = undefined;
		captured.removed = false;
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("polls the version endpoint on mount and raises a toast on mismatch", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse("1.0.0+b"));
		render(<VersionRefreshBoundary currentVersion="1.0.0+a" />);
		await waitFor(() => {
			expect(fetch).toHaveBeenCalledWith("/api/version", { cache: "no-store" });
		});
		await waitFor(() => expect(toastCalls.length).toBeGreaterThan(0));
		expect(toastCalls[0]?.opts?.action?.label).toBe("Refresh now");
	});

	it("reacts to realtime INSERT events on app_releases", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse("1.0.0+a"));
		render(<VersionRefreshBoundary currentVersion="1.0.0+a" />);
		await waitFor(() => expect(captured.handler).toBeTruthy());
		act(() => {
			captured.handler?.({ new: { version: "1.0.0+realtime" } });
		});
		await waitFor(() => expect(toastCalls.length).toBeGreaterThan(0));
		expect(toastCalls[0]?.message).toContain("new version");
	});
});
