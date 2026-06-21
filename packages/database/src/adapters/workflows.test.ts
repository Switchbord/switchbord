import { describe, expect, it } from "vitest";
import {
	createDraftWorkflowDefinitionInSupabase,
	listWorkflowDefinitionsFromSupabase,
	mapWorkflowDefinitionRow,
} from "./workflows";

type Row = Record<string, unknown>;

type FakeDb = {
	workflow_definitions: Row[];
};

const createDb = (overrides: Partial<FakeDb> = {}): FakeDb => ({
	workflow_definitions: [],
	...overrides,
});

const createFakeAdmin = (db: FakeDb) => {
	let nextId = 1;

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private orderBy: { column: string; ascending: boolean } | null = null;
		private rangeBounds: { from: number; to: number } | null = null;
		private pendingInsert: Row | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		order(column: string, options?: { ascending?: boolean }) {
			this.orderBy = { column, ascending: options?.ascending !== false };
			return this;
		}

		range(from: number, to: number) {
			this.rangeBounds = { from, to };
			return this;
		}

		insert(row: Row) {
			this.pendingInsert = row;
			return this;
		}

		single() {
			if (this.pendingInsert) {
				const inserted = {
					id: `workflow-${nextId++}`,
					created_at: "2026-06-06T12:00:00.000Z",
					updated_at: "2026-06-06T12:00:00.000Z",
					published_at: null,
					...this.pendingInsert,
				};
				db[this.table].push(inserted);
				this.pendingInsert = null;
				return Promise.resolve({ data: inserted, error: null });
			}
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builder intentionally supports awaitable chains.
		then<TResult1 = { data: Row[]; error: null }, TResult2 = never>(
			onfulfilled?:
				| ((value: {
						data: Row[];
						error: null;
				  }) => TResult1 | PromiseLike<TResult1>)
				| null,
			onrejected?:
				| ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
				| null,
		): Promise<TResult1 | TResult2> {
			return Promise.resolve({ data: this.rows(), error: null }).then(
				onfulfilled,
				onrejected,
			);
		}

		private rows() {
			let rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.orderBy) {
				const { column, ascending } = this.orderBy;
				rows = [...rows].sort((left, right) => {
					const a = String(left[column] ?? "");
					const b = String(right[column] ?? "");
					return ascending ? a.localeCompare(b) : b.localeCompare(a);
				});
			}
			if (this.rangeBounds) {
				rows = rows.slice(this.rangeBounds.from, this.rangeBounds.to + 1);
			}
			return rows.map((row) => ({ ...row }));
		}
	}

	return {
		from(table: keyof FakeDb) {
			return new Query(table);
		},
	};
};

describe("workflows adapter", () => {
	it("maps workflow definition rows into domain summaries with safe action labels", () => {
		expect(
			mapWorkflowDefinitionRow({
				id: "workflow-1",
				workspace_id: "ws-1",
				name: "Receipt follow-up",
				description: null,
				status: "active",
				trigger_type: "webhook",
				trigger_config: { source: "receipt" },
				definition: {
					actions: [
						{ type: "send_template", label: "Send receipt" },
						{ type: "route_review" },
					],
				},
				created_by: "user-1",
				created_at: "2026-06-06T10:00:00.000Z",
				updated_at: "2026-06-06T11:00:00.000Z",
				published_at: "2026-06-06T11:30:00.000Z",
			}),
		).toEqual({
			id: "workflow-1",
			workspaceId: "ws-1",
			name: "Receipt follow-up",
			description: "",
			status: "active",
			triggerType: "webhook",
			triggerConfig: { source: "receipt" },
			definition: {
				actions: [
					{ type: "send_template", label: "Send receipt" },
					{ type: "route_review" },
				],
			},
			createdBy: "user-1",
			createdAt: "2026-06-06T10:00:00.000Z",
			updatedAt: "2026-06-06T11:00:00.000Z",
			publishedAt: "2026-06-06T11:30:00.000Z",
			actionSummary: {
				count: 2,
				labels: ["Send receipt", "route_review"],
			},
		});
	});

	it("lists workflow definitions only for the requested workspace in newest-first order", async () => {
		const db = createDb({
			workflow_definitions: [
				{
					id: "workflow-old",
					workspace_id: "ws-1",
					name: "Older workflow",
					description: "",
					status: "draft",
					trigger_type: "manual",
					trigger_config: {},
					definition: {},
					created_by: null,
					created_at: "2026-06-06T09:00:00.000Z",
					updated_at: "2026-06-06T09:00:00.000Z",
					published_at: null,
				},
				{
					id: "workflow-other-workspace",
					workspace_id: "ws-2",
					name: "Other workspace",
					description: "",
					status: "draft",
					trigger_type: "manual",
					trigger_config: {},
					definition: {},
					created_by: null,
					created_at: "2026-06-06T12:00:00.000Z",
					updated_at: "2026-06-06T12:00:00.000Z",
					published_at: null,
				},
				{
					id: "workflow-new",
					workspace_id: "ws-1",
					name: "Newer workflow",
					description: "",
					status: "active",
					trigger_type: "webhook",
					trigger_config: {},
					definition: {},
					created_by: "user-1",
					created_at: "2026-06-06T11:00:00.000Z",
					updated_at: "2026-06-06T11:00:00.000Z",
					published_at: "2026-06-06T11:00:00.000Z",
				},
			],
		});

		const workflows = await listWorkflowDefinitionsFromSupabase(
			createFakeAdmin(db) as never,
			{ workspaceId: "ws-1", limit: 10 },
		);

		expect(workflows.map((workflow) => workflow.id)).toEqual([
			"workflow-new",
			"workflow-old",
		]);
	});

	it("creates draft definitions with the server workspace and creator only", async () => {
		const db = createDb();

		const workflow = await createDraftWorkflowDefinitionInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				createdBy: "user-1",
				name: "  Receipt follow-up  ",
				description: "Send a utility template after receipt events.",
				triggerType: "webhook",
				triggerConfig: { source: "receipt" },
				definition: {
					actions: [{ type: "send_template", label: "Send receipt" }],
				},
			},
		);

		expect(workflow).toMatchObject({
			workspaceId: "ws-1",
			createdBy: "user-1",
			name: "Receipt follow-up",
			status: "draft",
			triggerType: "webhook",
			actionSummary: { count: 1, labels: ["Send receipt"] },
		});
		expect(db.workflow_definitions).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				created_by: "user-1",
				name: "Receipt follow-up",
				status: "draft",
				trigger_type: "webhook",
				trigger_config: { source: "receipt" },
				definition: {
					actions: [{ type: "send_template", label: "Send receipt" }],
				},
			}),
		]);
	});

	it("rejects invalid trigger types before writing", async () => {
		const db = createDb();

		await expect(
			createDraftWorkflowDefinitionInSupabase(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				createdBy: "user-1",
				name: "Bad trigger",
				// @ts-expect-error exercises runtime validation for API-sourced values.
				triggerType: "unsafe_event",
			}),
		).rejects.toThrow("workflow_definition_trigger_type_invalid");
		expect(db.workflow_definitions).toEqual([]);
	});

	it("includes call_missed trigger definitions in workspace listing", async () => {
		const db = createDb({
			workflow_definitions: [
				{
					id: "workflow-call-missed",
					workspace_id: "ws-1",
					name: "Missed call recovery",
					description: "",
					status: "active",
					trigger_type: "call_missed",
					trigger_config: {},
					definition: {},
					created_by: "user-1",
					created_at: "2026-06-20T11:00:00.000Z",
					updated_at: "2026-06-20T11:00:00.000Z",
					published_at: "2026-06-20T11:00:00.000Z",
				},
			],
		});

		const workflows = await listWorkflowDefinitionsFromSupabase(
			createFakeAdmin(db) as never,
			{ workspaceId: "ws-1", limit: 10 },
		);

		expect(workflows[0]).toMatchObject({
			id: "workflow-call-missed",
			triggerType: "call_missed",
		});
	});
});
