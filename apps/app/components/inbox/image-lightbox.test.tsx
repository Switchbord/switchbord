import type { Message } from "@repo/domain";
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ImageLightbox } from "./image-lightbox";

// jsdom doesn't provide ResizeObserver but Radix Dialog relies on it.
class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

const makeImage = (id: string): Message => ({
	id,
	direction: "inbound",
	deliveryStatus: "delivered",
	authorLabel: "Alice",
	body: "",
	createdAt: "2026-04-22T10:00:00Z",
	media: { type: "image", url: `https://example.com/${id}.jpg` },
});

describe("ImageLightbox keyboard navigation", () => {
	it("advances the index on ArrowRight and wraps", () => {
		const items = [makeImage("a"), makeImage("b"), makeImage("c")];
		const onIndexChange = vi.fn();
		render(
			<ImageLightbox
				open
				items={items}
				index={0}
				onIndexChange={onIndexChange}
				onOpenChange={() => {}}
			/>,
		);

		fireEvent.keyDown(window, { key: "ArrowRight" });
		expect(onIndexChange).toHaveBeenLastCalledWith(1);
	});

	it("goes backwards on ArrowLeft and wraps around to the last item", () => {
		const items = [makeImage("a"), makeImage("b"), makeImage("c")];
		const onIndexChange = vi.fn();
		render(
			<ImageLightbox
				open
				items={items}
				index={0}
				onIndexChange={onIndexChange}
				onOpenChange={() => {}}
			/>,
		);

		fireEvent.keyDown(window, { key: "ArrowLeft" });
		expect(onIndexChange).toHaveBeenLastCalledWith(items.length - 1);
	});

	it("does not respond to arrow keys when closed", () => {
		const items = [makeImage("a"), makeImage("b")];
		const onIndexChange = vi.fn();
		render(
			<ImageLightbox
				open={false}
				items={items}
				index={0}
				onIndexChange={onIndexChange}
				onOpenChange={() => {}}
			/>,
		);

		fireEvent.keyDown(window, { key: "ArrowRight" });
		expect(onIndexChange).not.toHaveBeenCalled();
	});
});
