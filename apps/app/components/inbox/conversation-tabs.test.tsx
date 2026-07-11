import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import messages from "../../messages/en.json";
import {
	COMPRESSED_INBOX_CONVERSATION_TAB_COUNT,
	ConversationTabs,
	INBOX_TABS_STORAGE_PREFIX,
	type InboxConversationTab,
	readPersistedInboxTabs,
	removeInboxConversationTab,
	upsertInboxConversationTab,
	writePersistedInboxTabs,
} from "./conversation-tabs";

// ConversationTabs renders GbAgentDraftStatusIndicator, which reads i18n via
// next-intl, so every render must be wrapped in a provider.
const withIntl = (ui: ReactElement) => (
	<NextIntlClientProvider locale="en" messages={messages}>
		{ui}
	</NextIntlClientProvider>
);
const renderWithIntl = (ui: ReactElement) => render(withIntl(ui));

const tab = (id: string, title = `Contact ${id}`): InboxConversationTab => ({
	id,
	title,
	subtitle: `+1****00${id}`,
});

const labels = {
	ariaLabel: "Open conversation tabs",
	open: (title: string) => `Open ${title}`,
	close: (title: string) => `Close ${title}`,
	previous: "Previous tabs",
	next: "Next tabs",
};

afterEach(() => {
	cleanup();
});

describe("upsertInboxConversationTab", () => {
	it("appends newly selected conversations without dropping older tabs", () => {
		const existing = Array.from(
			{ length: COMPRESSED_INBOX_CONVERSATION_TAB_COUNT + 4 },
			(_, i) => tab(String(i + 1)),
		);

		const next = upsertInboxConversationTab(existing, tab("new"));

		expect(next).toHaveLength(COMPRESSED_INBOX_CONVERSATION_TAB_COUNT + 5);
		expect(next[0]?.id).toBe("1");
		expect(next[next.length - 1]?.id).toBe("new");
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

describe("removeInboxConversationTab", () => {
	it("falls through to the right-hand tab when the active tab closes", () => {
		const result = removeInboxConversationTab(
			[tab("a"), tab("b"), tab("c")],
			"b",
		);

		expect(result.removed).toBe(true);
		expect(result.nextTabs.map((item) => item.id)).toEqual(["a", "c"]);
		expect(result.fallbackTab?.id).toBe("c");
	});

	it("falls left only when closing the rightmost tab", () => {
		const result = removeInboxConversationTab(
			[tab("a"), tab("b"), tab("c")],
			"c",
		);

		expect(result.nextTabs.map((item) => item.id)).toEqual(["a", "b"]);
		expect(result.fallbackTab?.id).toBe("b");
	});
});

describe("ConversationTabs", () => {
	it("renders contact display names as chrome-style shrinking tabs", () => {
		renderWithIntl(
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
		expect(renderedTabs[0]?.style.flexGrow).toBe("1");
		expect(renderedTabs[0]?.style.flexShrink).toBe("1");
		expect(renderedTabs[0]?.style.flexBasis).toBe("0px");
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

	it("compresses up to ten tabs before showing arrow navigation for overflow", () => {
		const tenTabs = Array.from(
			{ length: COMPRESSED_INBOX_CONVERSATION_TAB_COUNT },
			(_, i) => tab(`t${i}`),
		);
		const { rerender } = renderWithIntl(
			<ConversationTabs
				tabs={tenTabs}
				activeId="t0"
				labels={labels}
				onSelect={() => {}}
				onClose={() => {}}
			/>,
		);

		expect(screen.queryByRole("button", { name: labels.previous })).toBeNull();
		expect(
			screen.getByLabelText(labels.ariaLabel).getAttribute("data-scrollable"),
		).toBeNull();
		expect(screen.getAllByTestId("inbox-conversation-tab")).toHaveLength(10);

		rerender(
			withIntl(
				<ConversationTabs
					tabs={[...tenTabs, tab("overflow")]}
					activeId="overflow"
					labels={labels}
					onSelect={() => {}}
					onClose={() => {}}
				/>,
			),
		);

		expect(screen.getByRole("button", { name: labels.previous })).toBeTruthy();
		expect(screen.getByRole("button", { name: labels.next })).toBeTruthy();
		expect(
			screen.getByLabelText(labels.ariaLabel).getAttribute("data-scrollable"),
		).toBe("true");
		expect(screen.getAllByTestId("inbox-conversation-tab")).toHaveLength(11);
	});

	it("keeps the active overflow tab visible without carousel-style smooth centering", () => {
		const scrollIntoView = vi.fn();
		const original = HTMLElement.prototype.scrollIntoView;
		HTMLElement.prototype.scrollIntoView = scrollIntoView;
		try {
			renderWithIntl(
				<ConversationTabs
					tabs={Array.from(
						{ length: COMPRESSED_INBOX_CONVERSATION_TAB_COUNT + 2 },
						(_, i) => tab(`t${i}`),
					)}
					activeId="t11"
					labels={labels}
					onSelect={() => {}}
					onClose={() => {}}
				/>,
			);

			expect(scrollIntoView).toHaveBeenCalledWith({
				block: "nearest",
				inline: "nearest",
				behavior: "auto",
			});
		} finally {
			HTMLElement.prototype.scrollIntoView = original;
		}
	});

	it("lets operators switch to and close a remembered tab", () => {
		const onSelect = vi.fn();
		const onClose = vi.fn();
		renderWithIntl(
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

	it("green-highlights tabs with unread messages and marks them on the row", () => {
		renderWithIntl(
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

		renderWithIntl(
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

	it("persists all open tabs without capping", () => {
		const storage = makeStorage();
		const many = Array.from(
			{ length: COMPRESSED_INBOX_CONVERSATION_TAB_COUNT + 3 },
			(_, i) => tab(`c${i}`),
		);
		writePersistedInboxTabs("ws", many, storage);
		const read = readPersistedInboxTabs("ws", storage);
		expect(read).toHaveLength(COMPRESSED_INBOX_CONVERSATION_TAB_COUNT + 3);
		expect(read[0]?.id).toBe("c0");
		expect(read[read.length - 1]?.id).toBe(
			`c${COMPRESSED_INBOX_CONVERSATION_TAB_COUNT + 2}`,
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
});
