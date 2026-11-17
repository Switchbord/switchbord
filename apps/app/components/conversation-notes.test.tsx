// BORD-1105 review blocker: the notes panel shows edit/delete only on the
// caller's own notes, keyed on `currentUserId`. InboxWorkspace rendered the
// panel without it, so the controls never appeared and the PATCH/DELETE
// /api/conversations/[conversationId]/notes/[noteId] route could not be
// reached from the product.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { type ConversationNote, ConversationNotes } from "./conversation-notes";

const CONVERSATION_ID = "5b0c6f1e-2f4a-4c1d-9a63-0d3f7f2b8e11";
const SELF_ID = "0e7d4c2a-6b1f-4f3e-8a9d-1c2b3a4d5e6f";
const OTHER_ID = "9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a";

const BASE_NOTE = {
	workspace_id: "ws-1",
	conversation_id: CONVERSATION_ID,
	deleted_at: null,
	created_at: "2026-05-03T11:18:00.000Z",
	updated_at: null,
	author_avatar: null,
} as const;

const OWN_NOTE: ConversationNote = {
	...BASE_NOTE,
	id: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
	author_id: SELF_ID,
	author_name: "Self Operator",
	body: "My own note",
};

const OTHER_NOTE: ConversationNote = {
	...BASE_NOTE,
	id: "6d5c4b3a-2f1e-4d0c-9b8a-7f6e5d4c3b2a",
	author_id: OTHER_ID,
	author_name: "Other Operator",
	body: "Another operator's note",
};

const NOTES_URL = `/api/conversations/${CONVERSATION_ID}/notes`;
const noteUrl = (noteId: string) => `${NOTES_URL}/${noteId}`;

interface FetchInit {
	readonly method?: string;
	readonly headers?: Record<string, string>;
	readonly body?: string;
}

let serverNotes: ConversationNote[] = [];

const jsonResponse = (payload: unknown, status = 200) => ({
	ok: status >= 200 && status < 300,
	status,
	json: async () => payload,
});

// A stand-in for the notes routes: GET lists `serverNotes`, PATCH and DELETE
// mutate it the way the real route does for the note's author.
const fetchMock = vi.fn(async (url: string, init?: FetchInit) => {
	const method = init?.method ?? "GET";
	if (method === "GET" && url === NOTES_URL) {
		return jsonResponse({ notes: serverNotes });
	}
	const noteId = url.startsWith(`${NOTES_URL}/`)
		? url.slice(NOTES_URL.length + 1)
		: null;
	if (noteId && method === "DELETE") {
		serverNotes = serverNotes.filter((item) => item.id !== noteId);
		return jsonResponse({ deleted: true });
	}
	if (noteId && method === "PATCH") {
		const { body } = JSON.parse(init?.body ?? "{}") as { body: string };
		serverNotes = serverNotes.map((item) =>
			item.id === noteId
				? { ...item, body, updated_at: "2026-05-03T12:00:00.000Z" }
				: item,
		);
		return jsonResponse({ note: serverNotes.find((n) => n.id === noteId) });
	}
	return jsonResponse({ error: "unexpected_request" }, 500);
});

const mutationCalls = () =>
	fetchMock.mock.calls.filter(([, init]) => (init?.method ?? "GET") !== "GET");

class ResizeObserverStub {
	observe() {
		return undefined;
	}
	unobserve() {
		return undefined;
	}
	disconnect() {
		return undefined;
	}
}

const renderNotes = (currentUserId?: string) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			<ConversationNotes
				conversationId={CONVERSATION_ID}
				currentUserId={currentUserId}
			/>
		</NextIntlClientProvider>,
	);

// The note body is a direct child of the note's card.
const noteCard = (body: string) => {
	const card = screen.getByText(body).parentElement;
	if (!card) {
		throw new Error(`note card not found for ${body}`);
	}
	return card;
};

const findNoteCard = async (body: string) => {
	await screen.findByText(body);
	return noteCard(body);
};

beforeEach(() => {
	serverNotes = [OWN_NOTE, OTHER_NOTE];
	fetchMock.mockClear();
	vi.stubGlobal("fetch", fetchMock);
	vi.stubGlobal("ResizeObserver", ResizeObserverStub);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("ConversationNotes author controls", () => {
	it("shows edit and delete on the caller's own note only", async () => {
		renderNotes(SELF_ID);

		const own = await findNoteCard(OWN_NOTE.body);
		const other = noteCard(OTHER_NOTE.body);

		expect(within(own).getByTitle("Edit note")).toBeTruthy();
		expect(within(own).getByTitle("Delete note")).toBeTruthy();
		expect(within(other).queryByTitle("Edit note")).toBeNull();
		expect(within(other).queryByTitle("Delete note")).toBeNull();
		expect(screen.getAllByTitle("Edit note")).toHaveLength(1);
		expect(screen.getAllByTitle("Delete note")).toHaveLength(1);
	});

	it("shows no edit or delete controls without a currentUserId", async () => {
		renderNotes(undefined);

		await screen.findByText(OWN_NOTE.body);

		expect(screen.queryByTitle("Edit note")).toBeNull();
		expect(screen.queryByTitle("Delete note")).toBeNull();
	});

	it("deletes the caller's note with DELETE /api/conversations/<id>/notes/<noteId>", async () => {
		renderNotes(SELF_ID);

		const own = await findNoteCard(OWN_NOTE.body);
		fireEvent.click(within(own).getByTitle("Delete note"));

		await waitFor(() => expect(screen.queryByText(OWN_NOTE.body)).toBeNull());
		expect(mutationCalls()).toEqual([
			[noteUrl(OWN_NOTE.id), { method: "DELETE" }],
		]);
		expect(screen.getByText(OTHER_NOTE.body)).toBeTruthy();
	});

	it("saves an edit with PATCH and the trimmed { body } the route reads", async () => {
		renderNotes(SELF_ID);

		const own = await findNoteCard(OWN_NOTE.body);
		fireEvent.click(within(own).getByTitle("Edit note"));
		fireEvent.change(screen.getByDisplayValue(OWN_NOTE.body), {
			target: { value: "  Updated note  " },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));

		const edited = await findNoteCard("Updated note");
		expect(mutationCalls()).toEqual([
			[
				noteUrl(OWN_NOTE.id),
				{
					method: "PATCH",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ body: "Updated note" }),
				},
			],
		]);
		expect(within(edited).getByText("(edited)")).toBeTruthy();
	});
});

describe("InboxWorkspace -> ConversationNotes wiring", () => {
	// InboxWorkspace is too large to mount here, so pin the prop at the call
	// site (same approach as inbox-compact-pane-source.test.ts). The id chain:
	// inbox/page.tsx passes currentOperator.id = auth().userId, and the notes
	// POST route stores that same auth().userId as author_id.
	it("passes the signed-in operator's id as currentUserId", () => {
		const source = readFileSync(join(__dirname, "inbox-workspace.tsx"), "utf8");
		const elements = source.match(/<ConversationNotes\b[\s\S]*?\/>/g) ?? [];

		expect(elements).toHaveLength(1);
		expect(elements[0]).toMatch(/\scurrentUserId=\{currentOperator\?\.id\}/);
	});
});
