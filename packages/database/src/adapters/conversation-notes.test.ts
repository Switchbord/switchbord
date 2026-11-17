import { describe, expect, it } from "vitest";
import {
	deleteConversationNote,
	getConversationNotes,
	updateConversationNote,
} from "./conversation-notes";

type Row = Record<string, unknown>;
type FakeDb = {
	conversation_notes: Row[];
	workspace_members: Row[];
};

type QueryResult = { data: unknown; error: { message: string } | null };

const createQuery = (db: FakeDb, table: keyof FakeDb) => {
	const filters: Array<(row: Row) => boolean> = [];
	const nullColumns = new Set<string>();
	const inFilters: Array<{ column: string; values: readonly unknown[] }> = [];
	let orderColumn: string | null = null;
	let ascending = true;
	let updateValues: Row | null = null;

	const matchingRows = () => {
		let rows = [...db[table]];
		for (const filter of filters) rows = rows.filter(filter);
		for (const column of nullColumns) {
			rows = rows.filter((row) => row[column] === null);
		}
		for (const filter of inFilters) {
			rows = rows.filter((row) => filter.values.includes(row[filter.column]));
		}
		return rows;
	};

	const execute = (): { data: Row[]; error: null } => {
		const rows = matchingRows();
		if (updateValues) {
			for (const row of rows) Object.assign(row, updateValues);
			return { data: rows.map((row) => ({ ...row })), error: null };
		}
		if (orderColumn) {
			const column = orderColumn;
			rows.sort(
				(a, b) =>
					String(a[column]).localeCompare(String(b[column])) *
					(ascending ? 1 : -1),
			);
		}
		return { data: rows, error: null };
	};

	const query = {
		select(_clause = "*") {
			return query;
		},
		update(values: Row) {
			updateValues = values;
			return query;
		},
		eq(column: string, value: unknown) {
			filters.push((row) => row[column] === value);
			return query;
		},
		is(column: string, value: unknown) {
			if (value === null) {
				nullColumns.add(column);
			}
			return query;
		},
		in(column: string, values: readonly unknown[]) {
			inFilters.push({ column, values });
			return Promise.resolve(execute());
		},
		order(column: string, options?: { ascending?: boolean }) {
			orderColumn = column;
			ascending = options?.ascending !== false;
			return Promise.resolve(execute());
		},
		// PostgREST semantics: .single() errors on zero rows, .maybeSingle()
		// returns null data.
		single(): Promise<QueryResult> {
			const { data } = execute();
			return Promise.resolve(
				data.length === 1
					? { data: data[0], error: null }
					: { data: null, error: { message: "JSON object requested" } },
			);
		},
		maybeSingle(): Promise<QueryResult> {
			const { data } = execute();
			return Promise.resolve({ data: data[0] ?? null, error: null });
		},
		// biome-ignore lint/suspicious/noThenProperty: fake PostgREST builder is awaitable like the real one
		then(
			resolve: (value: QueryResult) => unknown,
			reject?: (reason: unknown) => unknown,
		) {
			return Promise.resolve(execute()).then(resolve, reject);
		},
	};

	return query;
};

const createFakeAdmin = (db: FakeDb) => ({
	from(table: keyof FakeDb) {
		return createQuery(db, table);
	},
});

const AUTHOR_ID = "6f1d2c3b-0000-4000-8000-000000000001";
const OTHER_USER_ID = "6f1d2c3b-0000-4000-8000-000000000002";

const seedDb = (): FakeDb => ({
	conversation_notes: [
		{
			id: "note-1",
			workspace_id: "ws-1",
			conversation_id: "conv-1",
			author_id: AUTHOR_ID,
			body: "Original note",
			deleted_at: null,
			created_at: "2026-05-03T11:18:00.000Z",
			updated_at: null,
		},
	],
	workspace_members: [
		{
			workspace_id: "ws-1",
			user_id: AUTHOR_ID,
			first_name: "Ada",
			last_name: "Operator",
			avatar_url: null,
		},
	],
});

const OUT_OF_SCOPE = [
	[
		"another workspace",
		"ws-2",
		{ conversationId: "conv-1", authorId: AUTHOR_ID },
	],
	[
		"another conversation",
		"ws-1",
		{ conversationId: "conv-2", authorId: AUTHOR_ID },
	],
	[
		"a non-author",
		"ws-1",
		{ conversationId: "conv-1", authorId: OTHER_USER_ID },
	],
] as const;

describe("conversation notes adapter", () => {
	it("resolves internal note author IDs to workspace member names", async () => {
		const notes = await getConversationNotes(
			createFakeAdmin({
				conversation_notes: [
					{
						id: "note-1",
						workspace_id: "ws-1",
						conversation_id: "conv-1",
						author_id: "b90aad30-69c4-4c83-9692-6e6e9f2c3d45",
						body: "Internal note",
						deleted_at: null,
						created_at: "2026-05-03T11:18:00.000Z",
						updated_at: null,
					},
				],
				workspace_members: [
					{
						workspace_id: "ws-1",
						user_id: "b90aad30-69c4-4c83-9692-6e6e9f2c3d45",
						first_name: "Max",
						last_name: "Lenarciak",
						avatar_url: "https://example.com/max.png",
					},
				],
			}) as never,
			"ws-1",
			"conv-1",
		);

		expect(notes[0]).toMatchObject({
			author_name: "Max Lenarciak",
			author_avatar: "https://example.com/max.png",
		});
	});
});

// BORD-1105: the notes UI edits and deletes through
// /api/conversations/[id]/notes/[noteId]; the adapter must scope both
// mutations to the caller's workspace, conversation and authorship and report
// "not found" instead of throwing or touching someone else's note.
describe("conversation note mutations", () => {
	it("updates the author's note in the workspace", async () => {
		const db = seedDb();
		const note = await updateConversationNote(
			createFakeAdmin(db) as never,
			"ws-1",
			"note-1",
			"Edited note",
			{ conversationId: "conv-1", authorId: AUTHOR_ID },
		);

		expect(note).toMatchObject({
			id: "note-1",
			body: "Edited note",
			author_name: "Ada Operator",
		});
		expect(db.conversation_notes[0]?.body).toBe("Edited note");
	});

	it.each(
		OUT_OF_SCOPE,
	)("returns null and leaves the note unchanged for %s", async (_label, workspaceId, scope) => {
		const db = seedDb();
		const note = await updateConversationNote(
			createFakeAdmin(db) as never,
			workspaceId,
			"note-1",
			"Hijacked",
			scope,
		);

		expect(note).toBeNull();
		expect(db.conversation_notes[0]?.body).toBe("Original note");
	});

	it("soft-deletes the author's note and reports it", async () => {
		const db = seedDb();
		const deleted = await deleteConversationNote(
			createFakeAdmin(db) as never,
			"ws-1",
			"note-1",
			{ conversationId: "conv-1", authorId: AUTHOR_ID },
		);

		expect(deleted).toBe(true);
		expect(db.conversation_notes[0]?.deleted_at).toEqual(expect.any(String));
	});

	it.each(
		OUT_OF_SCOPE,
	)("returns false and keeps the note for %s", async (_label, workspaceId, scope) => {
		const db = seedDb();
		const deleted = await deleteConversationNote(
			createFakeAdmin(db) as never,
			workspaceId,
			"note-1",
			scope,
		);

		expect(deleted).toBe(false);
		expect(db.conversation_notes[0]?.deleted_at).toBeNull();
	});

	it("does not delete a note twice", async () => {
		const db = seedDb();
		const admin = createFakeAdmin(db) as never;
		const scope = { conversationId: "conv-1", authorId: AUTHOR_ID };

		expect(await deleteConversationNote(admin, "ws-1", "note-1", scope)).toBe(
			true,
		);
		expect(await deleteConversationNote(admin, "ws-1", "note-1", scope)).toBe(
			false,
		);
	});
});
