import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ErrorBoundary } from "next/dist/client/components/error-boundary";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import messages from "@/messages/en.json";
import CampaignsError from "./error";
import CampaignsLoading from "./loading";

describe("Campaigns route feedback", () => {
	it("announces visible progress while waiting for the server", () => {
		render(
			<NextIntlClientProvider locale="en" messages={messages}>
				<CampaignsLoading />
			</NextIntlClientProvider>,
		);

		expect(screen.getByRole("status").textContent).toBe("Loading campaigns…");
	});

	it("hides internal details and requests a fresh segment only on explicit retry", async () => {
		const user = userEvent.setup();
		const error = Object.assign(new Error("internal-database-detail"), {
			digest: "private-trace-id",
		});
		const reset = vi.fn();
		let finishRetry: () => void;
		const retry = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finishRetry = resolve;
				}),
		);
		const { container } = render(
			<NextIntlClientProvider locale="en" messages={messages}>
				<CampaignsError error={error} reset={reset} retry={retry} />
			</NextIntlClientProvider>,
		);

		expect(screen.getByRole("alert").textContent).toBe(
			"Could not load campaigns.",
		);
		expect(container.innerHTML).not.toContain(error.message);
		expect(container.innerHTML).not.toContain(error.digest);
		expect(retry).not.toHaveBeenCalled();
		const button = screen.getByRole("button", { name: "Try again" });
		await user.tab();
		expect(document.activeElement).toBe(button);
		await user.keyboard("{Enter}");
		expect(button.hasAttribute("disabled")).toBe(true);
		expect(button.textContent).toContain("Loading campaigns…");
		await user.click(button);
		expect(retry).toHaveBeenCalledTimes(1);
		expect(reset).not.toHaveBeenCalled();

		await act(async () => finishRetry());
		expect(button.hasAttribute("disabled")).toBe(false);
		expect(button.textContent).toBe("Try again");
	});

	it("recovers through Next's boundary even when a render-only reset would fail again", async () => {
		const user = userEvent.setup();
		const router = {
			back: vi.fn(),
			forward: vi.fn(),
			push: vi.fn(),
			replace: vi.fn(),
			prefetch: vi.fn(),
			refresh: vi.fn(),
			bfcacheId: "campaigns",
		};
		function Segment() {
			if (!router.refresh.mock.calls.length) throw new Error("read failed");
			return <p>Campaigns loaded</p>;
		}
		render(
			<NextIntlClientProvider locale="en" messages={messages}>
				<AppRouterContext.Provider value={router}>
					<ErrorBoundary errorComponent={CampaignsError}>
						<Segment />
					</ErrorBoundary>
				</AppRouterContext.Provider>
			</NextIntlClientProvider>,
			{ onCaughtError: vi.fn() },
		);

		expect(router.refresh).not.toHaveBeenCalled();
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(router.refresh).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.getByText("Campaigns loaded")).toBeDefined();
	});
});
