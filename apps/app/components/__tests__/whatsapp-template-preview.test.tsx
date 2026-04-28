import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WhatsAppTemplatePreview } from "../whatsapp-template-preview";

describe("WhatsAppTemplatePreview", () => {
	it("renders *bold* as <strong>", () => {
		render(
			<WhatsAppTemplatePreview
				components={[{ type: "BODY", text: "hello *world*" }]}
			/>,
		);
		const inner = screen.getByText("world");
		// the text span is wrapped in a <strong>; walk up until we find it.
		expect(inner.closest("strong")).not.toBeNull();
	});

	it("substitutes {{1}} when sampleValues has a matching entry", () => {
		render(
			<WhatsAppTemplatePreview
				components={[{ type: "BODY", text: "Hi {{1}}!" }]}
				sampleValues={{ "1": "Alice" }}
			/>,
		);
		expect(screen.getByText("Alice")).toBeTruthy();
	});

	it("highlights {{1}} when no sampleValue is provided", () => {
		render(
			<WhatsAppTemplatePreview
				components={[{ type: "BODY", text: "Hi {{1}}!" }]}
			/>,
		);
		const ph = screen.getByText("{{1}}");
		expect(ph.className).toMatch(/amber/);
	});

	it("renders QUICK_REPLY buttons before URL buttons (WhatsApp ordering)", () => {
		const { container } = render(
			<WhatsAppTemplatePreview
				components={[
					{ type: "BODY", text: "Pick one:" },
					{
						type: "BUTTONS",
						buttons: [
							{ type: "URL", text: "Open site", url: "https://x.com" },
							{ type: "QUICK_REPLY", text: "Yes please" },
						],
					},
				]}
			/>,
		);
		const buttonTexts = Array.from(container.querySelectorAll("span"))
			.map((el) => el.textContent ?? "")
			.filter((t) => t === "Yes please" || t === "Open site");
		expect(buttonTexts[0]).toBe("Yes please");
		expect(buttonTexts[1]).toBe("Open site");
	});

	it("renders image header preview from a public header URL example", () => {
		render(
			<WhatsAppTemplatePreview
				components={[
					{
						type: "HEADER",
						format: "IMAGE",
						example: { header_url: ["https://cdn.example.com/Futura1.jpeg"] },
					},
					{ type: "BODY", text: "Ciao {{1}}" },
				]}
			/>,
		);

		const image = screen.getByAltText("Template header");
		expect(image.getAttribute("src")).toBe(
			"https://cdn.example.com/Futura1.jpeg",
		);
	});

	it("renders the phone chrome by default and omits it with bubble-only", () => {
		const full = render(
			<WhatsAppTemplatePreview
				contactName="Acme"
				components={[{ type: "BODY", text: "hi" }]}
			/>,
		);
		expect(full.getByText("Acme")).toBeTruthy();
		full.unmount();

		const bubbleOnly = render(
			<WhatsAppTemplatePreview
				contactName="Acme"
				frame="bubble-only"
				components={[{ type: "BODY", text: "hi" }]}
			/>,
		);
		expect(bubbleOnly.queryByText("Acme")).toBeNull();
	});
});
