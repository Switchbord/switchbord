import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	ConversationTabs,
	type InboxConversationTab,
	MAX_INBOX_CONVERSATION_TABS,
	upsertInboxConversationTab,
} from "./conversation-tabs";

const tab = (id: string, title = `Contact ${id}`): InboxConversationTab => ({
	id,
	title,
	subtitle: `+1555000${id}`,
});

const labels = {
	ariaLabel: "Open conversation tabs",
	open: (title: string) => `Open ${title}`,
	close: (title: string) => `Close ${title}`,
};

afterEach(() => {
	cleanup();
});

describe("upsertInboxConversationTab", () => {
	it("appends newly selected conversations and keeps only the newest tab slots", () => {
		const existing = Array.from(
			{ length: MAX_INBOX_CONVERSATION_TABS },
			(_, i) => tab(String(i + 1)),
		);

		const next = upsertInboxConversationTab(existing, tab("new"));

		expect(next).toHaveLength(MAX_INBOX_CONVERSATION_TABS);
		expect(next.map((item) => item.id)).toEqual([
			"2",
			"3",
			"4",
			"5",
			"6",
			"7",
			"8",
			"new",
		]);
	});

	it("updates an existing tab display name without changing its position", () => {
		const next = upsertInboxConversationTab(
			[tab("a", "Ada"), tab("b", "Grace"), tab("c", "Linus")],
			tab("b", "Grace Hopper"),
		);

		expect(next.map((item) => item.id)).toEqual(["a", "b", "c"]);
		expect(next[1]?.title).toBe("Grace Hopper");
	});
});

describe("ConversationTabs", () => {
	it("renders contact display names as chrome-style shrinking tabs", () => {
		render(
			<ConversationTabs
				tabs={[tab("a", "Ada Lovelace"), tab("b", "Grace Hopper")]}
				activeId="b"
				labels={labels}
				onSelect={() => {}}
				onClose={() => {}}
			/>,
		);

		const tabList = screen.getByLabelText("Open conversation tabs");
		const renderedTabs = screen.getAllByTestId("inbox-conversation-tab");

		expect(tabList).toBeTruthy();
		expect(renderedTabs).toHaveLength(2);
		expect(renderedTabs[0]?.className).toContain("min-w-0");
		expect(renderedTabs[0]?.style.flex).toBe("1 1 160px");
		expect(renderedTabs[0]?.style.maxWidth).toBe("220px");
		expect(
			screen.getByRole("button", { name: "Open Ada Lovelace" }),
		).toBeTruthy();
		expect(
			screen
				.getByRole("button", { name: "Open Grace Hopper" })
				.getAttribute("aria-current"),
		).toBe("page");
	});

	it("lets operators switch to and close a remembered tab", () => {
		const onSelect = vi.fn();
		const onClose = vi.fn();
		render(
			<ConversationTabs
				tabs={[tab("a", "Ada Lovelace"), tab("b", "Grace Hopper")]}
				activeId="a"
				labels={labels}
				onSelect={onSelect}
				onClose={onClose}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Open Grace Hopper" }));
		fireEvent.click(screen.getByRole("button", { name: "Close Ada Lovelace" }));

		expect(onSelect).toHaveBeenCalledWith("b");
		expect(onClose).toHaveBeenCalledWith("a");
	});
});
