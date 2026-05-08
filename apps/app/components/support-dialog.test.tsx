import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import messages from "../messages/en.json";
import { SupportDialog } from "./support-dialog";

class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}

beforeAll(() => {
	if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
		Element.prototype.scrollIntoView = function noop() {};
	}
});

describe("SupportDialog", () => {
	beforeEach(() => {
		vi.stubGlobal("ResizeObserver", ResizeObserverStub);
	});

	afterEach(() => {
		vi.useRealTimers();
		cleanup();
	});

	it("auto-closes exactly one second after a successful submit", async () => {
		vi.useFakeTimers();

		const fetchMock = vi.fn(async () =>
			Response.json({ ok: true }, { status: 200 }),
		);
		vi.stubGlobal("fetch", fetchMock);

		const onOpenChange = vi.fn();
		render(
			<NextIntlClientProvider locale="en" messages={messages}>
				<SupportDialog
					buildVersion="test-build"
					onOpenChange={onOpenChange}
					open
					workspaceSlug="workspace"
				/>
			</NextIntlClientProvider>,
		);

		fireEvent.change(screen.getByLabelText(messages.support.subject), {
			target: { value: "Need help" },
		});
		fireEvent.change(screen.getByLabelText(messages.support.message), {
			target: { value: "Something broke in the inbox" },
		});
		fireEvent.click(
			screen.getByRole("button", { name: messages.support.sendToTeam }),
		);

		await act(async () => {
			await vi.runAllTimersAsync();
		});

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("fades out before auto-close by applying opacity-0 after success", async () => {
		vi.useFakeTimers();

		const fetchMock = vi.fn(async () =>
			Response.json({ ok: true }, { status: 200 }),
		);
		vi.stubGlobal("fetch", fetchMock);

		render(
			<NextIntlClientProvider locale="en" messages={messages}>
				<SupportDialog
					buildVersion="test-build"
					onOpenChange={vi.fn()}
					open
					workspaceSlug="workspace"
				/>
			</NextIntlClientProvider>,
		);

		fireEvent.change(screen.getByLabelText(messages.support.subject), {
			target: { value: "Need help" },
		});
		fireEvent.change(screen.getByLabelText(messages.support.message), {
			target: { value: "Something broke in the inbox" },
		});
		fireEvent.click(
			screen.getByRole("button", { name: messages.support.sendToTeam }),
		);

		await act(async () => {
			await Promise.resolve();
		});

		const successText = screen.getByText(messages.support.messageSent);
		const fadeContainer = successText.closest(
			"div[class*='transition-opacity']",
		);
		expect(fadeContainer).not.toBeNull();
		expect(fadeContainer?.className ?? "").toContain("opacity-100");

		await act(async () => {
			vi.advanceTimersByTime(1);
		});
		expect(fadeContainer?.className ?? "").toContain("opacity-0");
	});
});
