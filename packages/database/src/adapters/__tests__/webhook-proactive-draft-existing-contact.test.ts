// Regression test for the 2026-07-02 auto-send-first bug: the BORD-818
// proactive-draft block in processStoredWebhookEventInSupabase must key off
// "new inbound message" (!existingMessage.data), not "new contact" (isNew
// from upsertInboundContact). A WhatsApp Flow completion is by definition a
// mid-conversation event from an existing contact, so gating on contact
// novelty meant flow_completion trigger mode (and therefore auto-send-first)
// could never fire in production — proven by 142/142 historical
// connector.proactive_draft jobs all having been queued within seconds of
// the contact's very first message.

import { PROACTIVE_DRAFT_JOB_TYPE } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../../../types";
import { processStoredWebhookEventInSupabase } from "../webhook";

const broadcastEventMock = vi.hoisted(() => vi.fn());
const classifyAndTagMessageMock = vi.hoisted(() => vi.fn());

vi.mock("../../broadcast", () => ({
	broadcastEvent: broadcastEventMock,
}));

vi.mock("../../classifier", () => ({
	classifyAndTagMessage: classifyAndTagMessageMock,
}));

type Row = Record<string, unknown>;

interface Store {
	workspaces: Row[];
	channels: Row[];
	contacts: Row[];
	conversations: Row[];
	messages: Row[];
	webhook_events: Row[];
	message_events: Row[];
	conversation_attributions: Row[];
	conversation_label_links: Row[];
	conversation_labels: Row[];
	consent_events: Row[];
	audit_logs: Row[];
	outbox_jobs: Row[];
	message_drafts: Row[];
	journey_run_waits: Row[];
	journeys: Row[];
	campaigns: Row[];
	campaign_recipients: Row[];
	tags: Row[];
	contact_tag_links: Row[];
	gb_agent_workspace_settings: Row[];
	gb_agent_user_access: Row[];
	whatsapp_flow_events: Row[];
}

// Second/nth inbound message from an EXISTING WhatsApp Flow completion —
// mirrors the real Meta Cloud API payload shape for a completed Flow reply
// (type: "interactive" / interactive.type: "nfm_reply").
const flowCompletionMessage = (): Row => ({
	id: "wamid.flow-completion",
	from: "15551234567",
	timestamp: "1711111500",
	type: "interactive",
	interactive: {
		type: "nfm_reply",
		nfm_reply: {
			name: "flow",
			body: "Sent",
			response_json: JSON.stringify({
				flow_token: "journey_run:run-1:node:send_flow",
				month: "August",
			}),
		},
	},
});

const buttonReplyMessage = (): Row => ({
	id: "wamid.button-reply",
	from: "15551234567",
	timestamp: "1711111600",
	type: "button",
	button: {
		payload: "not_ready",
		text: "Not yet",
	},
});

const listReplyMessage = (): Row => ({
	id: "wamid.list-reply",
	from: "15551234567",
	timestamp: "1711111700",
	type: "interactive",
	interactive: {
		type: "list_reply",
		list_reply: {
			id: "option-a",
			title: "Option A",
		},
	},
});

const baseWebhookPayload = (message: Row) => ({
	object: "whatsapp_business_account",
	entry: [
		{
			id: "waba-1",
			changes: [
				{
					field: "messages",
					value: {
						metadata: {
							phone_number_id: "pn-1",
							display_phone_number: "+155****0000",
						},
						contacts: [
							{
								profile: { name: "Salvo" },
								wa_id: "15551234567",
							},
						],
						messages: [message],
					},
				},
			],
		},
	],
});

const buildFakeAdmin = (message: Row, seed: Partial<Store> = {}) => {
	const store: Store = {
		workspaces: [
			{
				id: "ws-1",
				slug: "default",
				name: "Default Workspace",
				locale: "en-US",
				timezone: "UTC",
				metadata: {},
				created_at: "2026-04-16T00:00:00.000Z",
			},
		],
		channels: [
			{
				id: "ch-1",
				workspace_id: "ws-1",
				waba_id: "waba-1",
				phone_number_id: "pn-1",
				phone_number_e164: "+155****0000",
				display_name: "Default Number",
				is_active: true,
				created_at: "2026-04-16T00:00:00.000Z",
				updated_at: "2026-04-16T00:00:00.000Z",
			},
		],
		// This contact is NOT new — created long before this inbound message,
		// exactly like a real returning customer completing a Flow mid-thread.
		contacts: [
			{
				id: "contact-1",
				workspace_id: "ws-1",
				wa_id: "15551234567",
				phone_e164: "+155****4567",
				name: "Salvo",
				subscriber_status: "subscribed",
				created_at: "2026-05-01T00:00:00.000Z",
				updated_at: "2026-05-01T00:00:00.000Z",
				last_inbound_at: "2026-06-30T00:00:00.000Z",
				last_seen_at: "2026-06-30T00:00:00.000Z",
			},
		],
		conversations: [
			{
				id: "conv-1",
				workspace_id: "ws-1",
				channel_id: "ch-1",
				contact_id: "contact-1",
				subject: "",
				queue: "general",
				status: "open",
				service_window_state: "open",
				service_window_closes_at: "2026-07-03T00:00:00.000Z",
				last_message_at: "2026-06-30T00:00:00.000Z",
				unread_count: 0,
				tags: [],
				created_at: "2026-05-01T00:00:00.000Z",
				updated_at: "2026-06-30T00:00:00.000Z",
			},
		],
		messages: [],
		webhook_events: [
			{
				id: "wh-1",
				workspace_id: "ws-1",
				channel_id: "ch-1",
				direction: "inbound",
				source: "meta",
				topic: "messages",
				delivery_id: "delivery-1",
				dedupe_key: "meta:delivery-1",
				signature_header: "sha256=sig",
				signature_valid: true,
				request_headers: {},
				raw_body: "{}",
				payload: baseWebhookPayload(message),
				processing_status: "queued",
				attempt_count: 1,
				last_error: null,
				received_at: "2026-07-02T15:05:00.000Z",
				processed_at: null,
				dead_letter_at: null,
			},
		],
		message_events: [],
		conversation_attributions: [],
		conversation_label_links: [],
		conversation_labels: [],
		consent_events: [],
		audit_logs: [],
		outbox_jobs: [],
		message_drafts: [],
		journey_run_waits: [],
		journeys: [],
		campaigns: [],
		campaign_recipients: [],
		tags: [],
		contact_tag_links: [],
		// flow_completion trigger mode + auto-send-first enabled, matching the
		// real GB Viaggi production configuration that exposed this bug.
		gb_agent_workspace_settings: [
			{
				workspace_id: "ws-1",
				enabled: true,
				mode_draft_reply_enabled: true,
				mode_draft_with_me_enabled: false,
				mode_human_review_preview_enabled: false,
				access_mode: "all_members",
				proactive_draft_enabled: true,
				proactive_draft_delay_seconds: 0,
				proactive_draft_label_filters: [],
				proactive_draft_trigger_mode: "flow_completion",
				proactive_draft_trigger_keywords: [],
				proactive_draft_auto_send_first: true,
			},
		],
		gb_agent_user_access: [],
		whatsapp_flow_events: [],
		...seed,
	};

	const getRows = (table: string): Row[] => {
		const rows = store[table as keyof Store];
		if (!rows) throw new Error(`Unsupported fake table: ${table}`);
		return rows;
	};

	const from = (table: string) => {
		const rows = getRows(table);
		const state = {
			filters: [] as Array<[string, unknown]>,
			pendingInsert: null as Row | null,
			pendingUpdate: null as Row | null,
			deletePending: false,
		};
		const matchesFilter = (row: Row, column: string, value: unknown) => {
			if (value instanceof Set) return value.has(row[column]);
			if (value && typeof value === "object" && "__isNull" in value) {
				return row[column] == null;
			}
			if (value && typeof value === "object" && "__ilike" in value) {
				return (value.__ilike as RegExp).test(String(row[column] ?? ""));
			}
			return row[column] === value;
		};
		const match = (row: Row) =>
			state.filters.every(([column, value]) =>
				matchesFilter(row, column, value),
			);
		const matchWithComparable = (row: Row) =>
			state.filters.every(([column, value]) => {
				if (column.endsWith("__gt")) {
					const actualColumn = column.slice(0, -4);
					return String(row[actualColumn] ?? "") > String(value ?? "");
				}
				if (column.endsWith("__gte")) {
					const actualColumn = column.slice(0, -5);
					return String(row[actualColumn] ?? "") >= String(value ?? "");
				}
				return matchesFilter(row, column, value);
			});
		const filteredRows = () => rows.filter(matchWithComparable);
		const insertRow = () => {
			if (!state.pendingInsert) return null;
			const created = {
				id: `${table}-${rows.length + 1}`,
				created_at: "2026-07-02T15:05:00.000Z",
				updated_at: "2026-07-02T15:05:00.000Z",
				...state.pendingInsert,
			};
			rows.push(created);
			state.pendingInsert = null;
			return created;
		};
		const applyUpdate = () => {
			if (!state.pendingUpdate) return;
			for (const row of filteredRows()) {
				Object.assign(row, state.pendingUpdate);
			}
			state.pendingUpdate = null;
		};
		const applyDelete = () => {
			if (!state.deletePending) return;
			for (let index = rows.length - 1; index >= 0; index -= 1) {
				if (match(rows[index] ?? {})) rows.splice(index, 1);
			}
			state.deletePending = false;
		};

		const api = {
			select: vi.fn(() => api),
			ilike: vi.fn((column: string, pattern: string) => {
				const matcher = new RegExp(`^${pattern.replace(/%/g, ".*")}$`, "i");
				state.filters.push([column, { __ilike: matcher }]);
				return api;
			}),
			like: vi.fn((column: string, pattern: string) => {
				const matcher = new RegExp(
					`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`,
				);
				state.filters.push([column, { __ilike: matcher }]);
				return api;
			}),
			gte: vi.fn((column: string, value: unknown) => {
				state.filters.push([`${column}__gte`, value]);
				return api;
			}),
			is: vi.fn((column: string, value: unknown) => {
				state.filters.push([
					column,
					value === null ? { __isNull: true } : value,
				]);
				applyUpdate();
				applyDelete();
				return api;
			}),
			in: vi.fn((column: string, values: unknown[]) => {
				const valueSet = new Set(values);
				state.filters.push([column, valueSet]);
				return api;
			}),
			eq: vi.fn((column: string, value: unknown) => {
				state.filters.push([column, value]);
				applyUpdate();
				applyDelete();
				return api;
			}),
			gt: vi.fn((column: string, value: unknown) => {
				state.filters.push([`${column}__gt`, value]);
				return api;
			}),
			not: vi.fn(() => api),
			order: vi.fn(() => api),
			limit: vi.fn(() => api),
			// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
			then: vi.fn(
				(resolve: (value: { data: Row[]; error: null }) => unknown) => {
					return Promise.resolve({
						data: filteredRows(),
						error: null,
					}).then(resolve);
				},
			),
			insert: vi.fn((value: unknown) => {
				state.pendingInsert = value as Row;
				const inserted = insertRow();
				if (!inserted) return api;
				return {
					data: [inserted],
					error: null,
					select: vi.fn(() => ({
						single: vi.fn(async () => ({ data: inserted, error: null })),
					})),
				};
			}),
			upsert: vi.fn((value: unknown, options?: { onConflict?: string }) => {
				const values = Array.isArray(value) ? (value as Row[]) : [value as Row];
				const resultRows: Row[] = [];
				for (const entry of values) {
					const duplicateColumns = options?.onConflict
						?.split(",")
						.map((column) => column.trim());
					const duplicate = duplicateColumns
						? rows.find((row) =>
								duplicateColumns.every(
									(column) => row[column] === entry[column],
								),
							)
						: null;
					if (duplicate) {
						// Upsert semantics: an existing conflicting row is updated
						// in place and returned, not skipped — callers commonly
						// chain .select().single() expecting a row back even on
						// conflict (e.g. ensureChannelForSignal).
						Object.assign(duplicate, entry);
						resultRows.push(duplicate);
						continue;
					}
					const created = {
						id: `${table}-${rows.length + 1}`,
						created_at: "2026-07-02T15:05:00.000Z",
						updated_at: "2026-07-02T15:05:00.000Z",
						...entry,
					};
					rows.push(created);
					resultRows.push(created);
				}
				return {
					...api,
					select: vi.fn(() => ({
						single: vi.fn(async () => ({
							data: resultRows[0] ?? null,
							error: null,
						})),
						maybeSingle: vi.fn(async () => ({
							data: resultRows[0] ?? null,
							error: null,
						})),
					})),
				};
			}),
			update: vi.fn((value: unknown) => {
				state.pendingUpdate = value as Row;
				return api;
			}),
			delete: vi.fn(() => {
				state.deletePending = true;
				return api;
			}),
			maybeSingle: vi.fn(async () => {
				applyUpdate();
				applyDelete();
				const inserted = insertRow();
				return { data: inserted ?? filteredRows()[0] ?? null, error: null };
			}),
			single: vi.fn(async () => {
				applyUpdate();
				applyDelete();
				const inserted = insertRow();
				const row = inserted ?? filteredRows()[0] ?? null;
				return row
					? { data: row, error: null }
					: { data: null, error: { message: "no rows" } };
			}),
		};

		return api;
	};

	const admin = {
		from: vi.fn(from),
		rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
	} as unknown as SupabaseClient<Database>;

	return { admin, store };
};

describe("processStoredWebhookEventInSupabase — proactive draft trigger keys off new message, not new contact", () => {
	beforeEach(() => {
		broadcastEventMock.mockReset();
		broadcastEventMock.mockResolvedValue(undefined);
		classifyAndTagMessageMock.mockReset();
		classifyAndTagMessageMock.mockResolvedValue(undefined);
	});

	it("queues a connector.proactive_draft job for a Flow completion from an EXISTING contact (flow_completion trigger mode)", async () => {
		const { admin, store } = buildFakeAdmin(flowCompletionMessage());

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		const proactiveJobs = store.outbox_jobs.filter(
			(job) => job.job_type === PROACTIVE_DRAFT_JOB_TYPE,
		);
		expect(proactiveJobs).toHaveLength(1);
		expect(proactiveJobs[0]).toMatchObject({
			workspace_id: "ws-1",
			status: "pending",
			payload: expect.objectContaining({
				conversationId: "conv-1",
				triggerReason: "flow_completion",
			}),
		});
	});

	it("does NOT require the contact to be brand new — regression guard for the isNew vs !existingMessage.data bug", async () => {
		const { admin, store } = buildFakeAdmin(flowCompletionMessage());

		// Sanity: the seeded contact predates this inbound message by two
		// months, exactly like a real returning WhatsApp customer.
		const contact = store.contacts[0];
		expect(contact?.created_at).toBe("2026-05-01T00:00:00.000Z");

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(
			store.outbox_jobs.some(
				(job) => job.job_type === PROACTIVE_DRAFT_JOB_TYPE,
			),
		).toBe(true);
	});

	it("still skips proactive draft queueing for a duplicate (already-processed) inbound message", async () => {
		const message = flowCompletionMessage();
		const { admin, store } = buildFakeAdmin(message, {
			messages: [
				{
					id: "existing-msg-1",
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					channel_id: "ch-1",
					contact_id: "contact-1",
					provider_message_id: message.id as string,
					direction: "inbound",
					status: "delivered",
					body: "Sent",
					payload: { replyKind: "interactive_flow" },
					created_at: "2026-07-02T15:00:00.000Z",
					updated_at: "2026-07-02T15:00:00.000Z",
				},
			],
		});

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(
			store.outbox_jobs.some(
				(job) => job.job_type === PROACTIVE_DRAFT_JOB_TYPE,
			),
		).toBe(false);
	});

	it("does not queue a continuation proactive draft for non-text replies even when prior auto-send depth allows it", async () => {
		for (const message of [buttonReplyMessage(), listReplyMessage()]) {
			const { admin, store } = buildFakeAdmin(message, {
				gb_agent_workspace_settings: [
					{
						workspace_id: "ws-1",
						enabled: true,
						mode_draft_reply_enabled: true,
						mode_draft_with_me_enabled: false,
						mode_human_review_preview_enabled: false,
						access_mode: "all_members",
						proactive_draft_enabled: true,
						proactive_draft_delay_seconds: 0,
						proactive_draft_label_filters: [],
						proactive_draft_trigger_mode: "flow_completion",
						proactive_draft_trigger_keywords: [],
						proactive_draft_auto_send_first: true,
						proactive_draft_auto_send_max_depth: 2,
					},
				],
				message_drafts: [
					{
						id: "draft-auto-1",
						workspace_id: "ws-1",
						conversation_id: "conv-1",
						metadata: {
							autoSent: true,
							autoSendReason: "flow_completion",
						},
						"metadata->>autoSent": "true",
						proposed_at: "2026-07-02T15:00:00.000Z",
					},
				],
			});

			await processStoredWebhookEventInSupabase(admin, "wh-1");

			expect(
				store.outbox_jobs.some(
					(job) => job.job_type === PROACTIVE_DRAFT_JOB_TYPE,
				),
			).toBe(false);
		}
	});
});
