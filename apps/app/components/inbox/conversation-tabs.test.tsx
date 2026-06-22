import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	ConversationTabs,
<<<<<<< HEAD
	INBOX_TABS_STORAGE_PREFIX,
	type InboxConversationTab,
	MAX_INBOX_CONVERSATION_TABS,
	readPersistedInboxTabs,
	upsertInboxConversationTab,
	writePersistedInboxTabs,
=======
	type InboxConversationTab,
	MAX_INBOX_CONVERSATION_TABS,
	upsertInboxConversationTab,
>>>>>>> bord-818-proactive-draft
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
<<<<<<< HEAD

	it("green-highlights tabs with unread messages and marks them on the row", () => {
		render(
			<ConversationTabs
				tabs={[tab("a", "Ada Lovelace"), tab("b", "Grace Hopper")]}
				activeId="a"
				labels={labels}
				unreadConversationIds={new Set(["b"])}
				onSelect={() => {}}
				onClose={() => {}}
			/>,
		);

		const rows = screen.getAllByTestId("inbox-conversation-tab");
		// Tab "a" is active → never unread-highlighted.
		expect(rows[0]?.getAttribute("data-unread")).toBeNull();
		// Tab "b" is unread → flagged + emerald accent rendered.
		expect(rows[1]?.getAttribute("data-unread")).toBe("true");
		expect(rows[1]?.className).toContain("emerald");
		expect(screen.getByTestId("inbox-conversation-tab-unread")).toBeTruthy();
	});

	it("renders the GB-Agent generation status icon on a tab with an active run", async () => {
		const { useGbAgentDraftRunsStore } = await import(
			"@/stores/gb-agent-draft-runs-store"
		);
		useGbAgentDraftRunsStore.setState({ runs: {} });
		useGbAgentDraftRunsStore
			.getState()
			.setRun("b", { status: "streaming", phase: "thinking" });

		render(
			<ConversationTabs
				tabs={[tab("a", "Ada Lovelace"), tab("b", "Grace Hopper")]}
				activeId="a"
				labels={labels}
				onSelect={() => {}}
				onClose={() => {}}
			/>,
		);

		// Tab "b" has an in-flight run → the bot indicator is present (pulsing
		// violet). Tab "a" has no run → no indicator.
		const indicators = screen.getAllByTestId("gb-agent-draft-status-indicator");
		expect(indicators).toHaveLength(1);
		expect(indicators[0]?.getAttribute("data-status")).toBe("streaming");

		useGbAgentDraftRunsStore.setState({ runs: {} });
	});
});

describe("inbox tab persistence", () => {
	const makeStorage = (): Storage => {
		const map = new Map<string, string>();
		return {
			get length() {
				return map.size;
			},
			clear: () => map.clear(),
			getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
			setItem: (k: string, v: string) => {
				map.set(k, v);
			},
			removeItem: (k: string) => {
				map.delete(k);
			},
			key: (i: number) => Array.from(map.keys())[i] ?? null,
		} as Storage;
	};

	it("round-trips tabs per workspace and namespaces the storage key", () => {
		const storage = makeStorage();
		const tabs = [tab("a"), tab("b")];
		writePersistedInboxTabs("ws-1", tabs, storage);

		expect(storage.getItem(`${INBOX_TABS_STORAGE_PREFIX}ws-1`)).toBeTruthy();
		expect(readPersistedInboxTabs("ws-1", storage)).toEqual(tabs);
		// A different workspace does NOT see ws-1's tabs.
		expect(readPersistedInboxTabs("ws-2", storage)).toEqual([]);
	});

	it("caps persisted tabs at the max slot count", () => {
		const storage = makeStorage();
		const many = Array.from(
			{ length: MAX_INBOX_CONVERSATION_TABS + 3 },
			(_, i) => tab(`c${i}`),
		);
		writePersistedInboxTabs("ws", many, storage);
		const read = readPersistedInboxTabs("ws", storage);
		expect(read).toHaveLength(MAX_INBOX_CONVERSATION_TABS);
		// keeps the newest slots
		expect(read[read.length - 1]?.id).toBe(
			`c${MAX_INBOX_CONVERSATION_TABS + 2}`,
		);
	});

	it("is SSR-safe and tolerant of corrupt or empty values", () => {
		// null storage (server) → no throw, empty result
		expect(readPersistedInboxTabs("ws", null)).toEqual([]);
		expect(() => writePersistedInboxTabs("ws", [tab("a")], null)).not.toThrow();

		const storage = makeStorage();
		// corrupt JSON
		storage.setItem(`${INBOX_TABS_STORAGE_PREFIX}ws`, "{not json");
		expect(readPersistedInboxTabs("ws", storage)).toEqual([]);
		// wrong shape (array of non-tabs) → filtered out
		storage.setItem(
			`${INBOX_TABS_STORAGE_PREFIX}ws`,
			JSON.stringify([1, { id: 5 }]),
		);
		expect(readPersistedInboxTabs("ws", storage)).toEqual([]);
		// missing workspaceId → no-op
		expect(readPersistedInboxTabs("", storage)).toEqual([]);
	});
=======
>>>>>>> bord-818-proactive-draft
});
