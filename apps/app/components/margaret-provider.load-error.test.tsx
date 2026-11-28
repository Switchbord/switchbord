import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceInfo } from "@/lib/workspace-context";
import messages from "../messages/en.json";
import { MargaretProvider } from "./margaret-provider";

/*
 * A failed Margaret chunk (gone after a deploy, flaky network) must not reach
 * the route's error.tsx: it shows a toast with a reload action instead, and
 * the page and the Margaret button keep working.
 */
const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));

// Next aliases next/dynamic to its app-router build (React.lazy, errors
// reach the nearest boundary) in app/ code; vitest would load the pages one.
vi.mock("next/dynamic", () => import("next/dist/api/app-dynamic"));
vi.mock("sonner", () => ({ toast: { error: toastError } }));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));
vi.mock("./operator-sidebar", () => ({
	OperatorSidebar: ({ onMargaretOpen }: { onMargaretOpen?: () => void }) => (
		<button type="button" onClick={onMargaretOpen}>
			Open Margaret
		</button>
	),
}));
vi.mock("./ai-assistant/margaret-panel", () => {
	throw new Error("Failed to load chunk margaret-panel");
});

const workspace: WorkspaceInfo = {
	id: "00000000-0000-4000-8000-00000000a002",
	slug: "test-workspace",
	name: "Test workspace",
	role: "owner",
	logoUrl: null,
};

const settle = () =>
	act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 20));
	});

afterEach(() => {
	cleanup();
});

describe("MargaretProvider when the panel chunk fails to load", () => {
	it("shows a toast with a reload action and keeps the page", async () => {
		const consoleError = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		try {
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

			fireEvent.click(screen.getByRole("button", { name: "Open Margaret" }));
			await settle();
			expect(toastError).toHaveBeenCalledTimes(1);
			const [text, options] = toastError.mock.calls[0];
			expect(text).toBe(messages.sidebar.margaretLoadFailed);
			expect(options.action.label).toBe(messages.sidebar.margaretReload);
			expect(screen.getByText("page")).toBeTruthy();

			// Opening again does not crash either.
			fireEvent.click(screen.getByRole("button", { name: "Open Margaret" }));
			await settle();
			expect(toastError).toHaveBeenCalledTimes(2);
			expect(screen.getByText("page")).toBeTruthy();
			expect(
				screen.getByRole("button", { name: "Open Margaret" }),
			).toBeTruthy();
		} finally {
			consoleError.mockRestore();
		}
	});
});
