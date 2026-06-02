import { describe, expect, it } from "vitest";
import {
	buildConversationTagsFromLabels,
	filterConversationIdsByAssignees,
	filterConversationIdsByLabels,
} from "./conversations";

type Row = Record<string, unknown>;

type FakeDb = {
	conversation_assignees: Row[];
	conversation_label_links: Row[];
	conversation_labels: Row[];
	conversations: Row[];
};

const createFakeAdmin = (db: Partial<FakeDb>) => {
	const rows: FakeDb = {
		conversation_assignees: [],
		conversation_label_links: [],
		conversation_labels: [],
		conversations: [],
		...db,
	};
	class Query {
		private filters: Array<(row: Row) => boolean> = [];

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			const valueSet = new Set(values);
			this.filters.push((row) => valueSet.has(row[column]));
			return this;
		}

		order(_column: string, _options: { ascending?: boolean } = {}) {
			return this;
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({
				data: rows[this.table].filter((row) =>
					this.filters.every((filter) => filter(row)),
				),
				error: null,
			}).then(resolve);
		}
	}

	return {
		from(table: keyof FakeDb) {
			return new Query(table);
		},
	};
};

describe("conversation label hydration", () => {
	it("maps normalized conversation labels to stable domain tags", () => {
		expect(
			buildConversationTagsFromLabels("conv-1", [
				{
					id: "label-urgent",
					workspace_id: "ws-1",
					name: "Urgent",
					color: "#dc2626",
					created_at: "2026-05-02T10:00:00.000Z",
				},
			]),
		).toEqual([
			{
				id: "label-urgent",
				label: "Urgent",
				tone: "neutral",
			},
		]);
	});

	it("returns no conversations when any requested label name is missing", async () => {
		const admin = createFakeAdmin({
			conversation_labels: [
				{ id: "label-a", workspace_id: "ws-1", name: "Urgent" },
			],
			conversation_label_links: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					label_id: "label-a",
				},
			],
			conversations: [{ id: "conv-1", workspace_id: "ws-1" }],
		});

		await expect(
			filterConversationIdsByLabels(admin as never, "ws-1", {
				labelNames: ["Urgent", "Missing"],
			}),
		).resolves.toEqual([]);
	});

	it("intersects label filters and scopes names by workspace", async () => {
		const admin = createFakeAdmin({
			conversation_labels: [
				{ id: "label-a", workspace_id: "ws-1", name: "Urgent" },
				{ id: "label-b", workspace_id: "ws-1", name: "Follow up" },
				{ id: "label-other", workspace_id: "ws-2", name: "Urgent" },
			],
			conversation_label_links: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					label_id: "label-a",
				},
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					label_id: "label-b",
				},
				{
					workspace_id: "ws-1",
					conversation_id: "conv-2",
					label_id: "label-a",
				},
				{
					workspace_id: "ws-2",
					conversation_id: "conv-3",
					label_id: "label-a",
				},
			],
			conversations: [
				{ id: "conv-1", workspace_id: "ws-1" },
				{ id: "conv-2", workspace_id: "ws-1" },
				{ id: "conv-3", workspace_id: "ws-2" },
			],
		});

		await expect(
			filterConversationIdsByLabels(admin as never, "ws-1", {
				labelNames: ["Urgent", "Follow up"],
			}),
		).resolves.toEqual(["conv-1"]);

		await expect(
			filterConversationIdsByLabels(admin as never, "ws-1", {
				labelIds: ["label-a"],
			}),
		).resolves.toEqual(["conv-1", "conv-2"]);
	});

	it("finds conversations assigned through additive or legacy assignee fields", async () => {
		const admin = createFakeAdmin({
			conversation_assignees: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-additive",
					user_id: "operator-1",
				},
				{
					workspace_id: "ws-2",
					conversation_id: "conv-other-workspace",
					user_id: "operator-1",
				},
			],
			conversations: [
				{
					id: "conv-legacy",
					workspace_id: "ws-1",
					assignee_user_id: "operator-1",
				},
				{
					id: "conv-unmatched",
					workspace_id: "ws-1",
					assignee_user_id: "operator-2",
				},
			],
		});

		await expect(
			filterConversationIdsByAssignees(admin as never, "ws-1", ["operator-1"]),
		).resolves.toEqual(["conv-additive", "conv-legacy"]);
	});

	it("finds conversations assigned through additive or legacy assignee fields", async () => {
		const admin = createFakeAdmin({
			conversation_assignees: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-additive",
					user_id: "operator-1",
				},
				{
					workspace_id: "ws-2",
					conversation_id: "conv-other-workspace",
					user_id: "operator-1",
				},
			],
			conversations: [
				{
					id: "conv-legacy",
					workspace_id: "ws-1",
					assignee_user_id: "operator-1",
				},
				{
					id: "conv-unmatched",
					workspace_id: "ws-1",
					assignee_user_id: "operator-2",
				},
			],
		});

		await expect(
			filterConversationIdsByAssignees(admin as never, "ws-1", ["operator-1"]),
		).resolves.toEqual(["conv-additive", "conv-legacy"]);
	});
});
