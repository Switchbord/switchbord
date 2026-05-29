import type { JourneyGraph } from "@repo/domain";
import { describe, expect, it, vi } from "vitest";
import { resumeJourneyRun, startJourneyRun } from "./journey-engine";

type TableName =
	| "audit_logs"
	| "channels"
	| "conversations"
	| "contacts"
	| "journey_run_waits"
	| "journey_runs"
	| "journey_versions"
	| "messages"
	| "outbox_jobs"
	| "whatsapp_flows";

type DbState = {
	audit_logs: Array<Record<string, unknown>>;
	channels: Array<Record<string, unknown>>;
	conversations: Array<Record<string, unknown>>;
	contacts: Array<Record<string, unknown>>;
	journey_run_waits: Array<Record<string, unknown>>;
	journey_runs: Array<Record<string, unknown>>;
	journey_versions: Array<Record<string, unknown>>;
	messages: Array<Record<string, unknown>>;
	outbox_jobs: Array<Record<string, unknown>>;
	whatsapp_flows: Array<Record<string, unknown>>;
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
	private orClauses: Array<Array<{ column: string; value: unknown }>> = [];
	private hasSelected = false;

	constructor(
		private readonly table: TableName,
		private readonly rows: Array<Record<string, unknown>>,
	) {}

	select(columns = "*") {
		this.selected = columns;
		this.hasSelected = true;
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

	or(expression: string) {
		this.orClauses.push(
			expression.split(",").flatMap((part) => {
				const [column, op, ...rest] = part.split(".");
				if (!column || op !== "eq" || rest.length === 0) return [];
				return [{ column, value: rest.join(".") }];
			}),
		);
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
				// biome-ignore lint/suspicious/noThenProperty: Supabase queries are thenable and tests emulate that surface.
				then: (
					resolve: (value: {
						data: Array<Record<string, unknown>>;
						error: null;
					}) => unknown,
				) =>
					Promise.resolve({ data: [clone(next)], error: null }).then(resolve),
			}),
			operation: Promise.resolve({ data: null, error: null }),
		};
	}

	upsert(
		row: Record<string, unknown>,
		_options?: { onConflict?: string; ignoreDuplicates?: boolean },
	) {
		// Fake adapter does not simulate unique-constraint conflicts; treat
		// upsert as insert so queueOutboxJob (which now uses upsert + ON
		// CONFLICT DO NOTHING in real Postgres) keeps producing the same
		// outbox_jobs rows in tests.
		return this.insert(row);
	}

	update(patch: Record<string, unknown>) {
		const apply = () => {
			const updated: Array<Record<string, unknown>> = [];
			for (const row of this.rows) {
				if (matchesFilters(row, this.filters)) {
					Object.assign(row, clone(patch));
					updated.push(row);
				}
			}
			return {
				data: clone(updated.map((row) => this.project(row))),
				error: null,
			};
		};
		const result = {
			eq: (column: string, value: unknown) => {
				this.eq(column, value);
				return result;
			},
			select: (columns = "*") => {
				this.selected = columns;
				this.hasSelected = true;
				return result;
			},
			single: () =>
				Promise.resolve(apply()).then((value) => ({
					data: value.data[0] ?? null,
					error: value.error,
				})),
			// biome-ignore lint/suspicious/noThenProperty: Supabase queries are thenable and tests emulate that surface.
			then: (
				resolve: (value: {
					data: Record<string, unknown>[] | null;
					error: null;
				}) => void,
			) =>
				Promise.resolve(apply()).then((value) =>
					resolve({
						data: this.hasSelected ? value.data : null,
						error: value.error,
					}),
				),
			operation: Promise.resolve(null)
				.then(() => apply())
				.then(() => ({
					data: null,
					error: null,
				})),
		};
		return result;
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

	// biome-ignore lint/suspicious/noThenProperty: Supabase queries are thenable and tests emulate that surface.
	then(
		resolve: (value: { data: Record<string, unknown>[]; error: null }) => void,
	) {
		return Promise.resolve({ data: this.resultRows(), error: null }).then(
			resolve,
		);
	}

	private resultRows() {
		let result = this.rows.filter(
			(row) =>
				matchesFilters(row, this.filters) &&
				this.orClauses.every((clauses) =>
					clauses.some((clause) => row[clause.column] === clause.value),
				),
		);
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
		audit_logs: [],
		channels: [],
		conversations: [],
		contacts: [],
		journey_run_waits: [],
		journey_runs: [],
		journey_versions: [],
		messages: [],
		outbox_jobs: [],
		whatsapp_flows: [],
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
				replyType: "button",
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
			replyType: "button",
			inboundMessageId: "message-1",
			campaignId: "campaign-1",
			campaignRecipientId: "recipient-1",
		});
	});

	it("stores Flow reply context when resuming a flow wait", async () => {
		const { admin, state } = buildAdmin({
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
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: graphWithButtonRoutes(),
				},
			],
		});

		await resumeJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyRunWaitId: "wait-1",
			wait: {
				id: "wait-1",
				journey_run_id: "run-1",
				contact_id: "contact-1",
				channel_id: "channel-1",
				wait_node_id: "wait_choice",
				resume_node_id: "fallback_tag",
				expected_type: "flow",
				expires_at: "2099-01-01T00:00:00.000Z",
			},
			inboundPayload: {
				replyType: "flow",
				flowToken: "journey_run:run-1:node:send_flow",
				flowResponse: { interested: true, budget: "1000" },
				messageId: "message-1",
			},
		});

		expect(state.journey_runs[0].context).toMatchObject({
			existing: true,
			replyType: "flow",
			flowToken: "journey_run:run-1:node:send_flow",
			flowResponse: { interested: true, budget: "1000" },
			inboundMessageId: "message-1",
		});
	});

	it("does not satisfy a flow wait with a non-flow reply", async () => {
		const { admin, state } = buildAdmin({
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
					expected_type: "flow",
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
			inboundPayload: {
				replyType: "text",
				text: "hello",
				messageId: "message-1",
			},
		});

		expect(result.status).toBe("waiting");
		expect(state.journey_run_waits).toHaveLength(1);
		expect(state.journey_runs[0]).toMatchObject({
			status: "waiting",
			current_node_id: "wait_choice",
			context: {},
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

	it("queues an interactive Flow message with a stable token and navigate payload", async () => {
		const flowGraph: JourneyGraph = {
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
					id: "send_quote_flow",
					type: "send_flow",
					position: { x: 0, y: 100 },
					data: {
						type: "send_flow",
						label: "Send quote Flow",
						config: {
							flowId: "flow-local-1",
							cta: "Apri",
							body: "Completa il modulo",
							startScreenId: "QUOTE_INTEREST",
							flowTokenStrategy: "run_id",
							initialData: { campaignId: "campaign-1" },
						},
					},
				},
				{
					id: "wait_flow",
					type: "wait_for_reply",
					position: { x: 0, y: 200 },
					data: {
						type: "wait_for_reply",
						label: "Wait for Flow",
						config: {
							expectedType: "flow",
							timeoutHours: 24,
							buttonRoutes: {},
						},
					},
				},
			],
			edges: [
				{ id: "e1", source: "trigger", target: "send_quote_flow" },
				{ id: "e2", source: "send_quote_flow", target: "wait_flow" },
			],
		};
		const { admin, state } = buildAdmin({
			channels: [{ id: "channel-1", workspace_id: "workspace-1" }],
			contacts: [
				{
					id: "contact-1",
					workspace_id: "workspace-1",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
				},
			],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					service_window_state: "open",
					service_window_closes_at: "2099-01-01T00:00:00.000Z",
					unread_count: 0,
					last_message_at: "2026-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: flowGraph,
				},
			],
			whatsapp_flows: [
				{
					id: "flow-local-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					name: "Quote Flow",
					slug: "quote_flow",
					categories: ["OTHER"],
					flow_json_version: "5.0",
					meta_flow_id: "1234567890",
					meta_status: "published",
					local_status: "published",
					flow_json: { screens: [{ id: "QUOTE_INTEREST" }] },
					validation_errors: [],
					preview_url: null,
					endpoint_uri: null,
					last_uploaded_flow_json_hash: null,
					published_flow_json_hash: null,
					published_at: null,
					last_synced_at: null,
					created_by: null,
					created_at: "2026-01-01T00:00:00.000Z",
					updated_at: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		const result = await startJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyId: "journey-1",
			contactId: "contact-1",
			channelId: "channel-1",
			triggerContext: { campaignId: "campaign-1" },
		});

		expect(result.status).toBe("waiting");
		expect(state.messages).toHaveLength(1);
		expect(state.messages[0]).toMatchObject({
			workspace_id: "workspace-1",
			conversation_id: "conversation-1",
			send_mode: "interactive",
			body: "Completa il modulo",
		});
		expect(state.messages[0].payload).toMatchObject({
			interactiveType: "flow",
			interactiveBody: "Completa il modulo",
			flowId: "1234567890",
			flowToken: `journey_run:${result.runId}:node:send_quote_flow`,
			flowCta: "Apri",
			flowAction: "navigate",
			flowActionPayload: {
				screen: "QUOTE_INTEREST",
				data: { campaignId: "campaign-1" },
			},
		});
		expect(state.outbox_jobs[0].payload).toMatchObject({
			messageId: state.messages[0].id,
			sendMode: "interactive",
		});
	});

	it("sends a plain text message before waiting for a reply", async () => {
		const textGraph: JourneyGraph = {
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
					id: "ask_dates",
					type: "send_text",
					position: { x: 0, y: 100 },
					data: {
						type: "send_text",
						label: "Ask dates",
						config: {
							body: "Perfetto 😊 Per iniziare, in che periodo indicativo vorresti partire?",
						},
					},
				},
				{
					id: "wait_dates",
					type: "wait_for_reply",
					position: { x: 0, y: 200 },
					data: {
						type: "wait_for_reply",
						label: "WAITING_FOR_DATES",
						config: {
							expectedType: "text",
							timeoutHours: 24,
							buttonRoutes: {},
						},
					},
				},
			],
			edges: [
				{ id: "e1", source: "trigger", target: "ask_dates" },
				{ id: "e2", source: "ask_dates", target: "wait_dates" },
			],
		};
		const { admin, state } = buildAdmin({
			channels: [{ id: "channel-1", workspace_id: "workspace-1" }],
			contacts: [
				{
					id: "contact-1",
					workspace_id: "workspace-1",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
				},
			],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					service_window_state: "open",
					service_window_closes_at: "2099-01-01T00:00:00.000Z",
					unread_count: 0,
					last_message_at: "2026-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [
				{ journey_id: "journey-1", version_number: 1, graph: textGraph },
			],
		});

		const result = await startJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyId: "journey-1",
			contactId: "contact-1",
			channelId: "channel-1",
			triggerContext: { source: "campaign_response" },
		});

		expect(result.status).toBe("waiting");
		expect(state.messages).toHaveLength(1);
		expect(state.messages[0]).toMatchObject({
			body: "Perfetto 😊 Per iniziare, in che periodo indicativo vorresti partire?",
			send_mode: "freeform",
		});
		expect(state.journey_run_waits[0]).toMatchObject({
			wait_node_id: "wait_dates",
			expected_type: "text",
		});
	});

	it("routes media on a date wait to the PRD fallback instead of saving an empty date", async () => {
		const fallbackGraph: JourneyGraph = {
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
					id: "wait_dates",
					type: "wait_for_reply",
					position: { x: 0, y: 100 },
					data: {
						type: "wait_for_reply",
						label: "WAITING_FOR_DATES",
						config: { expectedType: "any", timeoutHours: 24, buttonRoutes: {} },
					},
				},
				{
					id: "route_dates_media",
					type: "condition",
					position: { x: 0, y: 200 },
					data: {
						type: "condition",
						label: "Media or text?",
						config: {
							mode: "all",
							rules: [{ field: "replyType", op: "exists" }],
						},
					},
				},
				{
					id: "dates_media_fallback",
					type: "send_text",
					position: { x: 0, y: 300 },
					data: {
						type: "send_text",
						label: "Media fallback",
						config: {
							body: "Scusami, non riesco ancora ad ascoltare gli audio/aprire le immagini. Potresti scrivermi il periodo qui in chat? 🙏",
						},
					},
				},
				{
					id: "wait_dates_retry",
					type: "wait_for_reply",
					position: { x: 0, y: 400 },
					data: {
						type: "wait_for_reply",
						label: "WAITING_FOR_DATES retry",
						config: { expectedType: "any", timeoutHours: 24, buttonRoutes: {} },
					},
				},
			],
			edges: [
				{ id: "e-trigger-wait", source: "trigger", target: "wait_dates" },
				{
					id: "e-wait-route",
					source: "wait_dates",
					target: "route_dates_media",
				},
				{
					id: "e-media-fallback",
					source: "route_dates_media",
					target: "dates_media_fallback",
					label: "yes",
				},
				{
					id: "e-fallback-retry",
					source: "dates_media_fallback",
					target: "wait_dates_retry",
				},
			],
		};
		const { admin, state } = buildAdmin({
			contacts: [
				{
					id: "contact-1",
					workspace_id: "workspace-1",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
				},
			],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
				},
			],
			journey_runs: [
				{
					id: "run-1",
					workspace_id: "workspace-1",
					journey_id: "journey-1",
					contact_id: "contact-1",
					channel_id: "channel-1",
					status: "waiting",
					current_node_id: "wait_dates",
					context: {},
				},
			],
			journey_run_waits: [
				{
					id: "wait-1",
					workspace_id: "workspace-1",
					journey_run_id: "run-1",
					contact_id: "contact-1",
					channel_id: "channel-1",
					wait_node_id: "wait_dates",
					resume_node_id: "route_dates_media",
					expected_type: "any",
					expires_at: "2099-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [
				{ journey_id: "journey-1", version_number: 1, graph: fallbackGraph },
			],
		});

		const result = await resumeJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyRunWaitId: "wait-1",
			inboundPayload: {
				replyType: "any",
				text: null,
				messageId: "message-media",
			},
		});

		expect(result.status).toBe("waiting");
		expect(state.messages.at(-1)).toMatchObject({
			body: "Scusami, non riesco ancora ad ascoltare gli audio/aprire le immagini. Potresti scrivermi il periodo qui in chat? 🙏",
			send_mode: "freeform",
		});
		expect(state.journey_runs[0].context).toMatchObject({
			replyType: "any",
			inboundMessageId: "message-media",
		});
		expect(state.contacts[0].metadata).toBeUndefined();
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

// ── BORD-467: handoff node ─────────────────────────────────────────────────

const makeHandoffGraph = (
	handoffConfig: Record<string, unknown> = {},
	nextNodeId?: string,
): JourneyGraph => {
	const nodes: JourneyGraph["nodes"] = [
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
			id: "handoff_node",
			type: "handoff",
			position: { x: 0, y: 100 },
			data: {
				type: "handoff",
				label: "Handoff",
				config: {
					target: "team",
					id: "team-support",
					priority: "high",
					needsHuman: true,
					note: "Needs urgent attention",
					...handoffConfig,
				},
			},
		},
	];

	if (nextNodeId) {
		nodes.push({
			id: nextNodeId,
			type: "end",
			position: { x: 0, y: 200 },
			data: {
				type: "end",
				label: "End",
				config: { reason: "completed" },
			},
		});
	}

	return {
		nodes,
		edges: [
			{ id: "e1", source: "trigger", target: "handoff_node" },
			...(nextNodeId
				? [{ id: "e2", source: "handoff_node", target: nextNodeId }]
				: []),
		],
	};
};

describe("journey archive_conversation node", () => {
	it("archives the latest scoped conversation after earlier journey steps", async () => {
		const { admin, state } = buildAdmin({
			contacts: [
				{
					id: "contact-1",
					workspace_id: "workspace-1",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
				},
			],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					archived_at: null,
					unread_count: 0,
					last_message_at: "2026-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: {
						nodes: [
							{
								id: "trigger",
								type: "trigger",
								position: { x: 0, y: 0 },
								data: {
									type: "trigger",
									label: "Trigger",
									config: { event: "campaign_response" },
								},
							},
							{
								id: "archive",
								type: "archive_conversation",
								position: { x: 0, y: 100 },
								data: {
									type: "archive_conversation",
									label: "Archive",
									config: { reason: "ack_sent" },
								},
							},
							{
								id: "end",
								type: "end",
								position: { x: 0, y: 200 },
								data: {
									type: "end",
									label: "End",
									config: { reason: "completed" },
								},
							},
						],
						edges: [
							{ id: "e1", source: "trigger", target: "archive" },
							{ id: "e2", source: "archive", target: "end" },
						],
					},
				},
			],
		});

		const result = await startJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyId: "journey-1",
			contactId: "contact-1",
			channelId: "channel-1",
			triggerContext: {},
		});

		expect(result.status).toBe("completed");
		expect(state.conversations[0].archived_at).toEqual(expect.any(String));
	});
});

describe("journey handoff node (BORD-467)", () => {
	it("sets conversations.needs_human = true when needsHuman is true", async () => {
		const { admin, state } = buildAdmin({
			contacts: [
				{
					id: "contact-1",
					workspace_id: "workspace-1",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
				},
			],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					needs_human: false,
					unread_count: 0,
					last_message_at: "2026-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: makeHandoffGraph({ needsHuman: true }),
				},
			],
		});

		const result = await startJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyId: "journey-1",
			contactId: "contact-1",
			channelId: "channel-1",
			triggerContext: {},
		});

		expect(result.status).toBe("completed");
		expect(state.conversations[0].needs_human).toBe(true);
	});

	it("does NOT set needs_human when needsHuman is false", async () => {
		const { admin, state } = buildAdmin({
			contacts: [
				{
					id: "contact-1",
					workspace_id: "workspace-1",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
				},
			],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					needs_human: false,
					unread_count: 0,
					last_message_at: "2026-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: makeHandoffGraph({ needsHuman: false }),
				},
			],
		});

		const result = await startJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyId: "journey-1",
			contactId: "contact-1",
			channelId: "channel-1",
			triggerContext: {},
		});

		expect(result.status).toBe("completed");
		// needs_human must remain false — no update when needsHuman=false
		expect(state.conversations[0].needs_human).toBe(false);
	});

	it("only updates the conversation scoped to the correct workspaceId and conversationId", async () => {
		const { admin, state } = buildAdmin({
			contacts: [
				{
					id: "contact-1",
					workspace_id: "workspace-1",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
				},
				{
					id: "contact-2",
					workspace_id: "workspace-2",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
				},
			],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					needs_human: false,
					unread_count: 0,
					last_message_at: "2026-01-01T00:00:00.000Z",
				},
				{
					id: "conversation-2",
					workspace_id: "workspace-2",
					channel_id: "channel-2",
					contact_id: "contact-2",
					needs_human: false,
					unread_count: 0,
					last_message_at: "2026-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: makeHandoffGraph({ needsHuman: true }),
				},
			],
		});

		await startJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyId: "journey-1",
			contactId: "contact-1",
			channelId: "channel-1",
			triggerContext: {},
		});

		// Only workspace-1 conversation must change
		expect(state.conversations[0].needs_human).toBe(true);
		// workspace-2 conversation must be untouched
		expect(state.conversations[1].needs_human).toBe(false);
	});

	it("stores handoff note, priority and target in journey_runs.context", async () => {
		const { admin, state } = buildAdmin({
			contacts: [
				{
					id: "contact-1",
					workspace_id: "workspace-1",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
				},
			],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					needs_human: false,
					unread_count: 0,
					last_message_at: "2026-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: makeHandoffGraph({
						needsHuman: true,
						note: "VIP customer",
						priority: "high",
						target: "agent",
						id: "agent-456",
					}),
				},
			],
		});

		const result = await startJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyId: "journey-1",
			contactId: "contact-1",
			channelId: "channel-1",
			triggerContext: {},
		});

		expect(result.status).toBe("completed");
		expect(state.journey_runs[0].context).toMatchObject({
			handoff: {
				note: "VIP customer",
				priority: "high",
				target: "agent",
				id: "agent-456",
			},
		});
	});

	it("continues to next node after handoff", async () => {
		const { admin, state } = buildAdmin({
			contacts: [
				{
					id: "contact-1",
					workspace_id: "workspace-1",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
				},
			],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					needs_human: false,
					unread_count: 0,
					last_message_at: "2026-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: makeHandoffGraph({ needsHuman: true }, "end_node"),
				},
			],
		});

		const result = await startJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyId: "journey-1",
			contactId: "contact-1",
			channelId: "channel-1",
			triggerContext: {},
		});

		expect(result.status).toBe("completed");
		// Journey reached the 'end' node after handoff
		expect(state.journey_runs[0]).toMatchObject({
			status: "completed",
			current_node_id: "end_node",
		});
	});

	it("completes journey when handoff is the last node (no outgoing edge)", async () => {
		const { admin, state } = buildAdmin({
			contacts: [
				{
					id: "contact-1",
					workspace_id: "workspace-1",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
				},
			],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					needs_human: false,
					unread_count: 0,
					last_message_at: "2026-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					// No next node — handoff is terminal
					graph: makeHandoffGraph({ needsHuman: true }),
				},
			],
		});

		const result = await startJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyId: "journey-1",
			contactId: "contact-1",
			channelId: "channel-1",
			triggerContext: {},
		});

		expect(result.status).toBe("completed");
		expect(state.conversations[0].needs_human).toBe(true);
	});

	it("logs a warning and skips conversation update when channel_id is null", async () => {
		// When a journey run has no channel_id (e.g. triggered by a server-side event),
		// the handoff node must not silently produce a split-brain state (metadata
		// persisted but needs_human not set). It should warn and persist metadata only.
		const { admin, state } = buildAdmin({
			contacts: [
				{
					id: "contact-1",
					workspace_id: "workspace-1",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
				},
			],
			conversations: [
				{
					id: "conv-1",
					workspace_id: "workspace-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					needs_human: false,
					unread_count: 0,
					last_message_at: "2026-01-01T00:00:00.000Z",
				},
			],
			journey_versions: [
				{
					journey_id: "journey-1",
					version_number: 1,
					graph: makeHandoffGraph({ needsHuman: true }),
				},
			],
		});

		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

		// Start with channelId omitted — produces a run with channel_id = null
		const result = await startJourneyRun(admin as never, {
			workspaceId: "workspace-1",
			journeyId: "journey-1",
			contactId: "contact-1",
			channelId: "", // empty maps to null in the engine
			triggerContext: {},
		});

		expect(result.status).toBe("completed");
		// Conversation must NOT have needs_human set (channel_id was null)
		expect(state.conversations[0].needs_human).toBe(false);
		// Warning must have been emitted
		expect(warnSpy).toHaveBeenCalledWith(
			expect.stringContaining("run.channel_id is null"),
		);
		// Handoff metadata IS still persisted to context
		expect(state.journey_runs[0].context).toMatchObject({
			handoff: expect.objectContaining({ target: "team" }),
		});

		warnSpy.mockRestore();
	});
});
