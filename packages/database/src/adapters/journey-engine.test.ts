import type { JourneyGraph } from "@repo/domain";
import { describe, expect, it } from "vitest";
import { resumeJourneyRun, startJourneyRun } from "./journey-engine";

type TableName =
	| "contacts"
	| "journey_run_waits"
	| "journey_runs"
	| "journey_versions";

type DbState = {
	contacts: Array<Record<string, unknown>>;
	journey_run_waits: Array<Record<string, unknown>>;
	journey_runs: Array<Record<string, unknown>>;
	journey_versions: Array<Record<string, unknown>>;
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const matchesFilters = (
	row: Record<string, unknown>,
	filters: Array<{
		op: "eq" | "gt";
		column: string;
		value: unknown;
	}>,
) =>
	filters.every((filter) => {
		const actual = row[filter.column];
		if (filter.op === "eq") return actual === filter.value;
		return String(actual ?? "") > String(filter.value ?? "");
	});

class QueryBuilder {
	private filters: Array<{ op: "eq" | "gt"; column: string; value: unknown }> =
		[];
	private selected = "*";
	private limitCount: number | null = null;
	private orderColumn: string | null = null;
	private orderAscending = true;

	constructor(
		private readonly table: TableName,
		private readonly rows: Array<Record<string, unknown>>,
	) {}

	select(columns = "*") {
		this.selected = columns;
		return this;
	}

	eq(column: string, value: unknown) {
		this.filters.push({ op: "eq", column, value });
		return this;
	}

	gt(column: string, value: unknown) {
		this.filters.push({ op: "gt", column, value });
		return this;
	}

	order(column: string, options: { ascending?: boolean } = {}) {
		this.orderColumn = column;
		this.orderAscending = options.ascending ?? true;
		return this;
	}

	limit(count: number) {
		this.limitCount = count;
		return this;
	}

	insert(row: Record<string, unknown>) {
		const next = {
			id: row.id ?? `${this.table}-${this.rows.length + 1}`,
			...clone(row),
		};
		this.rows.push(next);
		return {
			select: (_columns = "*") => ({
				single: () => Promise.resolve({ data: clone(next), error: null }),
			}),
			operation: Promise.resolve({ data: null, error: null }),
		};
	}

	update(patch: Record<string, unknown>) {
		const apply = () => {
			for (const row of this.rows) {
				if (matchesFilters(row, this.filters)) {
					Object.assign(row, clone(patch));
				}
			}
			return { data: null, error: null };
		};
		return {
			eq: (column: string, value: unknown) => {
				this.eq(column, value);
				return this.update(patch);
			},
			operation: Promise.resolve(apply()),
		};
	}

	delete() {
		const apply = () => {
			for (let index = this.rows.length - 1; index >= 0; index--) {
				if (matchesFilters(this.rows[index], this.filters)) {
					this.rows.splice(index, 1);
				}
			}
			return { data: null, error: null };
		};
		const builder = {
			eq: (column: string, value: unknown) => {
				this.eq(column, value);
				return builder;
			},
			// biome-ignore lint/suspicious/noThenProperty: fake Supabase delete builders are awaitable in adapter tests.
			then: (resolve: (value: { data: null; error: null }) => unknown) =>
				Promise.resolve(apply()).then(resolve),
		};
		return builder;
	}

	maybeSingle() {
		return Promise.resolve({ data: this.resultRows()[0] ?? null, error: null });
	}

	single() {
		return Promise.resolve({ data: this.resultRows()[0] ?? null, error: null });
	}

	private resultRows() {
		let result = this.rows.filter((row) => matchesFilters(row, this.filters));
		if (this.orderColumn) {
			const orderColumn = this.orderColumn;
			const direction = this.orderAscending ? 1 : -1;
			result = [...result].sort((a, b) => {
				const left = a[orderColumn];
				const right = b[orderColumn];
				if (left === right) return 0;
				return String(left ?? "") > String(right ?? "")
					? direction
					: -direction;
			});
		}
		if (this.limitCount !== null) result = result.slice(0, this.limitCount);
		return clone(result.map((row) => this.project(row)));
	}

	private project(row: Record<string, unknown>) {
		if (this.selected === "*" || this.selected.trim() === "") return row;
		const projected: Record<string, unknown> = {};
		for (const rawColumn of this.selected.split(",")) {
			const column = rawColumn.trim();
			if (column && column in row) projected[column] = row[column];
		}
		return projected;
	}
}

const buildAdmin = (initial: Partial<DbState>) => {
	const state: DbState = {
		contacts: [],
		journey_run_waits: [],
		journey_runs: [],
		journey_versions: [],
		...clone(initial),
	};
	return {
		state,
		admin: {
			from(table: TableName) {
				return new QueryBuilder(table, state[table]);
			},
		},
	};
};

const graphWithButtonRoutes = (): JourneyGraph => ({
	nodes: [
		{
			id: "trigger",
			type: "trigger",
			position: { x: 0, y: 0 },
			data: {
				type: "trigger",
				label: "Trigger",
				config: { event: "contact.created" },
			},
		},
		{
			id: "wait_choice",
			type: "wait_for_reply",
			position: { x: 0, y: 100 },
			data: {
				type: "wait_for_reply",
				label: "Wait for choice",
				config: {
					expectedType: "button",
					timeoutHours: 24,
					buttonRoutes: {
						YES: "accepted",
						NO: "declined",
					},
				},
			},
		},
		{
			id: "accepted_tag",
			type: "tag",
			position: { x: 200, y: 200 },
			data: {
				type: "tag",
				label: "Accepted",
				config: { op: "add", tags: ["accepted"] },
			},
		},
		{
			id: "declined_tag",
			type: "tag",
			position: { x: -200, y: 200 },
			data: {
				type: "tag",
				label: "Declined",
				config: { op: "add", tags: ["declined"] },
			},
		},
		{
			id: "fallback_tag",
			type: "tag",
			position: { x: 0, y: 200 },
			data: {
				type: "tag",
				label: "Fallback",
				config: { op: "add", tags: ["fallback"] },
			},
		},
	],
	edges: [
		{ id: "e1", source: "trigger", target: "wait_choice" },
		{ id: "e2", source: "wait_choice", target: "fallback_tag" },
		{
			id: "e3",
			source: "wait_choice",
			target: "accepted_tag",
			label: "accepted",
		},
		{
			id: "e4",
			source: "wait_choice",
			target: "declined_tag",
			label: "declined",
		},
	],
});

describe("journey wait resume", () => {
	it("starts contact.created journeys and stores active wait rows", async () => {
		const { admin, state } = buildAdmin({
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: graphWithButtonRoutes(),
				},
			],
		});

		const result = await startJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyId: "journey-1",
			contactId: "contact-1",
			channelId: "channel-1",
			triggerContext: { source: "contact.created" },
		});

		expect(result.status).toBe("waiting");
		expect(state.journey_run_waits).toHaveLength(1);
		expect(state.journey_run_waits[0]).toMatchObject({
			journey_run_id: result.runId,
			contact_id: "contact-1",
			wait_node_id: "wait_choice",
			resume_node_id: "fallback_tag",
			expected_type: "button",
		});
	});

	it("resumes from a wait snapshot when the wait row has already been claimed", async () => {
		const { admin, state } = buildAdmin({
			contacts: [{ id: "contact-1", workspace_id: "workspace-1", tags: [] }],
			journey_runs: [
				{
					id: "run-1",
					workspace_id: "workspace-1",
					journey_id: "journey-1",
					contact_id: "contact-1",
					channel_id: "channel-1",
					status: "waiting",
					current_node_id: "wait_choice",
					context: { existing: true },
				},
			],
			journey_run_waits: [],
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: graphWithButtonRoutes(),
				},
			],
		});

		const result = await resumeJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyRunWaitId: "wait-1",
			wait: {
				id: "wait-1",
				journey_run_id: "run-1",
				contact_id: "contact-1",
				channel_id: "channel-1",
				wait_node_id: "wait_choice",
				resume_node_id: "fallback_tag",
				expected_type: "button",
				expires_at: "2099-01-01T00:00:00.000Z",
			},
			inboundPayload: {
				buttonId: "YES",
				text: "Yes please",
				replyType: "flow",
				flowToken: "opaque-token",
				flowResponse: { interest: "call_me" },
				messageId: "message-1",
				campaignId: "campaign-1",
				campaignRecipientId: "recipient-1",
			},
		});

		expect(result.status).toBe("completed");
		expect(state.contacts[0].tags).toEqual(["accepted"]);
		expect(state.journey_runs[0]).toMatchObject({
			status: "completed",
			current_node_id: "accepted_tag",
		});
		expect(state.journey_runs[0].context).toMatchObject({
			existing: true,
			buttonId: "YES",
			replyText: "Yes please",
			replyType: "flow",
			flowToken: "opaque-token",
			flowResponse: { interest: "call_me" },
			inboundMessageId: "message-1",
			campaignId: "campaign-1",
			campaignRecipientId: "recipient-1",
		});
	});

	it("ignores stale wait snapshots after a run already left the wait node", async () => {
		const { admin, state } = buildAdmin({
			contacts: [{ id: "contact-1", workspace_id: "workspace-1", tags: [] }],
			journey_runs: [
				{
					id: "run-1",
					workspace_id: "workspace-1",
					journey_id: "journey-1",
					contact_id: "contact-1",
					channel_id: "channel-1",
					status: "completed",
					current_node_id: "accepted_tag",
					context: { buttonId: "YES" },
				},
			],
			journey_run_waits: [],
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: graphWithButtonRoutes(),
				},
			],
		});

		const result = await resumeJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyRunWaitId: "wait-1",
			wait: {
				id: "wait-1",
				journey_run_id: "run-1",
				contact_id: "contact-1",
				channel_id: "channel-1",
				wait_node_id: "wait_choice",
				resume_node_id: "fallback_tag",
				expected_type: "button",
				expires_at: "2099-01-01T00:00:00.000Z",
			},
			inboundPayload: { buttonId: "YES", messageId: "message-duplicate" },
		});

		expect(result.status).toBe("completed");
		expect(state.contacts[0].tags).toEqual([]);
		expect(state.journey_runs[0].context).toEqual({ buttonId: "YES" });
	});

	it("falls back to resume_node_id when buttonRoutes has no matching button", async () => {
		const { admin, state } = buildAdmin({
			contacts: [{ id: "contact-1", workspace_id: "workspace-1", tags: [] }],
			journey_runs: [
				{
					id: "run-1",
					workspace_id: "workspace-1",
					journey_id: "journey-1",
					contact_id: "contact-1",
					channel_id: "channel-1",
					status: "waiting",
					current_node_id: "wait_choice",
					context: {},
				},
			],
			journey_run_waits: [
				{
					id: "wait-1",
					journey_run_id: "run-1",
					contact_id: "contact-1",
					channel_id: "channel-1",
					wait_node_id: "wait_choice",
					resume_node_id: "fallback_tag",
					expected_type: "button",
					expires_at: "2099-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: graphWithButtonRoutes(),
				},
			],
		});

		const result = await resumeJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyRunWaitId: "wait-1",
			inboundPayload: { buttonId: "UNKNOWN", messageId: "message-1" },
		});

		expect(result.status).toBe("completed");
		expect(state.contacts[0].tags).toEqual(["fallback"]);
	});
});
