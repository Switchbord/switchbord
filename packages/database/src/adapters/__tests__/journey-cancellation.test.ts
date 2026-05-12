import type { JourneyGraph } from "@repo/domain";
import { describe, expect, it } from "vitest";
import { startJourneyRun } from "../journey-engine";

type Row = Record<string, unknown>;
type Db = Record<string, Row[]>;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

class Query {
	private filters: Array<{ column: string; value: unknown }> = [];
	private selected = "*";

	constructor(
		private readonly table: string,
		private readonly db: Db,
	) {}

	select(columns = "*") {
		this.selected = columns;
		return this;
	}
	eq(column: string, value: unknown) {
		this.filters.push({ column, value });
		return this;
	}
	order() {
		return this;
	}
	limit() {
		return this;
	}
	insert(row: Row) {
		const next = {
			id: row.id ?? `${this.table}-${this.db[this.table].length + 1}`,
			...clone(row),
		};
		this.db[this.table].push(next);
		return {
			select: () => ({
				single: () => Promise.resolve({ data: clone(next), error: null }),
			}),
		};
	}
	update(patch: Row) {
		const apply = () => {
			const rows = this.rows();
			for (const row of rows) Object.assign(row, clone(patch));
			return { data: rows.map((row) => this.project(row)), error: null };
		};
		const builder = {
			eq: (column: string, value: unknown) => {
				this.eq(column, value);
				return builder;
			},
			// biome-ignore lint/suspicious/noThenProperty: fake Supabase update builders are awaitable in adapter tests.
			then: (resolve: (value: { data: Row[]; error: null }) => unknown) =>
				Promise.resolve(apply()).then(resolve),
		};
		return builder;
	}
	maybeSingle() {
		return Promise.resolve({
			data: this.project(this.rows()[0] ?? null),
			error: null,
		});
	}
	private rows() {
		return (this.db[this.table] ?? []).filter((row) =>
			this.filters.every((filter) => row[filter.column] === filter.value),
		);
	}
	private project(row: Row | null) {
		if (!row) return null;
		if (this.selected === "*" || this.selected.trim() === "") return clone(row);
		const out: Row = {};
		for (const raw of this.selected.split(",")) {
			const column = raw.trim();
			if (column && column in row) out[column] = row[column];
		}
		return out;
	}
}

const buildAdmin = (initial: Partial<Db>) => {
	const db: Db = {
		channels: [],
		contacts: [],
		conversations: [],
		journey_runs: [],
		journey_run_waits: [],
		journey_versions: [],
		messages: [],
		outbox_jobs: [],
		whatsapp_flows: [],
		...clone(initial),
	};
	return { db, admin: { from: (table: string) => new Query(table, db) } };
};

describe("journey cancellation guard", () => {
	it("aborts before appending outbound messages when cancelled mid-run", async () => {
		let checks = 0;
		const graph: JourneyGraph = {
			nodes: [
				{
					id: "trigger",
					type: "trigger",
					position: { x: 0, y: 0 },
					data: {
						type: "trigger",
						label: "Trigger",
						config: { event: "webhook" },
					},
				},
				{
					id: "send_text",
					type: "send_text",
					position: { x: 0, y: 100 },
					data: { type: "send_text", label: "Send", config: { body: "ciao" } },
				},
			],
			edges: [{ id: "e1", source: "trigger", target: "send_text" }],
		};
		const { admin, db } = buildAdmin({
			channels: [{ id: "channel-1", workspace_id: "workspace-1" }],
			contacts: [{ id: "contact-1", workspace_id: "workspace-1" }],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					service_window_state: "open",
					service_window_closes_at: "2099-01-01T00:00:00.000Z",
					last_message_at: "2026-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [{ journey_id: "journey-1", version_number: 1, graph }],
		});

		const result = await startJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyId: "journey-1",
			contactId: "contact-1",
			channelId: "channel-1",
			triggerContext: {},
			isCancelled: async () => {
				checks += 1;
				return checks >= 2;
			},
		});

		expect(result.status).toBe("cancelled");
		expect(db.messages).toHaveLength(0);
		expect(db.journey_runs[0]).toMatchObject({ status: "cancelled" });
	});
});
