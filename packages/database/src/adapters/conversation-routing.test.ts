import { describe, expect, it } from "vitest";
import {
	assignConversation,
	autoAssignConversationIfUnassigned,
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
	private upsertRow: Row | null = null;
	private selected = "*";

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
		// Mimic Supabase `.is(column, null)` semantics on the fake DB. We treat
		// undefined and null identically because the fake rows omit columns
		// rather than persisting null.
		this.filters.push((row) => {
			const cell = row[column];
			if (value === null) return cell === null || cell === undefined;
			return cell === value;
		});
		return this;
	}

	update(patch: Row) {
		this.updatePatch = patch;
		return this;
	}

	upsert(row: Row) {
		this.upsertRow = row;
		return this.executeUpsert();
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

	private executeUpsert() {
		if (!this.upsertRow) return Promise.resolve({ data: null, error: null });
		this.db[this.table].push(this.upsertRow);
		return Promise.resolve({ data: this.upsertRow, error: null });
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
		// Cross-workspace attempt must not flip the assignee column.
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
