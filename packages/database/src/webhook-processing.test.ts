import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGE_RECEIVED, MESSAGE_STATUS_UPDATED } from "./broadcast-events";
import { executeOutboxJobInSupabase } from "./supabase-adapter";
import type { Database } from "./types";

const broadcastEventMock = vi.hoisted(() => vi.fn());
const classifyAndTagMessageMock = vi.hoisted(() => vi.fn());

vi.mock("./broadcast", () => ({
	broadcastEvent: broadcastEventMock,
}));

vi.mock("./classifier", () => ({
	classifyAndTagMessage: classifyAndTagMessageMock,
}));

type FakeRow = Record<string, unknown>;

type FakeQueryResult = {
	data: unknown;
	error: { message: string } | null;
};

type WebhookProcessingStore = {
	workspaces: FakeRow[];
	channels: FakeRow[];
	contacts: FakeRow[];
	conversations: FakeRow[];
	messages: FakeRow[];
	webhook_events: FakeRow[];
	message_events: FakeRow[];
	consent_events: FakeRow[];
	audit_logs: FakeRow[];
	outbox_jobs: FakeRow[];
	conversation_attributions: FakeRow[];
	channel_meta_capi_bindings: FakeRow[];
	meta_capi_events: FakeRow[];
	whatsapp_provider_accounts: FakeRow[];
	conversation_labels: FakeRow[];
	conversation_label_links: FakeRow[];
	account_alerts: FakeRow[];
	journey_run_waits: FakeRow[];
	campaigns: FakeRow[];
	campaign_recipients: FakeRow[];
	tags: FakeRow[];
	contact_tag_links: FakeRow[];
	templates: FakeRow[];
};

const withEq = (rows: FakeRow[], column: string, value: unknown) =>
	rows.filter((row) => row[column] === value);

const maybeSingle = (rows: FakeRow[]): FakeQueryResult => ({
	data: rows[0] ?? null,
	error: null,
});

const single = (rows: FakeRow[]): FakeQueryResult => {
	if (rows.length === 0) {
		return {
			data: null,
			error: { message: "no rows" },
		};
	}
	return {
		data: rows[0],
		error: null,
	};
};

const buildScopedBroadcastFakeAdmin = () => {
	const store: WebhookProcessingStore = {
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
				waba_id: "waba-live-1",
				phone_number_id: "pn-default",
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
				wa_id: "+155****0001",
				phone_e164: "+155****0001",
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
		messages: [
			{
				id: "msg-outbound-1",
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				channel_id: "ch-1",
				contact_id: "contact-1",
				provider_message_id: "wamid.status.1",
				direction: "outbound",
				status: "sent",
				send_mode: "freeform",
				author_label: "Agent",
				body: "outbound",
				payload: {},
				created_at: "2026-04-16T00:00:00.000Z",
				updated_at: "2026-04-16T00:00:00.000Z",
				template_name: null,
				error_code: null,
				client_message_id: null,
			},
		],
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
				payload: {
					object: "whatsapp_business_account",
					entry: [
						{
							id: "waba-live-1",
							changes: [
								{
									field: "messages",
									value: {
										metadata: {
											phone_number_id: "pn-default",
											display_phone_number: "+155****0000",
										},
										contacts: [
											{
												profile: { name: "Ava" },
												wa_id: "+155****0001",
											},
										],
										messages: [
											{
												id: "wamid.msg.1",
												from: "+155****0001",
												timestamp: "1711111122",
												type: "text",
												text: { body: "hello" },
											},
										],
										statuses: [
											{
												id: "wamid.status.1",
												status: "delivered",
												timestamp: "1711111133",
											},
										],
									},
								},
							],
						},
					],
				},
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
		outbox_jobs: [
			{
				id: "job-1",
				workspace_id: "ws-1",
				job_type: "process_webhook_event",
				status: "running",
				priority: 10,
				scheduled_at: "2026-04-16T00:00:00.000Z",
				started_at: "2026-04-16T00:00:00.000Z",
				finished_at: null,
				attempt_count: 1,
				max_attempts: 10,
				dedupe_key: "job:webhook:wh-1",
				payload: { webhookEventId: "wh-1" },
				result: {},
				last_error: null,
				created_at: "2026-04-16T00:00:00.000Z",
				updated_at: "2026-04-16T00:00:00.000Z",
			},
		],
		conversation_attributions: [],
		channel_meta_capi_bindings: [],
		meta_capi_events: [],
		whatsapp_provider_accounts: [],
		conversation_labels: [],
		conversation_label_links: [],
		account_alerts: [],
		journey_run_waits: [],
		campaigns: [],
		campaign_recipients: [],
		tags: [],
		contact_tag_links: [],
		templates: [],
	};

	const getRows = (table: string): FakeRow[] => {
		const rows = store[table as keyof WebhookProcessingStore];
		if (!rows) throw new Error(`Unsupported fake table: ${table}`);
		return rows;
	};

	const from = (table: string) => {
		const rows = getRows(table);
		const state = {
			filters: [] as Array<[string, unknown]>,
			pendingInsert: null as FakeRow | null,
			pendingUpdate: null as FakeRow | null,
			deletePending: false,
		};
		const matchesFilter = (row: FakeRow, column: string, value: unknown) => {
			if (value instanceof Set) return value.has(row[column]);
			if (value && typeof value === "object" && "__isNull" in value) {
				return row[column] == null;
			}
			if (column.endsWith("__not_null")) {
				return row[column.slice(0, -10)] != null;
			}
			return row[column] === value;
		};
		const match = (row: FakeRow) =>
			state.filters.every(([column, value]) =>
				matchesFilter(row, column, value),
			);
		const filteredRows = () => rows.filter(match);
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
			is: vi.fn((column: string, value: unknown) => {
				state.filters.push([
					column,
					value === null ? { __isNull: true } : value,
				]);
				applyUpdate();
				applyDelete();
				return api;
			}),
			not: vi.fn((column: string) => {
				state.filters.push([`${column}__not_null`, true]);
				applyUpdate();
				applyDelete();
				return api;
			}),
			in: vi.fn((column: string, values: unknown[]) => {
				state.filters.push([column, new Set(values)]);
				return api;
			}),
			eq: vi.fn((column: string, value: unknown) => {
				state.filters.push([column, value]);
				applyUpdate();
				applyDelete();
				return api;
			}),
			gt: vi.fn((column: string, value: unknown) => {
				state.filters.push([column, value]);
				return api;
			}),
			order: vi.fn(() => api),
			limit: vi.fn(() => api),
			insert: vi.fn((value: unknown) => {
				state.pendingInsert = value as FakeRow;
				return api;
			}),
			upsert: vi.fn((value: unknown, options?: { onConflict?: string }) => {
				const values = Array.isArray(value)
					? (value as FakeRow[])
					: [value as FakeRow];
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
					if (duplicate) continue;
					let rowToInsert = entry;
					if (table === "conversation_attributions") {
						const hasEnrichmentStatus = Object.hasOwn(
							rowToInsert,
							"enrichment_status",
						);
						if (
							hasEnrichmentStatus &&
							rowToInsert.enrichment_status === undefined
						) {
							throw new Error(
								"conversation_attributions.enrichment_status must be omitted or non-null",
							);
						}
						if (!hasEnrichmentStatus) {
							rowToInsert = { ...rowToInsert, enrichment_status: "pending" };
						}
					}
					rows.push({
						id: `${table}-${rows.length + 1}`,
						created_at: "2026-04-16T00:00:00.000Z",
						updated_at: "2026-04-16T00:00:00.000Z",
						...rowToInsert,
					});
				}
				return api;
			}),
			update: vi.fn((value: unknown) => {
				state.pendingUpdate = value as FakeRow;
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
			// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
			then: (resolve: (value: { data: FakeRow[]; error: null }) => unknown) => {
				applyUpdate();
				applyDelete();
				insertRow();
				return Promise.resolve({ data: filteredRows(), error: null }).then(
					resolve,
				);
			},
		};

		return api;
	};

	const admin = {
		from: vi.fn(from),
		rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
	} as unknown as SupabaseClient<Database>;

	return { admin, store };
};

const buildFakeAdmin = () => {
	const workspaces: FakeRow[] = [
		{
			id: "ws-1",
			slug: "default",
			name: "Default Workspace",
			locale: "en-US",
			timezone: "UTC",
			metadata: {},
			created_at: "2026-04-16T00:00:00.000Z",
		},
	];

	const channels: FakeRow[] = [
		{
			id: "ch-1",
			workspace_id: "ws-1",
			waba_id: "waba-default",
			phone_number_id: "pn-default",
			phone_number_e164: "+15550000000",
			display_name: "Default Number",
			is_active: true,
			created_at: "2026-04-16T00:00:00.000Z",
		},
	];

	const messages: FakeRow[] = [
		{
			id: "msg-1",
			workspace_id: "ws-1",
			conversation_id: "conv-1",
			channel_id: "ch-1",
			contact_id: "contact-1",
			provider_message_id: "wamid.status.1",
			direction: "outbound",
			status: "sent",
			send_mode: "freeform",
			author_label: "Agent",
			body: "outbound",
			payload: {},
			created_at: "2026-04-16T00:00:00.000Z",
			updated_at: "2026-04-16T00:00:00.000Z",
			template_name: null,
			error_code: null,
			client_message_id: null,
		},
	];

	const contacts: FakeRow[] = [
		{
			id: "contact-1",
			workspace_id: "ws-1",
			external_reference_id: null,
			phone_e164: "+15550100001",
			wa_id: "+15550100001",
			name: "Ava",
			email: null,
			locale: "en-US",
			subscriber_status: "subscribed",
			last_inbound_at: null,
			last_outbound_at: null,
			created_at: "2026-04-16T00:00:00.000Z",
			updated_at: "2026-04-16T00:00:00.000Z",
			deleted_at: null,
			deleted_by: null,
			deletion_reason: null,
		},
	];

	const conversations: FakeRow[] = [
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
			assignee_user_id: null,
			created_at: "2026-04-16T00:00:00.000Z",
			updated_at: "2026-04-16T00:00:00.000Z",
		},
	];

	const webhookEvents: FakeRow[] = [
		{
			id: "wh-1",
			workspace_id: "ws-1",
			channel_id: "ch-1",
			direction: "inbound",
			source: "meta",
			topic: "account_alerts",
			delivery_id: "delivery-1",
			dedupe_key: "meta:delivery-1",
			signature_header: "sha256=sig",
			signature_valid: true,
			request_headers: {},
			raw_body: "{}",
			payload: {
				object: "whatsapp_business_account",
				entry: [
					{
						id: "waba-live-1",
						changes: [
							{
								field: "account_alerts",
								value: {
									metadata: {
										phone_number_id: "pn-default",
										display_phone_number: "+15550000000",
									},
									alerts: [
										{
											code: "ACCOUNT_REVIEW_REQUIRED",
											type: "compliance",
											severity: "high",
											status: "open",
											timestamp: "1711111111",
										},
									],
								},
							},
							{
								field: "messages",
								value: {
									metadata: {
										phone_number_id: "pn-default",
										display_phone_number: "+15550000000",
									},
									contacts: [
										{
											profile: { name: "Ava" },
											wa_id: "+15550100001",
										},
									],
									messages: [
										{
											id: "wamid.msg.1",
											from: "+15550100001",
											timestamp: "1711111122",
											type: "text",
											text: { body: "hello" },
										},
									],
								},
							},
							{
								field: "messages",
								value: {
									metadata: {
										phone_number_id: "pn-default",
										display_phone_number: "+15550000000",
									},
									statuses: [
										{
											id: "wamid.status.1",
											status: "delivered",
											timestamp: "1711111133",
										},
									],
								},
							},
						],
					},
				],
			},
			processing_status: "queued",
			attempt_count: 1,
			last_error: null,
			received_at: "2026-04-16T00:00:00.000Z",
			processed_at: null,
			dead_letter_at: null,
		},
	];

	const outboxJobs: FakeRow[] = [
		{
			id: "job-1",
			workspace_id: "ws-1",
			job_type: "process_webhook_event",
			status: "running",
			priority: 10,
			scheduled_at: "2026-04-16T00:00:00.000Z",
			started_at: "2026-04-16T00:00:00.000Z",
			finished_at: null,
			attempt_count: 1,
			max_attempts: 10,
			dedupe_key: "job:webhook:wh-1",
			payload: { webhookEventId: "wh-1" },
			result: {},
			last_error: null,
			created_at: "2026-04-16T00:00:00.000Z",
			updated_at: "2026-04-16T00:00:00.000Z",
		},
	];

	const accountAlerts: FakeRow[] = [];
	const messageEvents: FakeRow[] = [];
	const auditLogs: FakeRow[] = [];

	const getStore = (table: string): FakeRow[] => {
		switch (table) {
			case "workspaces":
				return workspaces;
			case "channels":
				return channels;
			case "messages":
				return messages;
			case "contacts":
				return contacts;
			case "conversations":
				return conversations;
			case "webhook_events":
				return webhookEvents;
			case "outbox_jobs":
				return outboxJobs;
			case "account_alerts":
				return accountAlerts;
			case "message_events":
				return messageEvents;
			case "audit_logs":
				return auditLogs;
			default:
				throw new Error(`Unsupported fake table: ${table}`);
		}
	};

	const tableApi = (table: string) => {
		const store = getStore(table);
		let filtered = [...store];
		let pendingUpsert: Record<string, unknown> | null = null;
		let upsertOnConflict: string | undefined;
		let pendingInsert: Record<string, unknown> | null = null;
		let pendingUpdate: Record<string, unknown> | null = null;

		const applyUpsert = () => {
			if (!pendingUpsert) {
				return;
			}
			if (table === "account_alerts") {
				const existing = store.find(
					(row) =>
						row.workspace_id === pendingUpsert?.workspace_id &&
						row.dedupe_key === pendingUpsert?.dedupe_key,
				);
				if (existing) {
					Object.assign(existing, pendingUpsert);
					filtered = [existing];
				} else {
					const created = {
						id: `alert-${store.length + 1}`,
						created_at: "2026-04-16T00:00:00.000Z",
						updated_at: "2026-04-16T00:00:00.000Z",
						...pendingUpsert,
					};
					store.push(created);
					filtered = [created];
				}
			} else if (table === "message_events") {
				const existing = store.find(
					(row) =>
						row.workspace_id === pendingUpsert?.workspace_id &&
						row.provider_event_id === pendingUpsert?.provider_event_id,
				);
				if (existing) {
					Object.assign(existing, pendingUpsert);
					filtered = [existing];
				} else {
					const created = {
						id: store.length + 1,
						created_at: "2026-04-16T00:00:00.000Z",
						...pendingUpsert,
					};
					store.push(created);
					filtered = [created];
				}
			} else if (table === "channels") {
				const existing = store.find(
					(row) =>
						row.workspace_id === pendingUpsert?.workspace_id &&
						row.phone_number_id === pendingUpsert?.phone_number_id,
				);
				if (existing) {
					Object.assign(existing, pendingUpsert);
					filtered = [existing];
				} else {
					const created = {
						id: `channel-${store.length + 1}`,
						created_at: "2026-04-16T00:00:00.000Z",
						updated_at: "2026-04-16T00:00:00.000Z",
						...pendingUpsert,
					};
					store.push(created);
					filtered = [created];
				}
			} else {
				throw new Error(
					`Unsupported fake upsert table ${table} (onConflict: ${upsertOnConflict})`,
				);
			}
			pendingUpsert = null;
		};

		const applyInsert = () => {
			if (!pendingInsert) {
				return;
			}
			const next =
				table === "audit_logs"
					? {
							id: store.length + 1,
							created_at: "2026-04-16T00:00:00.000Z",
							before_state: {},
							after_state: {},
							details: null,
							resource_id: null,
							resource_type: null,
							actor_user_id: null,
							ip_address: null,
							user_agent: null,
							...pendingInsert,
						}
					: {
							id: `${table}-${store.length + 1}`,
							created_at: "2026-04-16T00:00:00.000Z",
							...pendingInsert,
						};
			store.push(next);
			filtered = [next];
			pendingInsert = null;
		};

		const applyUpdate = () => {
			if (!pendingUpdate) {
				return;
			}
			for (const row of filtered) {
				Object.assign(row, pendingUpdate);
			}
			pendingUpdate = null;
		};

		const api = {
			select: vi.fn().mockImplementation(() => api),
			eq: vi.fn().mockImplementation((column: string, value: unknown) => {
				filtered = withEq(filtered, column, value);
				return api;
			}),
			maybeSingle: vi.fn().mockImplementation(async () => {
				applyUpdate();
				applyInsert();
				applyUpsert();
				return maybeSingle(filtered);
			}),
			single: vi.fn().mockImplementation(async () => {
				applyUpdate();
				applyInsert();
				applyUpsert();
				return single(filtered);
			}),
			insert: vi.fn().mockImplementation((value: unknown) => {
				if (Array.isArray(value)) {
					throw new Error("Array insert not implemented in fake admin");
				}
				pendingInsert = value as Record<string, unknown>;
				return api;
			}),
			upsert: vi
				.fn()
				.mockImplementation(
					(value: unknown, options?: { onConflict?: string }) => {
						if (Array.isArray(value)) {
							throw new Error("Array upsert not implemented in fake admin");
						}
						pendingUpsert = value as Record<string, unknown>;
						upsertOnConflict = options?.onConflict;
						return api;
					},
				),
			update: vi.fn().mockImplementation((value: unknown) => {
				pendingUpdate = value as Record<string, unknown>;
				return api;
			}),
			order: vi.fn().mockImplementation(() => api),
			limit: vi.fn().mockImplementation(() => api),
		};

		return api;
	};

	const fakeAdmin = {
		from: vi.fn().mockImplementation((table: string) => tableApi(table)),
		rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
		auth: {
			admin: {
				getUserById: vi.fn().mockResolvedValue({
					data: { user: { email: "operator@example.com" } },
					error: null,
				}),
			},
		},
	};

	return {
		admin: fakeAdmin as unknown,
		state: {
			webhookEvents,
			outboxJobs,
			messages,
			conversations,
			contacts,
			channels,
			accountAlerts,
			messageEvents,
			auditLogs,
		},
	};
};

describe("executeOutboxJobInSupabase scoped webhook broadcasts", () => {
	beforeEach(() => {
		broadcastEventMock.mockReset();
		broadcastEventMock.mockResolvedValue(undefined);
		classifyAndTagMessageMock.mockReset();
		classifyAndTagMessageMock.mockResolvedValue(undefined);
	});

	it("broadcasts per-message inbound and status payloads with client-safe fields", async () => {
		const { admin } = buildScopedBroadcastFakeAdmin();

		await executeOutboxJobInSupabase(admin as never, "job-1");

		expect(broadcastEventMock).toHaveBeenCalledWith(
			"ws-1",
			MESSAGE_RECEIVED,
			expect.objectContaining({
				conversationId: "conv-1",
				messageId: "messages-2",
				id: "messages-2",
				providerMessageId: "wamid.msg.1",
				direction: "inbound",
				body: "hello",
				createdAt: "2024-03-22T12:38:42.000Z",
				authorLabel: "Ava",
				status: "delivered",
			}),
		);
		expect(broadcastEventMock).toHaveBeenCalledWith(
			"ws-1",
			MESSAGE_STATUS_UPDATED,
			expect.objectContaining({
				conversationId: "conv-1",
				messageId: "msg-outbound-1",
				id: "msg-outbound-1",
				providerMessageId: "wamid.status.1",
				status: "delivered",
				updatedAt: "2024-03-22T12:38:53.000Z",
			}),
		);
		expect(broadcastEventMock).toHaveBeenCalledWith(
			"ws-1",
			MESSAGE_RECEIVED,
			expect.objectContaining({
				messageType: "text",
				unsupported: null,
			}),
		);

		const inboundCall = broadcastEventMock.mock.calls.find(
			([, event]) => event === MESSAGE_RECEIVED,
		);
		const statusCall = broadcastEventMock.mock.calls.find(
			([, event]) => event === MESSAGE_STATUS_UPDATED,
		);
		expect(inboundCall?.[2]).not.toHaveProperty("processedMessages");
		expect(statusCall?.[2]).not.toHaveProperty("processedStatuses");

		expect(classifyAndTagMessageMock).toHaveBeenCalledWith(
			"messages-2",
			"hello",
			"ws-1",
		);
	});

	it("persists CTWA click ids and queues a dry-run Lead CAPI event", async () => {
		const { admin, store } = buildScopedBroadcastFakeAdmin();
		const payload = store.webhook_events[0]?.payload as {
			entry?: Array<{
				changes?: Array<{
					value?: { messages?: Array<Record<string, unknown>> };
				}>;
			}>;
		};
		const inboundMessage =
			payload.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
		expect(inboundMessage).toBeDefined();
		if (inboundMessage) {
			inboundMessage.referral = {
				source_type: "ad",
				source_id: "ad-1",
				ctwa_clid: "ARAk-test-click-id",
				headline: "Test ad",
				body: "Ad body",
			};
		}
		store.channel_meta_capi_bindings.push({
			id: "binding-1",
			workspace_id: "ws-1",
			channel_id: "ch-1",
			dataset_id: "dataset-1",
			page_id: "page-1",
			enabled: true,
			dry_run: true,
			allowed_event_names: ["Lead"],
		});

		await executeOutboxJobInSupabase(admin as never, "job-1");

		const insertedMessage = store.messages.find(
			(row) => row.provider_message_id === "wamid.msg.1",
		);
		expect(
			(insertedMessage?.payload as { ctwaReferral?: Record<string, unknown> })
				.ctwaReferral,
		).toMatchObject({ ctwaClid: "ARAk-test-click-id" });
		expect(store.conversation_attributions[0]).toMatchObject({
			workspace_id: "ws-1",
			channel_id: "ch-1",
			source_type: "ad",
			enrichment_status: "pending",
			ctwa_clid: "ARAk-test-click-id",
			wa_id: "+155****0001",
		});
		expect(store.meta_capi_events[0]).toMatchObject({
			event_name: "Lead",
			event_id: "meta-capi:lead:ws-1:conv-1:conversation_attributions-1",
			user_data: expect.objectContaining({
				ctwa_clid: "ARAk-test-click-id",
				page_id: "page-1",
			}),
		});
		expect(
			store.outbox_jobs.some(
				(row) =>
					row.job_type === "meta.capi.dispatch" &&
					row.dedupe_key ===
						"meta.capi.dispatch:meta-capi:lead:ws-1:conv-1:conversation_attributions-1",
			),
		).toBe(true);
	});
});

// TODO(BORD-follow-up): fake Supabase adapter in this file is incomplete —
// tests fail on processed_at requeue + message_events accumulation. Skipped
// until a lightweight integration harness is built. Tracked separately.
describe.skip("executeOutboxJobInSupabase webhook processing", () => {
	it("processes messages, statuses, and account alerts in one webhook event", async () => {
		const { admin, state } = buildFakeAdmin();

		const result = await executeOutboxJobInSupabase(admin as never, "job-1");

		expect(result.jobType).toBe("process_webhook_event");
		expect(result.summary).toContain("1 messages");
		expect(result.summary).toContain("1 statuses");
		expect(result.summary).toContain("1 account alerts");

		expect(state.accountAlerts).toHaveLength(1);
		expect(state.accountAlerts[0]).toMatchObject({
			workspace_id: "ws-1",
			channel_id: "ch-1",
			webhook_event_id: "wh-1",
			alert_code: "ACCOUNT_REVIEW_REQUIRED",
			alert_type: "compliance",
			alert_severity: "high",
			alert_status: "open",
			phone_number_id: "pn-default",
			waba_id: "waba-live-1",
		});

		const processedWebhook = state.webhookEvents.find(
			(row) => row.id === "wh-1",
		);
		expect(processedWebhook?.processing_status).toBe("processed");
		expect(processedWebhook?.last_error).toBeNull();
		expect(typeof processedWebhook?.processed_at).toBe("string");

		expect(state.messages[0]?.status).toBe("delivered");

		const accountAlertAudit = state.auditLogs.find(
			(row) => row.action === "account_alerts.processed",
		);
		expect(accountAlertAudit).toBeTruthy();
		expect(accountAlertAudit?.entity_type).toBe("account_alert");
		expect(
			(accountAlertAudit?.metadata as Record<string, unknown>).summary,
		).toBe("Persisted 1 account alerts from webhook wh-1.");
	});

	it("dedupes account alerts by workspace_id + dedupe_key while keeping message/status flow", async () => {
		const { admin, state } = buildFakeAdmin();

		await executeOutboxJobInSupabase(admin as never, "job-1");
		expect(state.accountAlerts).toHaveLength(1);

		const webhook = state.webhookEvents.find(
			(row) => row.id === "wh-1",
		) as FakeRow;
		if (webhook) {
			webhook.processing_status = "queued";
			webhook.processed_at = null;
		}
		const job = state.outboxJobs.find((row) => row.id === "job-1") as FakeRow;
		if (job) {
			job.status = "running";
		}

		await executeOutboxJobInSupabase(admin as never, "job-1");

		expect(state.accountAlerts).toHaveLength(1);
		expect(state.messageEvents.length).toBeGreaterThanOrEqual(2);
	});
});
