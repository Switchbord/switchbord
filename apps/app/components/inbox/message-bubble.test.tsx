import type { Message } from "@repo/domain";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MessageBubble } from "./message-bubble";

const baseMessage = (overrides: Partial<Message> = {}): Message => ({
	id: "msg-1",
	direction: "inbound",
	deliveryStatus: "delivered",
	authorLabel: "Customer",
	body: "Hello",
	createdAt: "2026-04-26T12:00:00Z",
	...overrides,
});

const outboundMessage = (overrides: Partial<Message> = {}): Message =>
	baseMessage({
		direction: "outbound",
		deliveryStatus: "sent",
		authorLabel: "Nadia Operator",
		body: "We can help with that.",
		createdAt: "2026-04-29T12:00:00Z",
		...overrides,
	});

afterEach(() => cleanup());

describe("MessageBubble", () => {
	it("renders long text in a dynamically growing, wrapping text bubble", () => {
		const longText = Array.from(
			{ length: 6 },
			() =>
				"This is a very long inbound customer message that should stay visible inside the bubble rather than being clipped or forced into a single horizontal line.",
		).join(" ");

		const { container } = render(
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

	it("renders image media and caption text together for inbound image messages", () => {
		render(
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

	it("shows outbound operator author labels at the start of a run", () => {
		render(<MessageBubble message={outboundMessage()} isRunStart isRunEnd />);

		expect(screen.getByText("Nadia Operator")).toBeTruthy();
	});

	it("keeps middle outbound bubbles compact inside a run", () => {
		render(
			<MessageBubble
				message={outboundMessage()}
				isRunStart={false}
				isRunEnd={false}
			/>,
		);

		expect(screen.queryByText("Nadia Operator")).toBeNull();
	});
});
