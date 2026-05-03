import { describe, expect, it } from "vitest";
import { getConversationNotes } from "./conversation-notes";

type Row = Record<string, unknown>;
type FakeDb = {
	conversation_notes: Row[];
	workspace_members: Row[];
};

const createQuery = (db: FakeDb, table: keyof FakeDb) => {
	const filters: Array<(row: Row) => boolean> = [];
	const nullColumns = new Set<string>();
	const inFilters: Array<{ column: string; values: readonly unknown[] }> = [];
	let orderColumn: string | null = null;
	let ascending = true;

	const execute = () => {
		let rows = [...db[table]];
		for (const filter of filters) rows = rows.filter(filter);
		for (const column of nullColumns) {
			rows = rows.filter((row) => row[column] === null);
		}
		for (const filter of inFilters) {
			rows = rows.filter((row) => filter.values.includes(row[filter.column]));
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

	return {
		select(_clause = "*") {
			return this;
		},
		eq(column: string, value: unknown) {
			filters.push((row) => row[column] === value);
			return this;
		},
		is(column: string, value: unknown) {
			if (value === null) {
				nullColumns.add(column);
			}
			return this;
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
	};
};

const createFakeAdmin = (db: FakeDb) => ({
	from(table: keyof FakeDb) {
		return createQuery(db, table);
	},
});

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
