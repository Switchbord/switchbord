import { describe, expect, it } from "vitest";
import {
	closeConversationReview,
	requestConversationReview,
} from "./conversation-review";

type Row = Record<string, unknown>;
type FakeDb = {
	conversation_assignees: Row[];
	conversation_label_links: Row[];
	conversation_labels: Row[];
	conversation_notes: Row[];
	conversation_review_requests: Row[];
	conversations: Row[];
	workspace_members: Row[];
};

const createFakeAdmin = (initial: Partial<FakeDb>) => {
	const rows: FakeDb = {
		conversation_assignees: [],
		conversation_label_links: [],
		conversation_labels: [],
		conversation_notes: [],
		conversation_review_requests: [],
		conversations: [],
		workspace_members: [],
		...initial,
	};
	let nextId = 1;
	const makeId = () => `generated-${nextId++}`;

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private orderColumn: string | null = null;
		private orderAscending = true;

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		is(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		order(column: string, options?: { ascending?: boolean }) {
			this.orderColumn = column;
			this.orderAscending = options?.ascending !== false;
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			const valueSet = new Set(values);
			this.filters.push((row) => valueSet.has(row[column]));
			return this;
		}

		maybeSingle() {
			const result = this.execute();
			return Promise.resolve({ data: result[0] ?? null, error: null });
		}

		single() {
			const result = this.execute();
			return Promise.resolve({ data: result[0] ?? null, error: null });
		}

		insert(value: Row | Row[]) {
			const values = Array.isArray(value) ? value : [value];
			const inserted = values.map((row) => {
				const next = {
					id: row.id ?? makeId(),
					created_at: row.created_at ?? "2026-05-11T18:16:00.000Z",
					updated_at: row.updated_at ?? null,
					...row,
				};
				rows[this.table].push(next);
				return next;
			});
			return new MutationResult(inserted);
		}

		update(values: Row) {
			return new UpdateQuery(this, values);
		}

		upsert(value: Row | Row[], options?: { onConflict?: string }) {
			const values = Array.isArray(value) ? value : [value];
			const conflictColumns = options?.onConflict?.split(",") ?? [];
			const upserted = values.map((row) => {
				const existing = rows[this.table].find((candidate) =>
					conflictColumns.length > 0
						? conflictColumns.every(
								(column) => candidate[column.trim()] === row[column.trim()],
							)
						: candidate.id === row.id,
				);
				if (existing) {
					Object.assign(existing, row);
					return existing;
				}
				const next = {
					id: row.id ?? makeId(),
					created_at: row.created_at ?? "2026-05-11T18:16:00.000Z",
					...row,
				};
				rows[this.table].push(next);
				return next;
			});
			return new MutationResult(upserted);
		}

		execute() {
			let result = rows[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.orderColumn) {
				const column = this.orderColumn;
				result = [...result].sort(
					(a, b) =>
						String(a[column]).localeCompare(String(b[column])) *
						(this.orderAscending ? 1 : -1),
				);
			}
			return result;
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.execute(), error: null }).then(
				resolve,
			);
		}
	}

	class UpdateQuery {
		constructor(
			private readonly query: Query,
			private readonly values: Row,
		) {}

		eq(column: string, value: unknown) {
			this.query.eq(column, value);
			return this;
		}

		is(column: string, value: unknown) {
			this.query.is(column, value);
			return this;
		}

		select(_clause = "*") {
			return this;
		}

		single() {
			return Promise.resolve(this.executeSingle());
		}

		maybeSingle() {
			return Promise.resolve(this.executeSingle());
		}

		private executeRows() {
			const matches = this.query.execute();
			for (const row of matches) Object.assign(row, this.values);
			return matches;
		}

		private executeSingle() {
			const matches = this.executeRows();
			return { data: matches[0] ?? null, error: null };
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutations are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.executeRows(), error: null }).then(
				resolve,
			);
		}
	}

	class MutationResult {
		private rowsToReturn: Row[];

		constructor(rowsToReturn: Row[]) {
			this.rowsToReturn = rowsToReturn;
		}

		select(_clause = "*") {
			return this;
		}

		single() {
			return Promise.resolve({
				data: this.rowsToReturn[0] ?? null,
				error: null,
			});
		}

		maybeSingle() {
			return Promise.resolve({
				data: this.rowsToReturn[0] ?? null,
				error: null,
			});
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutations are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.rowsToReturn, error: null }).then(
				resolve,
			);
		}
	}

	return {
		rows,
		admin: {
			from(table: keyof FakeDb) {
				return new Query(table);
			},
		},
	};
};

describe("conversation review adapter", () => {
	it("opens a review request, creates/reuses the Review label, and links it to the conversation", async () => {
		const { admin, rows } = createFakeAdmin({
			conversations: [{ id: "conv-1", workspace_id: "ws-1" }],
		});

		const review = await requestConversationReview(
			admin as never,
			"ws-1",
			"conv-1",
			"operator-1",
		);

		expect(review).toMatchObject({
			workspace_id: "ws-1",
			conversation_id: "conv-1",
			assigned_by: "operator-1",
			closed_by: null,
			note_id: null,
		});
		expect(rows.conversation_labels).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				name: "Review",
				color: "#7c3aed",
			}),
		]);
		expect(rows.conversation_label_links).toEqual([
			expect.objectContaining({
				conversation_id: "conv-1",
				label_id: rows.conversation_labels[0].id,
			}),
		]);
	});

	it("closes only an assigned operator review, writes the note, and preserves the label link", async () => {
		const { admin, rows } = createFakeAdmin({
			conversation_label_links: [
				{ conversation_id: "conv-1", label_id: "review-label" },
			],
			conversation_labels: [
				{
					id: "review-label",
					workspace_id: "ws-1",
					name: "Review",
					color: "#7c3aed",
				},
			],
			conversation_review_requests: [
				{
					id: "review-1",
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					assigned_by: "operator-1",
					assigned_at: "2026-05-11T18:00:00.000Z",
					closed_by: null,
					closed_at: null,
					note_id: null,
				},
			],
			conversation_notes: [],
			conversations: [{ id: "conv-1", workspace_id: "ws-1" }],
		});

		const result = await closeConversationReview(
			admin as never,
			"ws-1",
			"conv-1",
			"operator-assigned",
			"Reviewed docs and pricing with the client.",
			["operator-assigned"],
		);

		expect(result.review.closed_by).toBe("operator-assigned");
		expect(result.note.body).toBe("Reviewed docs and pricing with the client.");
		expect(rows.conversation_review_requests[0]).toMatchObject({
			closed_by: "operator-assigned",
			note_id: result.note.id,
		});
		expect(rows.conversation_label_links).toHaveLength(1);
	});

	it("rejects close review when the current user is not assigned", async () => {
		const { admin } = createFakeAdmin({
			conversation_review_requests: [
				{
					id: "review-1",
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					assigned_by: "operator-1",
					assigned_at: "2026-05-11T18:00:00.000Z",
					closed_by: null,
					closed_at: null,
					note_id: null,
				},
			],
			conversations: [{ id: "conv-1", workspace_id: "ws-1" }],
		});

		await expect(
			closeConversationReview(
				admin as never,
				"ws-1",
				"conv-1",
				"operator-other",
				"Done",
				["operator-assigned"],
			),
		).rejects.toThrow("review closer must be assigned to conversation");
	});
});
