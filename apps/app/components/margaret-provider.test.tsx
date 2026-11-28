import { readFileSync } from "node:fs";
import path from "node:path";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMargaretContextStore } from "@/hooks/use-margaret-context";
import type { WorkspaceInfo } from "@/lib/workspace-context";
import messages from "../messages/en.json";
import { MargaretProvider } from "./margaret-provider";

/*
 * The Margaret panel (`ai`, `@ai-sdk/react`, zod v3) is loaded on the first
 * open (or when the operator points at the button), not with every AppShell
 * page, and then stays mounted so the chat survives closing and reopening it.
 * Context publishes re-render the panel only, not the OperatorSidebar. A crash
 * in the panel shows a toast instead of taking down the page.
 */
const { counts, panel, toastError, captureException } = vi.hoisted(() => ({
	counts: { panelModuleLoads: 0, panelMounts: 0, sidebarRenders: 0 },
	panel: { crashOnRender: false },
	toastError: vi.fn(),
	captureException: vi.fn(),
}));

// Next aliases next/dynamic to its app-router build (React.lazy, errors
// reach the nearest boundary) in app/ code; vitest would load the pages one.
vi.mock("next/dynamic", () => import("next/dist/api/app-dynamic"));
vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("@repo/observability/error", () => ({ captureException }));

vi.mock("./operator-sidebar", () => ({
	OperatorSidebar: ({
		onMargaretOpen,
		onMargaretPrefetch,
	}: {
		onMargaretOpen?: () => void;
		onMargaretPrefetch?: () => void;
	}) => {
		counts.sidebarRenders += 1;
		return (
			<button
				type="button"
				onClick={onMargaretOpen}
				onPointerEnter={onMargaretPrefetch}
				onFocus={onMargaretPrefetch}
			>
				Open Margaret
			</button>
		);
	},
}));

// Stands in for the real panel: like it, the chat state lives in the panel
// component and the sheet content only renders while open.
vi.mock("./ai-assistant/margaret-panel", async () => {
	counts.panelModuleLoads += 1;
	const { useMargaretContext } = await import("@/hooks/use-margaret-context");
	return {
		MargaretPanel: ({
			isOpen,
			onClose,
		}: {
			isOpen: boolean;
			onClose: () => void;
		}) => {
			const [draft, setDraft] = useState("");
			const context = useMargaretContext();
			useEffect(() => {
				counts.panelMounts += 1;
			}, []);
			if (panel.crashOnRender) {
				throw new Error("panel render failed");
			}
			if (!isOpen) return null;
			return (
				<div role="dialog" aria-label="Margaret">
					<p>Viewing: {context.kind}</p>
					<textarea
						aria-label="Message"
						value={draft}
						onChange={(event) => setDraft(event.target.value)}
					/>
					<button type="button" onClick={onClose}>
						Close
					</button>
				</div>
			);
		},
	};
});

const workspace: WorkspaceInfo = {
	id: "00000000-0000-4000-8000-00000000a001",
	slug: "test-workspace",
	name: "Test workspace",
	role: "owner",
	logoUrl: null,
};

const renderShell = () =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			<MargaretProvider
				environmentLabel="test"
				currentWorkspace={workspace}
				workspaces={[workspace]}
				showGettingStarted={false}
			>
				<main>page</main>
			</MargaretProvider>
		</NextIntlClientProvider>,
	);

const settle = () =>
	act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

beforeEach(() => {
	counts.panelMounts = 0;
	counts.sidebarRenders = 0;
	panel.crashOnRender = false;
	toastError.mockClear();
	captureException.mockClear();
	act(() => {
		useMargaretContextStore.getState().setContext({ kind: "dashboard" });
	});
});

afterEach(() => {
	cleanup();
});

describe("MargaretProvider", () => {
	it("loads the panel only on intent, and mounts it on the first open", async () => {
		renderShell();
		// Let any eager dynamic import settle.
		await settle();
		expect(counts.panelModuleLoads).toBe(0);
		expect(counts.panelMounts).toBe(0);

		// Pointing at the button prefetches the chunk without mounting the panel.
		fireEvent.pointerEnter(
			screen.getByRole("button", { name: "Open Margaret" }),
		);
		await settle();
		expect(counts.panelModuleLoads).toBe(1);
		expect(counts.panelMounts).toBe(0);
		expect(screen.queryByRole("dialog")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "Open Margaret" }));
		expect(await screen.findByRole("dialog")).toBeTruthy();
		expect(counts.panelModuleLoads).toBe(1);
		expect(counts.panelMounts).toBe(1);
	});

	it("keeps the chat state when the panel is closed and reopened", async () => {
		renderShell();
		fireEvent.click(screen.getByRole("button", { name: "Open Margaret" }));
		const message = await screen.findByRole("textbox", { name: "Message" });
		fireEvent.change(message, { target: { value: "Summarize this inbox" } });

		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(screen.queryByRole("dialog")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "Open Margaret" }));
		const reopened = await screen.findByRole("textbox", { name: "Message" });
		expect((reopened as HTMLTextAreaElement).value).toBe(
			"Summarize this inbox",
		);
		// Same panel instance throughout: never unmounted, never remounted.
		expect(counts.panelMounts).toBe(1);
	});

	it("context publishes re-render the panel, not the sidebar", async () => {
		renderShell();
		fireEvent.click(screen.getByRole("button", { name: "Open Margaret" }));
		await screen.findByRole("dialog");
		const sidebarRenders = counts.sidebarRenders;

		act(() => {
			useMargaretContextStore.getState().setContext({ kind: "inbox" });
		});

		expect(screen.getByText("Viewing: inbox")).toBeTruthy();
		expect(counts.sidebarRenders).toBe(sidebarRenders);
	});

	it("a crash in the panel shows a toast, keeps the page, and can be retried", async () => {
		const consoleError = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		try {
			panel.crashOnRender = true;
			renderShell();
			fireEvent.click(screen.getByRole("button", { name: "Open Margaret" }));
			await settle();

			expect(toastError).toHaveBeenCalledTimes(1);
			expect(toastError).toHaveBeenCalledWith(
				messages.sidebar.margaretLoadFailed,
				expect.objectContaining({
					action: expect.objectContaining({
						label: messages.sidebar.margaretReload,
					}),
				}),
			);
			expect(captureException).toHaveBeenCalledWith(expect.any(Error), {
				area: "margaret-panel",
			});
			expect(screen.getByText("page")).toBeTruthy();
			expect(screen.queryByRole("dialog")).toBeNull();

			// The failed panel was unmounted, so the next open mounts a new one.
			panel.crashOnRender = false;
			fireEvent.click(screen.getByRole("button", { name: "Open Margaret" }));
			expect(await screen.findByRole("dialog")).toBeTruthy();
			expect(toastError).toHaveBeenCalledTimes(1);
		} finally {
			consoleError.mockRestore();
		}
	});

	it("neither the provider nor the shell imports the panel statically", () => {
		const read = (file: string) =>
			readFileSync(path.join(import.meta.dirname, file), "utf8");
		for (const file of ["margaret-provider.tsx", "app-shell.tsx"]) {
			expect(read(file), file).not.toMatch(
				/^import [^;]*from "\.\/ai-assistant\/margaret-panel";/m,
			);
		}
		expect(read("margaret-provider.tsx")).toMatch(
			/dynamic\(\s*\(\) => import\("\.\/ai-assistant\/margaret-panel"\)/,
		);
		expect(read("margaret-provider.tsx")).not.toContain("useMargaretContext");
	});
});
