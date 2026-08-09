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

describe("ConversationActionsMenu block inbound action", () => {
	const fetchMock = vi.fn();

	beforeEach(() => {
		fetchMock.mockReset();
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => ({
				ok: true,
				conversation: {
					id: "conv-1",
					inbound_blocked_at: "2026-08-09T12:00:00.000Z",
				},
			}),
		});
		vi.stubGlobal("fetch", fetchMock);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	const openMenu = async (props = baseProps) => {
		renderWithIntl(<ConversationActionsMenu {...props} />);
		fireEvent.keyDown(
			screen.getByRole("button", { name: "Conversation actions" }),
			{ key: "ArrowDown" },
		);
	};

	it("shows Block inbound when not blocked and requires confirmation", async () => {
		await openMenu({
			...baseProps,
			state: { ...baseProps.state, inboundBlocked: false },
		});
		const item = await screen.findByRole("menuitem", {
			name: /Block inbound/i,
		});
		fireEvent.click(item);
		// Confirmation dialog explains no download/process, outbound ok, consent unchanged.
		expect(await screen.findByText(/will not be downloaded/i)).toBeTruthy();
		expect(screen.getByText(/outbound replies remain possible/i)).toBeTruthy();
		expect(screen.getByText(/consent is unchanged/i)).toBeTruthy();
		// Does not call API until confirm.
		expect(fetchMock).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: /Block inbound/i }));
		await waitFor(() => {
			expect(fetchMock).toHaveBeenCalledWith(
				expect.stringContaining("/api/inbox/conversations/conv-1/actions"),
				expect.objectContaining({
					method: "PATCH",
					body: JSON.stringify({ action: "block_inbound" }),
				}),
			);
		});
	});

	it("shows Unblock inbound when blocked and calls unblock without extra confirm", async () => {
		const onChange = vi.fn();
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => ({
				ok: true,
				conversation: { id: "conv-1", inbound_blocked_at: null },
			}),
		});
		await openMenu({
			...baseProps,
			state: { ...baseProps.state, inboundBlocked: true },
			onChange,
		});
		const item = await screen.findByRole("menuitem", {
			name: /Unblock inbound/i,
		});
		fireEvent.click(item);
		await waitFor(() => {
			expect(fetchMock).toHaveBeenCalledWith(
				expect.stringContaining("/api/inbox/conversations/conv-1/actions"),
				expect.objectContaining({
					method: "PATCH",
					body: JSON.stringify({ action: "unblock_inbound" }),
				}),
			);
		});
		await waitFor(() => {
			expect(onChange).toHaveBeenCalledWith(
				expect.objectContaining({ inboundBlocked: false }),
			);
		});
	});
});
