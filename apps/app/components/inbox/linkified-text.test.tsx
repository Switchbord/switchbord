import {
	detectLinks,
	LinkifiedText,
} from "@repo/design-system/components/whatsapp/linkified-text";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => cleanup());

describe("detectLinks", () => {
	it("returns an empty array for the empty string", () => {
		expect(detectLinks("")).toEqual([]);
	});

	it("returns a single text segment when there is no URL", () => {
		expect(detectLinks("just plain text, no links here")).toEqual([
			{ type: "text", value: "just plain text, no links here" },
		]);
	});

	it("detects an https URL surrounded by text", () => {
		expect(detectLinks("see https://example.com/path now")).toEqual([
			{ type: "text", value: "see " },
			{
				type: "link",
				value: "https://example.com/path",
				href: "https://example.com/path",
			},
			{ type: "text", value: " now" },
		]);
	});

	it("promotes a bare www. host to https", () => {
		expect(detectLinks("go to www.gbviaggi.it for offers")).toEqual([
			{ type: "text", value: "go to " },
			{
				type: "link",
				value: "www.gbviaggi.it",
				href: "https://www.gbviaggi.it",
			},
			{ type: "text", value: " for offers" },
		]);
	});

	it("trims trailing sentence punctuation out of the link", () => {
		expect(detectLinks("book here: https://example.com/offer.")).toEqual([
			{ type: "text", value: "book here: " },
			{
				type: "link",
				value: "https://example.com/offer",
				href: "https://example.com/offer",
			},
			{ type: "text", value: "." },
		]);
	});

	it("trims an unbalanced closing paren but keeps balanced ones", () => {
		expect(
			detectLinks("(see https://en.wikipedia.org/wiki/Foo_(bar))"),
		).toEqual([
			{ type: "text", value: "(see " },
			{
				type: "link",
				value: "https://en.wikipedia.org/wiki/Foo_(bar)",
				href: "https://en.wikipedia.org/wiki/Foo_(bar)",
			},
			{ type: "text", value: ")" },
		]);
	});

	it("trims mixed unbalanced trailing brackets and re-exposed punctuation", () => {
		// ).] after the URL: unbalanced ) and ] are trimmed, the . between
		// them is punctuation re-exposed by the bracket removal.
		expect(detectLinks("x https://ex.com/a).] y")).toEqual([
			{ type: "text", value: "x " },
			{ type: "link", value: "https://ex.com/a", href: "https://ex.com/a" },
			{ type: "text", value: ").] y" },
		]);
	});

	it("handles a URL with thousands of trailing brackets in linear time (regression)", () => {
		// Regression: trimTrailing re-split() the whole candidate per removed
		// char — O(n²), measured ~6.5s at 30K trailing brackets. That ran on
		// the main thread for every rendered message body. Must be linear now.
		const raw = `https://example.com/a${")".repeat(30_000)}`;
		const startedAt = performance.now();
		const segments = detectLinks(`see ${raw} ok`);
		expect(performance.now() - startedAt).toBeLessThan(1_000);
		expect(segments.filter((s) => s.type === "link")).toEqual([
			{
				type: "link",
				value: "https://example.com/a",
				href: "https://example.com/a",
			},
		]);
	});

	it("detects multiple URLs in one string", () => {
		const segments = detectLinks("a https://one.com b http://two.com c");
		expect(segments.filter((s) => s.type === "link")).toEqual([
			{ type: "link", value: "https://one.com", href: "https://one.com" },
			{ type: "link", value: "http://two.com", href: "http://two.com" },
		]);
	});

	it("does NOT linkify javascript: or data: schemes", () => {
		// Neither scheme matches the http(s)/www pattern, so they remain text.
		expect(detectLinks("javascript:alert(1)")).toEqual([
			{ type: "text", value: "javascript:alert(1)" },
		]);
		expect(detectLinks("data:text/html,<script>x</script>")).toEqual([
			{ type: "text", value: "data:text/html,<script>x</script>" },
		]);
	});
});

describe("LinkifiedText", () => {
	it("renders URLs as anchors with safe target/rel and the raw text otherwise", () => {
		const { container } = render(
			<LinkifiedText text="ciao https://gbviaggi.it/sicilia 👋" />,
		);
		const anchor = container.querySelector("a");
		expect(anchor).not.toBeNull();
		expect(anchor?.getAttribute("href")).toBe("https://gbviaggi.it/sicilia");
		expect(anchor?.getAttribute("target")).toBe("_blank");
		expect(anchor?.getAttribute("rel")).toBe("noopener noreferrer nofollow");
		expect(anchor?.textContent).toBe("https://gbviaggi.it/sicilia");
		// Surrounding text (including the emoji) is preserved.
		expect(container.textContent).toBe("ciao https://gbviaggi.it/sicilia 👋");
	});

	it("renders no anchor when there is no URL", () => {
		const { container } = render(<LinkifiedText text="no links at all" />);
		expect(container.querySelector("a")).toBeNull();
		expect(container.textContent).toBe("no links at all");
	});

	it("stops click propagation so a clickable parent is not also triggered", () => {
		let parentClicked = false;
		const { container } = render(
			<LinkifiedText text="open https://example.com" />,
		);
		// Wrap the rendered output in a parent that listens for bubbled clicks.
		const parent = document.createElement("div");
		parent.addEventListener("click", () => {
			parentClicked = true;
		});
		parent.appendChild(container);
		const anchor = parent.querySelector("a");
		expect(anchor).not.toBeNull();
		// Prevent jsdom from trying to navigate on the click.
		anchor?.addEventListener("click", (e) => e.preventDefault());
		anchor?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		expect(parentClicked).toBe(false);
	});
});
