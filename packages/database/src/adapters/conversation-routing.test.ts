import { describe, expect, it } from "vitest";
import {
	assignConversation,
	autoAssignConversationIfUnassigned,
	removeConversationAssignee,
	unassignConversation,
} from "./conversation-routing";

type Row = Record<string, unknown>;
type FakeDb = {
	conversations: Row[];
	conversation_assignees: Row[];
	workspace_members: Row[];
};

const createFakeAdmin = (db: FakeDb) => ({
	from(table: keyof FakeDb) {
		return new Query(db, table);
	},
});

class Query {
	private filters: Array<(row: Row) => boolean> = [];
	private updatePatch: Row | null = null;
	private selected = "*";
	private orderBy: { column: string; ascending: boolean } | null = null;
	private isDeleteQuery = false;

	constructor(
		private readonly db: FakeDb,
		private readonly table: keyof FakeDb,
	) {}

	select(value = "*") {
		this.selected = value;
		return this;
	}

	eq(column: string, value: unknown) {
		this.filters.push((row) => row[column] === value);
		return this;
	}

	is(column: string, value: unknown) {
		this.filters.push((row) => {
			const cell = row[column];
			if (value === null) return cell === null || cell === undefined;
			return cell === value;
		});
		return this;
	}

	order(column: string, options?: { ascending?: boolean }) {
		this.orderBy = {
			column,
			ascending: options?.ascending ?? true,
		};
		return this.executeSelectMany();
	}

	update(patch: Row) {
		this.updatePatch = patch;
		return this;
	}

	upsert(row: Row) {
		const existingIndex = this.db[this.table].findIndex((candidate) =>
			["workspace_id", "conversation_id", "user_id"].every(
				(key) => candidate[key] === row[key],
			),
		);
		if (existingIndex >= 0) {
			this.db[this.table][existingIndex] = {
				...this.db[this.table][existingIndex],
				...row,
			};
			return Promise.resolve({
				data: this.db[this.table][existingIndex],
				error: null,
			});
		}
		this.db[this.table].push(row);
		return Promise.resolve({ data: row, error: null });
	}

	delete() {
		this.isDeleteQuery = true;
		return this;
	}

	// Required so `await query.delete().eq(...).eq(...)` behaves like Supabase.
	// biome-ignore lint/suspicious/noThenProperty: test double intentionally mimics thenable query builders
	then(
		onFulfilled?: (value: { data: null; error: null }) => unknown,
		onRejected?: (reason: unknown) => unknown,
	) {
		if (!this.isDeleteQuery) {
			return Promise.resolve({ data: null, error: null }).then(
				onFulfilled as never,
				onRejected as never,
			);
		}
		return this.executeDelete().then(onFulfilled as never, onRejected as never);
	}

	maybeSingle() {
		if (this.updatePatch) {
			const row = this.db[this.table].find((candidate) =>
				this.filters.every((filter) => filter(candidate)),
			);
			if (!row) return Promise.resolve({ data: null, error: null });
			Object.assign(row, this.updatePatch);
			return Promise.resolve({
				data: selectRow(row, this.selected),
				error: null,
			});
		}
		const row = this.db[this.table].find((candidate) =>
			this.filters.every((filter) => filter(candidate)),
		);
		return Promise.resolve({
			data: row ? selectRow(row, this.selected) : null,
			error: null,
		});
	}

	private executeSelectMany() {
		let rows = this.db[this.table].filter((candidate) =>
			this.filters.every((filter) => filter(candidate)),
		);
		if (this.orderBy) {
			const { column, ascending } = this.orderBy;
			rows = [...rows].sort((left, right) => {
				const leftValue = left[column];
				const rightValue = right[column];
				if (leftValue === rightValue) return 0;
				if (leftValue === undefined || leftValue === null)
					return ascending ? 1 : -1;
				if (rightValue === undefined || rightValue === null)
					return ascending ? -1 : 1;
				return ascending
					? String(leftValue).localeCompare(String(rightValue))
					: String(rightValue).localeCompare(String(leftValue));
			});
		}
		return Promise.resolve({
			data: rows.map((row) => selectRow(row, this.selected)),
			error: null,
		});
	}

	private executeDelete() {
		this.db[this.table] = this.db[this.table].filter(
			(candidate) => !this.filters.every((filter) => filter(candidate)),
		);
		return Promise.resolve({ data: null, error: null });
	}
}

const selectRow = (row: Row, selected: string) => {
	if (selected === "*") return { ...row };
	return Object.fromEntries(
		selected
			.split(",")
			.map((column) => column.trim())
			.filter(Boolean)
			.map((column) => [column, row[column]]),
	);
};

describe("assignConversation", () => {
	it("rejects assignment to a user who is not an active member of the workspace", async () => {
		const db: FakeDb = {
			conversations: [
				{ id: "conv-1", workspace_id: "ws-1", assignee_user_id: null },
			],
			conversation_assignees: [],
			workspace_members: [
				{ workspace_id: "ws-1", user_id: "operator-active" },
				{ workspace_id: "ws-2", user_id: "operator-other" },
			],
		};

		await expect(
			assignConversation(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				operatorId: "operator-other",
			}),
		).rejects.toThrow(/operator_not_workspace_member/);
		await expect(
			assignConversation(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				operatorId: "operator-missing",
			}),
		).rejects.toThrow(/operator_not_workspace_member/);
		expect(db.conversations[0]?.assignee_user_id).toBeNull();
		expect(db.conversation_assignees).toEqual([]);
	});

	it("assigns only when the target operator is an active workspace member", async () => {
		const db: FakeDb = {
			conversations: [
				{ id: "conv-1", workspace_id: "ws-1", assignee_user_id: null },
			],
			conversation_assignees: [],
			workspace_members: [{ workspace_id: "ws-1", user_id: "operator-active" }],
		};

		await assignConversation(createFakeAdmin(db) as never, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			operatorId: "operator-active",
		});

		expect(db.conversations[0]?.assignee_user_id).toBe("operator-active");
		expect(db.conversation_assignees).toMatchObject([
			{
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				user_id: "operator-active",
			},
		]);
	});
});

describe("unassignConversation", () => {
	it("clears both legacy and additive assignment rows", async () => {
		const db: FakeDb = {
			conversations: [
				{ id: "conv-1", workspace_id: "ws-1", assignee_user_id: "operator-a" },
			],
			conversation_assignees: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					user_id: "operator-a",
					assigned_at: "2026-05-01T00:00:00.000Z",
				},
			],
			workspace_members: [],
		};

		await unassignConversation(createFakeAdmin(db) as never, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
		});

		expect(db.conversations[0]?.assignee_user_id).toBeNull();
		expect(db.conversation_assignees).toEqual([]);
	});
});

describe("removeConversationAssignee", () => {
	it("removes only the targeted additive assignee and keeps current legacy assignee when still present", async () => {
		const db: FakeDb = {
			conversations: [
				{ id: "conv-1", workspace_id: "ws-1", assignee_user_id: "operator-a" },
			],
			conversation_assignees: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					user_id: "operator-a",
					assigned_at: "2026-05-01T00:00:00.000Z",
				},
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					user_id: "operator-b",
					assigned_at: "2026-05-02T00:00:00.000Z",
				},
			],
			workspace_members: [],
		};

		await removeConversationAssignee(createFakeAdmin(db) as never, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			operatorId: "operator-b",
		});

		expect(db.conversation_assignees).toMatchObject([
			{
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				user_id: "operator-a",
			},
		]);
		expect(db.conversations[0]?.assignee_user_id).toBe("operator-a");
	});

	it("promotes latest remaining assignee when removing current legacy assignee", async () => {
		const db: FakeDb = {
			conversations: [
				{ id: "conv-1", workspace_id: "ws-1", assignee_user_id: "operator-a" },
			],
			conversation_assignees: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					user_id: "operator-a",
					assigned_at: "2026-05-01T00:00:00.000Z",
				},
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					user_id: "operator-b",
					assigned_at: "2026-05-03T00:00:00.000Z",
				},
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					user_id: "operator-c",
					assigned_at: "2026-05-02T00:00:00.000Z",
				},
			],
			workspace_members: [],
		};

		await removeConversationAssignee(createFakeAdmin(db) as never, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			operatorId: "operator-a",
		});

		expect(db.conversation_assignees).toMatchObject([
			{
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				user_id: "operator-b",
			},
			{
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				user_id: "operator-c",
			},
		]);
		expect(db.conversations[0]?.assignee_user_id).toBe("operator-b");
	});

	it("falls back to null legacy assignee when no additive rows remain", async () => {
		const db: FakeDb = {
			conversations: [
				{ id: "conv-1", workspace_id: "ws-1", assignee_user_id: "operator-a" },
			],
			conversation_assignees: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					user_id: "operator-a",
					assigned_at: "2026-05-01T00:00:00.000Z",
				},
			],
			workspace_members: [],
		};

		await removeConversationAssignee(createFakeAdmin(db) as never, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			operatorId: "operator-a",
		});

		expect(db.conversation_assignees).toEqual([]);
		expect(db.conversations[0]?.assignee_user_id).toBeNull();
	});
});

describe("autoAssignConversationIfUnassigned", () => {
	it("rejects auto-assignment to a user who is not a workspace member", async () => {
		const db: FakeDb = {
			conversations: [
				{ id: "conv-1", workspace_id: "ws-1", assignee_user_id: null },
			],
			conversation_assignees: [],
			workspace_members: [
				{ workspace_id: "ws-1", user_id: "operator-active" },
				{ workspace_id: "ws-2", user_id: "operator-other" },
			],
		};

		await expect(
			autoAssignConversationIfUnassigned(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				conversationId: "conv-1",
				operatorId: "operator-other",
			}),
		).rejects.toThrow(/operator_not_workspace_member/);
		expect(db.conversations[0]?.assignee_user_id).toBeNull();
		expect(db.conversation_assignees).toEqual([]);
	});

	it("auto-assigns when the target operator is a workspace member and the conversation is unassigned", async () => {
		const db: FakeDb = {
			conversations: [
				{ id: "conv-1", workspace_id: "ws-1", assignee_user_id: null },
			],
			conversation_assignees: [],
			workspace_members: [{ workspace_id: "ws-1", user_id: "operator-active" }],
		};

		const assigned = await autoAssignConversationIfUnassigned(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				conversationId: "conv-1",
				operatorId: "operator-active",
			},
		);

		expect(assigned).toBe(true);
		expect(db.conversations[0]?.assignee_user_id).toBe("operator-active");
		expect(db.conversation_assignees).toMatchObject([
			{
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				user_id: "operator-active",
			},
		]);
	});
});
