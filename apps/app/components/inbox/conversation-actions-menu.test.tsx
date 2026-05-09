import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../messages/en.json";
import { ConversationActionsMenu } from "./conversation-actions-menu";

const renderWithIntl = (children: ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			{children}
		</NextIntlClientProvider>,
	);

const clipboardWriteTextMock = vi.fn();

const baseProps = {
	conversationId: "conv-1",
	state: {
		pinned: false,
		archived: false,
		mutedUntil: null,
	},
};

describe("ConversationActionsMenu copy link action", () => {
	beforeEach(() => {
		clipboardWriteTextMock.mockReset();
		clipboardWriteTextMock.mockResolvedValue(undefined);
		Object.defineProperty(window, "location", {
			value: new URL("https://app.switchbord.ai/inbox?conversation=old"),
			writable: true,
		});
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: clipboardWriteTextMock },
			configurable: true,
		});
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it("copies a canonical conversation handoff link", async () => {
		renderWithIntl(<ConversationActionsMenu {...baseProps} />);

		fireEvent.keyDown(
			screen.getByRole("button", { name: "Conversation actions" }),
			{
				key: "ArrowDown",
			},
		);
		fireEvent.click(
			await screen.findByRole("menuitem", { name: /Copy conversation link/ }),
		);

		await waitFor(() => {
			expect(clipboardWriteTextMock).toHaveBeenCalledWith(
				"https://app.switchbord.ai/inbox?conversation=conv-1",
			);
		});
		await screen.findByText("Conversation link copied");
	});

	it("shows a graceful error when the clipboard write fails", async () => {
		clipboardWriteTextMock.mockRejectedValue(new Error("denied"));
		renderWithIntl(<ConversationActionsMenu {...baseProps} />);

		fireEvent.keyDown(
			screen.getByRole("button", { name: "Conversation actions" }),
			{
				key: "ArrowDown",
			},
		);
		fireEvent.click(
			await screen.findByRole("menuitem", { name: /Copy conversation link/ }),
		);

		await screen.findByText("Unable to copy conversation link");
	});
});
