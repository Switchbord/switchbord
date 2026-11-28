import type { ConversationLabel } from "@repo/database";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { LabelPicker } from "./label-picker";

vi.mock("@repo/design-system/components/ui/popover", () => ({
	Popover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
	PopoverContent: ({ children }: { children: ReactNode }) => (
		<div>{children}</div>
	),
	PopoverTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("@repo/design-system/components/ui/scroll-area", () => ({
	ScrollArea: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const labels: ConversationLabel[] = [
	{
		id: "label-urgent",
		workspace_id: "ws-1",
		name: "Urgent",
		color: "#dc2626",
		created_at: "2026-05-02T10:00:00.000Z",
		source: "user",
	},
	{
		id: "label-follow-up",
		workspace_id: "ws-1",
		name: "Follow up",
		color: "#2563eb",
		created_at: "2026-05-02T10:00:00.000Z",
		source: "user",
	},
];

const renderWithIntl = (children: ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			{children}
		</NextIntlClientProvider>,
	);

describe("LabelPicker", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	beforeEach(() => {
		vi.restoreAllMocks();
		global.fetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/labels") {
				return Response.json({ labels });
			}
			if (url === "/api/conversations/conv-a/labels") {
				if (typeof input === "string") {
					return Response.json({ labels: [] });
				}
				return Response.json({ success: true });
			}
			if (url === "/api/conversations/conv-b/labels") {
				return Response.json({ labels: [] });
			}
			if (url.includes("/api/conversations/")) {
				return Response.json({ success: true });
			}
			throw new Error(`Unhandled fetch ${url}`);
		}) as typeof fetch;
	});

	it("does not carry active labels across conversation switches", async () => {
		const { rerender } = renderWithIntl(
			<LabelPicker conversationId="conv-a" />,
		);

		fireEvent.click(screen.getByRole("button", { name: /label/i }));
		await screen.findByRole("button", { name: /urgent/i });
		fireEvent.click(screen.getByRole("button", { name: /urgent/i }));

		// Wait until Urgent is really active: its badge renders next to the
		// picker option, so there are two "Urgent" nodes.
		await waitFor(() => expect(screen.getAllByText("Urgent")).toHaveLength(2));

		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<LabelPicker conversationId="conv-b" />
			</NextIntlClientProvider>,
		);

		expect(screen.queryByText("Urgent")).toBeNull();
	});

	it("ignores stale label responses after switching conversations", async () => {
		vi.useFakeTimers();
		global.fetch = vi.fn((input: RequestInfo | URL) => {
			const url = String(input);
			if (url === "/api/labels")
				return Promise.resolve(Response.json({ labels }));
			if (url === "/api/conversations/conv-a/labels") {
				return new Promise<Response>((resolve) =>
					setTimeout(() => resolve(Response.json({ labels: [labels[0]] })), 50),
				);
			}
			if (url === "/api/conversations/conv-b/labels") {
				return Promise.resolve(Response.json({ labels: [] }));
			}
			return Promise.resolve(Response.json({ success: true }));
		}) as typeof fetch;

		const { rerender } = renderWithIntl(
			<LabelPicker conversationId="conv-a" />,
		);

		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<LabelPicker conversationId="conv-b" />
			</NextIntlClientProvider>,
		);
		await vi.advanceTimersByTimeAsync(60);

		// conv-a's late response (Urgent attached) arrived after the switch and
		// must be dropped: conv-b shows no active label badge. The only "Urgent"
		// left is the workspace label's option inside the picker list.
		expect(global.fetch).toHaveBeenCalledWith(
			"/api/conversations/conv-a/labels",
			expect.anything(),
		);
		expect(screen.getByText("Follow up")).toBeDefined();
		const urgent = screen.getAllByText("Urgent");
		expect(urgent).toHaveLength(1);
		expect(urgent[0]?.closest("button")).not.toBeNull();
	});
});
