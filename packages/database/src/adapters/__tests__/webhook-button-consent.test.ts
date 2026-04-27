import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import type { Database } from "../../../types";
import { processStoredWebhookEventInSupabase } from "../webhook";

type Row = Record<string, unknown>;

interface Store {
	workspaces: Row[];
	channels: Row[];
	contacts: Row[];
	conversations: Row[];
	messages: Row[];
	webhook_events: Row[];
	message_events: Row[];
	consent_events: Row[];
	audit_logs: Row[];
	outbox_jobs: Row[];
	journey_run_waits: Row[];
}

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
								profile: { name: "Ava" },
								wa_id: "15551234567",
							},
						],
						messages: [
							{
								id: "wamid.inbound",
								from: "15551234567",
								timestamp: "1711111122",
								...message,
							},
						],
					},
				},
			],
		},
	],
});

const buildFakeAdmin = (message: Row) => {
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
		contacts: [
			{
				id: "contact-1",
				workspace_id: "ws-1",
				wa_id: "15551234567",
				phone_e164: "+15551234567",
				name: "Ava",
				subscriber_status: "subscribed",
				created_at: "2026-04-16T00:00:00.000Z",
				updated_at: "2026-04-16T00:00:00.000Z",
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
				service_window_closes_at: "2026-04-17T00:00:00.000Z",
				last_message_at: "2026-04-16T00:00:00.000Z",
				unread_count: 0,
				tags: [],
				created_at: "2026-04-16T00:00:00.000Z",
				updated_at: "2026-04-16T00:00:00.000Z",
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
				received_at: "2026-04-16T00:00:00.000Z",
				processed_at: null,
				dead_letter_at: null,
			},
		],
		message_events: [],
		consent_events: [],
		audit_logs: [],
		outbox_jobs: [],
		journey_run_waits: [
			{
				id: "wait-1",
				workspace_id: "ws-1",
				contact_id: "contact-1",
				journey_run_id: "run-1",
				resume_node_id: "node-2",
				expected_type: "button",
				expires_at: "2999-01-01T00:00:00.000Z",
			},
		],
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
		const match = (row: Row) =>
			state.filters.every(([column, value]) => row[column] === value);
		const matchWithComparable = (row: Row) =>
			state.filters.every(([column, value]) => {
				if (column.endsWith("__gt")) {
					const actualColumn = column.slice(0, -4);
					return String(row[actualColumn] ?? "") > String(value ?? "");
				}
				return row[column] === value;
			});
		const filteredRows = () => rows.filter(matchWithComparable);
		const insertRow = () => {
			if (!state.pendingInsert) return null;
			const created = {
				id: `${table}-${rows.length + 1}`,
				created_at: "2026-04-16T00:00:00.000Z",
				updated_at: "2026-04-16T00:00:00.000Z",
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
			order: vi.fn(() => api),
			limit: vi.fn(() => api),
			insert: vi.fn((value: unknown) => {
				state.pendingInsert = value as Row;
				return api;
			}),
			upsert: vi.fn((value: unknown) => {
				state.pendingInsert = value as Row;
				return api;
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

describe("processStoredWebhookEventInSupabase — button replies and consent safety", () => {
	it("does not record a free-text STOP opt-out for a template quick reply and queues normalized buttonId", async () => {
		const { admin, store } = buildFakeAdmin({
			type: "button",
			button: {
				payload: "futura_not_booked",
				text: "Non ancora",
			},
		});

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(store.consent_events).toHaveLength(0);
		expect(store.outbox_jobs).toEqual([
			expect.objectContaining({
				job_type: "journey.resume",
				payload: expect.objectContaining({
					buttonId: "futura_not_booked",
					text: "Non ancora",
				}),
			}),
		]);
		expect(store.messages[0]?.payload).toMatchObject({
			buttonId: "futura_not_booked",
			buttonTitle: "Non ancora",
			replyKind: "template_button",
		});
	});

	it("records an explicit opt-out for the marketing opt-out campaign button", async () => {
		const { admin, store } = buildFakeAdmin({
			type: "button",
			button: {
				payload: "marketing_opt_out",
				text: "Non contattatemi",
			},
		});

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(store.consent_events).toEqual([
			expect.objectContaining({
				event_type: "opted_out",
				source: "campaign_button",
				metadata: expect.objectContaining({
					buttonId: "marketing_opt_out",
				}),
			}),
		]);
		expect(store.contacts[0]?.subscriber_status).toBe("unsubscribed");
	});

	it("still records an opt-out for free-text STOP", async () => {
		const { admin, store } = buildFakeAdmin({
			type: "text",
			text: { body: "STOP" },
		});

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(store.consent_events).toEqual([
			expect.objectContaining({
				event_type: "opted_out",
				source: "keyword",
			}),
		]);
		expect(store.contacts[0]?.subscriber_status).toBe("unsubscribed");
	});
});
