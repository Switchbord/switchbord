import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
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

describe("VersionRefreshBoundary", () => {
	let reload: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		reload = vi.fn();
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { ...window.location, reload },
		});
		sessionStorage.clear();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		sessionStorage.clear();
	});

	it("does not reload when the version endpoint matches the current bundle", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse("1.0.0+a"));

		render(<VersionRefreshBoundary currentVersion="1.0.0+a" />);

		await waitFor(() =>
			expect(fetch).toHaveBeenCalledWith("/api/version", { cache: "no-store" }),
		);
		expect(reload).not.toHaveBeenCalled();
	});

	it("hard refreshes once when a new version is available", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse("1.0.0+b"));

		render(<VersionRefreshBoundary currentVersion="1.0.0+a" />);

		await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
		expect(sessionStorage.getItem("switchbord:last-hard-refresh-version")).toBe(
			"1.0.0+b",
		);
	});

	it("does not loop when this target version already triggered a reload", async () => {
		sessionStorage.setItem("switchbord:last-hard-refresh-version", "1.0.0+b");
		vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse("1.0.0+b"));

		render(<VersionRefreshBoundary currentVersion="1.0.0+a" />);

		await waitFor(() => expect(fetch).toHaveBeenCalled());
		expect(reload).not.toHaveBeenCalled();
	});

	it("defers reload while the operator is focused in an editable field", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse("1.0.0+b"));
		const input = document.createElement("input");
		document.body.append(input);
		input.focus();

		render(<VersionRefreshBoundary currentVersion="1.0.0+a" />);

		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(fetch).not.toHaveBeenCalled();
		expect(reload).not.toHaveBeenCalled();

		input.blur();
		act(() => window.dispatchEvent(new Event("focus")));

		await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
		input.remove();
	});
});
