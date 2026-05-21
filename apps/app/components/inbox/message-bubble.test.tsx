import type { Message } from "@repo/domain";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	within,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import messages from "../../messages/en.json";
import { FlowResponseBubble, MessageBubble } from "./message-bubble";

const renderWithIntl = (children: ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			{children}
		</NextIntlClientProvider>,
	);

afterEach(() => cleanup());

const baseMessage = (overrides: Partial<Message> = {}): Message => ({
	id: "msg-1",
	direction: "inbound",
	deliveryStatus: "delivered",
	authorLabel: "Customer",
	body: "Hello",
	createdAt: "2026-04-26T12:00:00Z",
	...overrides,
});

describe("MessageBubble", () => {
	it("renders long text in a dynamically growing, wrapping text bubble", () => {
		const longText = Array.from(
			{ length: 6 },
			() =>
				"This is a very long inbound customer message that should stay visible inside the bubble rather than being clipped or forced into a single horizontal line.",
		).join(" ");

		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({ body: longText })}
				isRunStart
				isRunEnd
			/>,
		);

		expect(screen.getByText(longText)).toBeTruthy();
		const bubble = container.querySelector("[data-message-bubble]");
		expect(bubble).toBeTruthy();
		expect(bubble?.className).toContain("max-w-[min(42rem,92%)]");
		expect(bubble?.className).toContain("w-fit");
		expect(bubble?.className).not.toContain("overflow-hidden");

		const body = container.querySelector("[data-message-body]");
		expect(body).toBeTruthy();
		expect(body?.className).toContain("whitespace-pre-wrap");
		expect(body?.className).toContain("break-words");
		expect(body?.className).toContain("[overflow-wrap:anywhere]");
	});
	it("shows authorLabel on inbound run-start bubbles", () => {
		renderWithIntl(
			<MessageBubble
				message={baseMessage({ direction: "inbound", authorLabel: "Alice" })}
				isRunStart
				isRunEnd
			/>,
		);
		expect(screen.getByText("Alice")).toBeTruthy();
	});
	it("shows authorLabel on outbound run-start bubbles for agent attribution", () => {
		renderWithIntl(
			<MessageBubble
				message={baseMessage({
					direction: "outbound",
					deliveryStatus: "sent",
					authorLabel: "Bob (Agent)",
				})}
				isRunStart
				isRunEnd
			/>,
		);
		expect(screen.getByText("Bob (Agent)")).toBeTruthy();
	});
	it("does not show authorLabel on outbound mid-run bubbles", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					direction: "outbound",
					deliveryStatus: "sent",
					authorLabel: "Bob (Agent)",
				})}
				isRunStart={false}
				isRunEnd
			/>,
		);
		expect(within(container).queryByText("Bob (Agent)")).toBeNull();
	});
	it("renders image media and caption text together for inbound image messages", () => {
		renderWithIntl(
			<MessageBubble
				message={baseMessage({
					body: "Opening day photo",
					media: {
						type: "image",
						url: "https://cdn.example.com/inbound-photo.jpg",
						caption: "Opening day photo",
					},
				})}
				isRunStart
				isRunEnd
			/>,
		);

		const image = screen.getByRole("img", { name: "Opening day photo" });
		expect(image.getAttribute("src")).toBe(
			"https://cdn.example.com/inbound-photo.jpg",
		);
		expect(screen.getByText("Opening day photo")).toBeTruthy();
	});

	it("opens the message action menu and triggers copy/react/forward/delete actions", async () => {
		const actions: string[] = [];
		renderWithIntl(
			<MessageBubble
				message={baseMessage({ id: "msg-actions", body: "Copy me" })}
				isRunStart
				isRunEnd
				onReply={() => actions.push("reply")}
				onCopy={() => actions.push("copy")}
				onReact={() => actions.push("react")}
				onForward={() => actions.push("forward")}
				onSoftDelete={() => actions.push("delete")}
			/>,
		);

		const trigger = screen.getByRole("button", { name: "Message actions" });
		fireEvent.pointerDown(trigger);
		fireEvent.click(await screen.findByRole("menuitem", { name: "Copy" }));
		expect(actions).toContain("copy");

		fireEvent.pointerDown(trigger);
		fireEvent.click(await screen.findByRole("menuitem", { name: "React" }));
		expect(actions).toContain("react");

		fireEvent.pointerDown(trigger);
		fireEvent.click(await screen.findByRole("menuitem", { name: "Forward" }));
		expect(actions).toContain("forward");

		fireEvent.pointerDown(trigger);
		fireEvent.click(
			await screen.findByRole("menuitem", { name: "Delete for me" }),
		);
		expect(actions).toContain("delete");
	});
	it("renders soft-deleted messages as local placeholders", () => {
		const { container } = renderWithIntl(
			<MessageBubble
				message={baseMessage({
					body: "Hidden text",
					meta: { deletedAt: "2026-04-28T10:05:00.000Z" },
				})}
				isRunStart
				isRunEnd
			/>,
		);

		expect(screen.getByText("Message deleted"));
		expect(screen.queryByText("Hidden text")).toBeNull();
		expect(container.querySelector("[data-message-deleted]")).toBeTruthy();
	});
	it("renders a structured Flow response bubble for completed WhatsApp Flow replies", () => {
		renderWithIntl(
			<FlowResponseBubble
				message={baseMessage({
					body: "Sent",
					meta: {
						replyKind: "interactive_flow",
						flowResponseRedacted: {
							party: "2 adulti e 1 bimbo di 7 anni",
							dates: "12-19 luglio",
							destinations: ["Puglia", "Basilicata"],
							preferences: {
								meal_plan: "All inclusive",
								budget: "1000 euro",
							},
							flow_token: "hidden-token",
						},
					},
				})}
				isRunStart
				isRunEnd
			/>,
		);

		expect(screen.getByText("Flow Response")).toBeTruthy();
		expect(screen.getAllByText("Domanda")).toHaveLength(4);
		expect(screen.getAllByText("Risposta")).toHaveLength(4);
		expect(screen.getByText("In quanti siete?")).toBeTruthy();
		expect(screen.getByText("2 adulti e 1 bimbo di 7 anni")).toBeTruthy();
		expect(screen.getByText("Quando vorrebbe partire?")).toBeTruthy();
		expect(screen.getByText("12-19 luglio")).toBeTruthy();
		expect(screen.getByText("Dove vorrebbe andare?")).toBeTruthy();
		expect(screen.getByText("Puglia, Basilicata")).toBeTruthy();
		expect(screen.getByText("Preferenze importanti")).toBeTruthy();
		expect(
			screen.getByText(
				"Che trattamento preferisce?: All inclusive · Budget indicativo: 1000 euro",
			),
		).toBeTruthy();
		expect(screen.queryByText("hidden-token")).toBeNull();
	});
});
