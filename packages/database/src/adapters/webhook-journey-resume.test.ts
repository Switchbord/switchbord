import { describe, expect, it } from "vitest";
import { queueJourneyResumeForInboundReply } from "./webhook";

type WaitRow = Record<string, unknown>;
type OutboxJob = Record<string, unknown>;

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

class WaitSelectBuilder {
	private filters: Array<{ column: string; op: "eq" | "gt"; value: unknown }> =
		[];

	constructor(private readonly waits: WaitRow[]) {}

	select(_columns = "*") {
		return this;
	}

	eq(column: string, value: unknown) {
		this.filters.push({ column, op: "eq", value });
		return this;
	}

	gt(column: string, value: unknown) {
		this.filters.push({ column, op: "gt", value });
		return this;
	}

	order(_column: string, _options: { ascending?: boolean } = {}) {
		return this;
	}

	limit(_count: number) {
		return this;
	}

	maybeSingle() {
		const row = this.waits.find((candidate) =>
			this.filters.every((filter) => {
				const actual = candidate[filter.column];
				if (filter.op === "eq") return actual === filter.value;
				return String(actual ?? "") > String(filter.value ?? "");
			}),
		);
		return Promise.resolve({ data: row ? clone(row) : null, error: null });
	}
}

const buildAdmin = (waits: WaitRow[]) => {
	const outboxJobs: OutboxJob[] = [];
	const deletedWaitIds: string[] = [];
	return {
		outboxJobs,
		deletedWaitIds,
		admin: {
			from(table: string) {
				if (table === "journey_run_waits") {
					return {
						select: (columns = "*") =>
							new WaitSelectBuilder(waits).select(columns),
						delete: () => ({
							eq: (_column: string, value: string) => {
								deletedWaitIds.push(value);
								const index = waits.findIndex((wait) => wait.id === value);
								if (index >= 0) waits.splice(index, 1);
								return Promise.resolve({ data: null, error: null });
							},
						}),
					};
				}
				if (table === "outbox_jobs") {
					const make = (row: OutboxJob) => {
						const inserted = {
							id: `job-${outboxJobs.length + 1}`,
							...clone(row),
						};
						outboxJobs.push(inserted);
						return inserted;
					};
					return {
						insert: (row: OutboxJob) => {
							const inserted = make(row);
							return {
								select: (_columns = "*") => ({
									single: () =>
										Promise.resolve({ data: clone(inserted), error: null }),
								}),
							};
						},
						upsert: (
							row: OutboxJob,
							_options?: {
								onConflict?: string;
								ignoreDuplicates?: boolean;
							},
						) => {
							const inserted = make(row);
							return {
								select: (_columns = "*") =>
									Promise.resolve({
										data: [clone(inserted)],
										error: null,
									}),
							};
						},
					};
				}
				if (table === "audit_logs") {
					return {
						insert: (_row: OutboxJob) =>
							Promise.resolve({ data: null, error: null }),
					};
				}
				if (table === "channels") {
					return {
						select: (_columns = "*") => ({
							eq: (_column: string, _value: unknown) => ({
								order: (
									_orderColumn: string,
									_options: { ascending?: boolean },
								) => ({
									limit: (_count: number) => ({
										maybeSingle: () =>
											Promise.resolve({ data: null, error: null }),
									}),
								}),
							}),
						}),
					};
				}
				throw new Error(`unexpected table ${table}`);
			},
		},
	};
};

describe("queueJourneyResumeForInboundReply", () => {
	it("queues a complete wait snapshot and leaves the wait row for resume cleanup", async () => {
		const waits = [
			{
				id: "wait-1",
				workspace_id: "workspace-1",
				journey_run_id: "run-1",
				contact_id: "contact-1",
				channel_id: "channel-1",
				wait_node_id: "wait_choice",
				resume_node_id: "fallback",
				expected_type: "button",
				expires_at: "2099-01-01T00:00:00.000Z",
			},
		];
		const { admin, outboxJobs, deletedWaitIds } = buildAdmin(waits);

		const queued = await queueJourneyResumeForInboundReply(admin as never, {
			workspaceId: "workspace-1",
			contactId: "contact-1",
			buttonId: "YES",
			replyText: "Yes please",
			inboundMessageId: "message-1",
			campaignId: "campaign-1",
			campaignRecipientId: "recipient-1",
		});

		expect(queued).toBe(true);
		expect(deletedWaitIds).toEqual([]);
		expect(waits).toHaveLength(1);
		expect(outboxJobs).toHaveLength(1);
		expect(outboxJobs[0]).toMatchObject({
			workspace_id: "workspace-1",
			job_type: "journey.resume",
			status: "pending",
		});
		expect(outboxJobs[0].payload).toMatchObject({
			journeyRunWaitId: "wait-1",
			buttonId: "YES",
			text: "Yes please",
			messageId: "message-1",
			campaignId: "campaign-1",
			campaignRecipientId: "recipient-1",
			wait: {
				id: "wait-1",
				journey_run_id: "run-1",
				contact_id: "contact-1",
				channel_id: "channel-1",
				wait_node_id: "wait_choice",
				resume_node_id: "fallback",
				expected_type: "button",
				expires_at: "2099-01-01T00:00:00.000Z",
			},
		});
	});

	it("does not queue a wait from a different channel", async () => {
		const waits = [
			{
				id: "wait-1",
				workspace_id: "workspace-1",
				journey_run_id: "run-1",
				contact_id: "contact-1",
				channel_id: "channel-other",
				wait_node_id: "wait_choice",
				resume_node_id: "fallback",
				expected_type: "button",
				expires_at: "2099-01-01T00:00:00.000Z",
			},
		];
		const { admin, outboxJobs } = buildAdmin(waits);

		const queued = await queueJourneyResumeForInboundReply(admin as never, {
			workspaceId: "workspace-1",
			contactId: "contact-1",
			channelId: "channel-1",
			buttonId: "YES",
			inboundMessageId: "message-1",
		});

		expect(queued).toBe(false);
		expect(outboxJobs).toEqual([]);
	});

	it("does not claim a text reply for a button-only wait", async () => {
		const waits = [
			{
				id: "wait-1",
				workspace_id: "workspace-1",
				journey_run_id: "run-1",
				contact_id: "contact-1",
				channel_id: "channel-1",
				wait_node_id: "wait_choice",
				resume_node_id: "fallback",
				expected_type: "button",
				expires_at: "2099-01-01T00:00:00.000Z",
			},
		];
		const { admin, outboxJobs } = buildAdmin(waits);

		const queued = await queueJourneyResumeForInboundReply(admin as never, {
			workspaceId: "workspace-1",
			contactId: "contact-1",
			replyText: "plain text",
			inboundMessageId: "message-1",
		});

		expect(queued).toBe(false);
		expect(outboxJobs).toEqual([]);
	});

	it("queues flow replies only for flow waits and carries flow payload", async () => {
		const waits = [
			{
				id: "wait-flow",
				workspace_id: "workspace-1",
				journey_run_id: "run-1",
				contact_id: "contact-1",
				channel_id: "channel-1",
				wait_node_id: "wait_flow",
				resume_node_id: "after_flow",
				expected_type: "flow",
				expires_at: "2099-01-01T00:00:00.000Z",
			},
		];
		const { admin, outboxJobs } = buildAdmin(waits);

		const queued = await queueJourneyResumeForInboundReply(admin as never, {
			workspaceId: "workspace-1",
			contactId: "contact-1",
			channelId: "channel-1",
			replyType: "flow",
			flowToken: "opaque-token",
			flowResponse: { interest: "call_me" },
			replyText: "Sent",
			inboundMessageId: "message-1",
		});

		expect(queued).toBe(true);
		expect(outboxJobs).toHaveLength(1);
		expect(outboxJobs[0].payload).toMatchObject({
			replyType: "flow",
			flowToken: "opaque-token",
			flowResponse: { interest: "call_me" },
		});
	});

	it("preserves media replies as any so date waits can send the PRD fallback", async () => {
		const waits = [
			{
				id: "wait-media",
				workspace_id: "workspace-1",
				journey_run_id: "run-1",
				contact_id: "contact-1",
				channel_id: "channel-1",
				wait_node_id: "wait_dates",
				resume_node_id: "route_dates_media",
				expected_type: "any",
				expires_at: "2099-01-01T00:00:00.000Z",
			},
		];
		const { admin, outboxJobs } = buildAdmin(waits);

		const queued = await queueJourneyResumeForInboundReply(admin as never, {
			workspaceId: "workspace-1",
			contactId: "contact-1",
			channelId: "channel-1",
			replyType: "any",
			replyText: null,
			inboundMessageId: "message-media",
		});

		expect(queued).toBe(true);
		expect(outboxJobs[0].payload).toMatchObject({
			replyType: "any",
			text: null,
			wait: expect.objectContaining({
				wait_node_id: "wait_dates",
				expected_type: "any",
			}),
		});
	});

	it("does not queue a flow reply for a text/button wait or a wait in another workspace", async () => {
		const waits = [
			{
				id: "wait-button",
				workspace_id: "workspace-1",
				journey_run_id: "run-1",
				contact_id: "contact-1",
				channel_id: "channel-1",
				wait_node_id: "wait_choice",
				resume_node_id: "fallback",
				expected_type: "button",
				expires_at: "2099-01-01T00:00:00.000Z",
			},
			{
				id: "wait-other-workspace",
				workspace_id: "workspace-2",
				journey_run_id: "run-2",
				contact_id: "contact-1",
				channel_id: "channel-1",
				wait_node_id: "wait_flow",
				resume_node_id: "after_flow",
				expected_type: "flow",
				expires_at: "2099-01-01T00:00:00.000Z",
			},
		];
		const { admin, outboxJobs } = buildAdmin(waits);

		const queued = await queueJourneyResumeForInboundReply(admin as never, {
			workspaceId: "workspace-1",
			contactId: "contact-1",
			channelId: "channel-1",
			replyType: "flow",
			flowToken: "opaque-token",
			flowResponse: { interest: "call_me" },
			inboundMessageId: "message-1",
		});

		expect(queued).toBe(false);
		expect(outboxJobs).toEqual([]);
	});
});
