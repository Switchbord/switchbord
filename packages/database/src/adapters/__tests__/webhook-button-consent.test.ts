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
	journey_run_waits: Row[];
	campaigns: Row[];
	campaign_recipients: Row[];
	tags: Row[];
	contact_tag_links: Row[];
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

const baseStatusWebhookPayload = (status: Row) => ({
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
								wa_id: "15551234567",
							},
						],
						statuses: [
							{
								id: "wamid.outbound.referral",
								status: "sent",
								timestamp: "1711111222",
								...status,
							},
						],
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
		conversation_attributions: [],
		conversation_label_links: [],
		conversation_labels: [],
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
		campaigns: [],
		campaign_recipients: [],
		tags: [],
		contact_tag_links: [],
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
			ilike: vi.fn((column: string, pattern: string) => {
				const matcher = new RegExp(`^${pattern.replace(/%/g, ".*")}$`, "i");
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
					rows.push({
						id: `${table}-${rows.length + 1}`,
						created_at: "2026-04-16T00:00:00.000Z",
						updated_at: "2026-04-16T00:00:00.000Z",
						...entry,
					});
				}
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
	beforeEach(() => {
		broadcastEventMock.mockReset();
		broadcastEventMock.mockResolvedValue(undefined);
		classifyAndTagMessageMock.mockReset();
		classifyAndTagMessageMock.mockResolvedValue(undefined);
	});

	it("records and labels inbound Meta post referrals without queuing ad enrichment", async () => {
		const { admin, store } = buildFakeAdmin({
			type: "text",
			text: { body: "Ciao! Posso ricevere più informazioni in merito?" },
			referral: {
				source_type: "post",
				source_id: "1395529439267406",
				source_url: "https://fb.me/1Yz1XV030z",
				headline: "Richiedi informazioni",
				media_type: "image",
				image_url: "https://scontent.xx.fbcdn.net/v/t45.1600-4/post.jpg",
			},
		});

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(store.conversation_attributions).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				contact_id: "contact-1",
				source_type: "post",
				source_id: "1395529439267406",
				source_url: "https://fb.me/1Yz1XV030z",
				headline: "Richiedi informazioni",
				enrichment_status: "unavailable",
				enrichment_error: "source_type_not_ad",
			}),
		]);
		expect(store.conversation_labels).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				name: "meta",
				color: "#1877F2",
			}),
		]);
		expect(store.conversation_label_links).toEqual([
			expect.objectContaining({
				conversation_id: "conv-1",
				label_id: store.conversation_labels[0]?.id,
			}),
		]);
		expect(
			store.outbox_jobs.some(
				(job) => job.job_type === "ctwa.attribution.enrich",
			),
		).toBe(false);
	});

	it("records and labels status-only Meta referral conversions when Meta omits message referral fields", async () => {
		const { admin, store } = buildFakeAdmin(
			{},
			{
				messages: [
					{
						id: "inbound-origin",
						workspace_id: "ws-1",
						conversation_id: "conv-1",
						channel_id: "ch-1",
						contact_id: "contact-1",
						provider_message_id: "wamid.inbound.origin",
						direction: "inbound",
						status: "delivered",
						body: "Ciao! Posso ricevere più informazioni in merito?",
						payload: {},
						created_at: "2026-06-03T07:06:28.000Z",
						updated_at: "2026-06-03T07:06:28.000Z",
					},
					{
						id: "outbound-referral",
						workspace_id: "ws-1",
						conversation_id: "conv-1",
						channel_id: "ch-1",
						contact_id: "contact-1",
						provider_message_id: "wamid.outbound.referral",
						direction: "outbound",
						status: "queued",
						body: "Buongiorno",
						payload: {},
						error_code: null,
						created_at: "2026-06-03T07:07:32.000Z",
						updated_at: "2026-06-03T07:07:32.000Z",
					},
				],
				webhook_events: [
					{
						id: "wh-1",
						workspace_id: "ws-1",
						channel_id: "ch-1",
						direction: "inbound",
						source: "meta",
						topic: "message_status",
						delivery_id: "delivery-status-1",
						dedupe_key: "meta:delivery-status-1",
						signature_header: "sha256=sig",
						signature_valid: true,
						request_headers: {},
						raw_body: "{}",
						payload: baseStatusWebhookPayload({
							conversation: {
								id: "meta-conversation-1",
								origin: { type: "referral_conversion" },
								expiration_timestamp: "1711369680",
							},
							pricing: {
								billable: false,
								category: "referral_conversion",
								pricing_model: "PMP",
								type: "free_entry_point",
							},
						}),
						processing_status: "queued",
						attempt_count: 1,
						last_error: null,
						received_at: "2026-06-03T07:07:35.000Z",
						processed_at: null,
						dead_letter_at: null,
					},
				],
			},
		);

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(store.conversation_attributions).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				contact_id: "contact-1",
				first_message_id: "inbound-origin",
				source_type: "referral_conversion",
				source_id: "meta-conversation-1",
				headline: "Meta referral conversion",
				enrichment_status: "unavailable",
				enrichment_error: "status_only_referral_conversion_no_message_referral",
				raw_referral: expect.objectContaining({
					source_type: "referral_conversion",
					whatsapp_conversation_id: "meta-conversation-1",
				}),
			}),
		]);
		expect(store.conversation_labels).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				name: "meta",
				color: "#1877F2",
			}),
		]);
		expect(store.conversation_label_links).toEqual([
			expect.objectContaining({
				conversation_id: "conv-1",
				label_id: store.conversation_labels[0]?.id,
			}),
		]);
	});

	it("records generic Meta entry-point context when Meta sends the standard prompt without referral fields", async () => {
		const { admin, store } = buildFakeAdmin({
			type: "text",
			text: {
				body: "Richiedi un preventivo o parla con un consulente di viaggi.",
			},
		});

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(store.conversation_attributions).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				contact_id: "contact-1",
				first_message_id: store.messages[0]?.id,
				source_type: "entrypoint_prompt",
				source_id: "standard-quote-consultant-prompt",
				headline: "Messaggio precompilato Meta",
				ad_body_preview:
					"Richiedi un preventivo o parla con un consulente di viaggi.",
				enrichment_status: "unavailable",
				enrichment_error: "meta_entrypoint_prompt_no_referral_payload",
				raw_referral: expect.objectContaining({
					source_type: "entrypoint_prompt",
					prompt_text:
						"Richiedi un preventivo o parla con un consulente di viaggi.",
				}),
			}),
		]);
		expect(store.conversation_labels).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				name: "meta",
				color: "#1877F2",
			}),
		]);
		expect(store.conversation_label_links).toEqual([
			expect.objectContaining({
				conversation_id: "conv-1",
				label_id: store.conversation_labels[0]?.id,
			}),
		]);
		expect(store.messages[0]?.payload).toMatchObject({
			ctwaReferral: expect.objectContaining({
				sourceType: "entrypoint_prompt",
				headline: "Messaggio precompilato Meta",
			}),
		});
		expect(
			store.outbox_jobs.some(
				(job) => job.job_type === "ctwa.attribution.enrich",
			),
		).toBe(false);
	});

	it("records generic Meta entry-point context when the standard prompt re-enters an existing thread", async () => {
		const { admin, store } = buildFakeAdmin(
			{
				type: "text",
				text: {
					body: "Richiedi un preventivo o parla con un consulente di viaggi.",
				},
			},
			{
				messages: [
					{
						id: "older-inbound",
						workspace_id: "ws-1",
						conversation_id: "conv-1",
						channel_id: "ch-1",
						contact_id: "contact-1",
						provider_message_id: "wamid.older.inbound",
						direction: "inbound",
						status: "delivered",
						body: "Ciao",
						payload: {},
						created_at: "2026-06-02T17:02:39.000Z",
						updated_at: "2026-06-02T17:02:39.000Z",
					},
				],
			},
		);

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(store.conversation_attributions).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				conversation_id: "conv-1",
				contact_id: "contact-1",
				source_type: "entrypoint_prompt",
				source_id: "standard-quote-consultant-prompt",
			}),
		]);
		expect(store.conversation_labels).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				name: "meta",
			}),
		]);
		expect(store.messages.at(-1)?.payload).toMatchObject({
			ctwaReferral: expect.objectContaining({
				sourceType: "entrypoint_prompt",
			}),
		});
	});

	it("does not add generic status-only attribution when a real message referral already exists", async () => {
		const { admin, store } = buildFakeAdmin(
			{},
			{
				messages: [
					{
						id: "inbound-origin",
						workspace_id: "ws-1",
						conversation_id: "conv-1",
						channel_id: "ch-1",
						contact_id: "contact-1",
						provider_message_id: "wamid.inbound.origin",
						direction: "inbound",
						status: "delivered",
						body: "Ciao",
						payload: {
							ctwaReferral: {
								sourceType: "ad",
								sourceId: "ad-1",
							},
						},
						created_at: "2026-06-03T07:06:28.000Z",
						updated_at: "2026-06-03T07:06:28.000Z",
					},
					{
						id: "outbound-referral",
						workspace_id: "ws-1",
						conversation_id: "conv-1",
						channel_id: "ch-1",
						contact_id: "contact-1",
						provider_message_id: "wamid.outbound.referral",
						direction: "outbound",
						status: "queued",
						body: "Buongiorno",
						payload: {},
						error_code: null,
						created_at: "2026-06-03T07:07:32.000Z",
						updated_at: "2026-06-03T07:07:32.000Z",
					},
				],
				conversation_attributions: [
					{
						id: "attrib-ad-1",
						workspace_id: "ws-1",
						conversation_id: "conv-1",
						provider: "meta_whatsapp_cloud",
						source_type: "ad",
						source_id: "ad-1",
						first_message_id: "inbound-origin",
					},
				],
				webhook_events: [
					{
						id: "wh-1",
						workspace_id: "ws-1",
						channel_id: "ch-1",
						direction: "inbound",
						source: "meta",
						topic: "message_status",
						delivery_id: "delivery-status-1",
						dedupe_key: "meta:delivery-status-1",
						signature_header: "sha256=sig",
						signature_valid: true,
						request_headers: {},
						raw_body: "{}",
						payload: baseStatusWebhookPayload({
							conversation: {
								id: "meta-conversation-1",
								origin: { type: "referral_conversion" },
							},
						}),
						processing_status: "queued",
						attempt_count: 1,
						last_error: null,
						received_at: "2026-06-03T07:07:35.000Z",
						processed_at: null,
						dead_letter_at: null,
					},
				],
			},
		);

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(store.conversation_attributions).toEqual([
			expect.objectContaining({
				id: "attrib-ad-1",
				source_type: "ad",
				source_id: "ad-1",
			}),
		]);
	});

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

	it("records an explicit opt-out for the marketing opt-out campaign button when source campaign is resolved", async () => {
		const { admin, store } = buildFakeAdmin(
			{
				type: "button",
				context: { id: "wamid.outbound" },
				button: {
					payload: "marketing_opt_out",
					text: "Non contattatemi",
				},
			},
			{
				campaigns: [
					{
						id: "campaign-1",
						workspace_id: "ws-1",
						metadata: {
							responseRoutes: {
								marketing_opt_out: {
									label: "Non contattatemi",
									actions: [
										{ type: "record_opt_out", reason: "marketing_button" },
									],
								},
							},
						},
					},
				],
				campaign_recipients: [
					{
						id: "recipient-1",
						workspace_id: "ws-1",
						campaign_id: "campaign-1",
						contact_id: "contact-1",
						message_id: "outbound-1",
						metadata: {},
						responded_at: null,
						response_button_id: null,
						response_button_title: null,
						response_inbound_message_id: null,
					},
				],
				messages: [
					{
						id: "outbound-1",
						workspace_id: "ws-1",
						contact_id: "contact-1",
						provider_message_id: "wamid.outbound",
						direction: "outbound",
						payload: {
							campaignId: "campaign-1",
							campaignRecipientId: "recipient-1",
						},
					},
				],
			},
		);

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(store.campaign_recipients[0]?.metadata).toMatchObject({
			response: { buttonId: "marketing_opt_out" },
		});
		expect(store.consent_events).toEqual([
			expect.objectContaining({
				event_type: "opted_out",
				source: "campaign_button",
				metadata: expect.objectContaining({
					buttonId: "marketing_opt_out",
					campaignId: "campaign-1",
					campaignRecipientId: "recipient-1",
				}),
			}),
		]);
		expect(store.contacts[0]).toMatchObject({
			subscriber_status: "unsubscribed",
			consent_state: "opted_out",
		});
	});

	it("records an explicit opt-out for the marketing opt-out campaign button when source campaign is unresolved", async () => {
		const { admin, store } = buildFakeAdmin({
			type: "button",
			context: { id: "wamid.missing" },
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
					campaignId: null,
					campaignRecipientId: null,
					sourceResolution: "unknown_source",
				}),
			}),
		]);
		expect(store.contacts[0]).toMatchObject({
			subscriber_status: "unsubscribed",
			consent_state: "opted_out",
		});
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
		expect(store.conversations[0]?.archived_at).toBeNull();
	});

	it("archives free-text STOP only when the friendly acknowledgement was already queued", async () => {
		const { admin, store } = buildFakeAdmin(
			{
				type: "text",
				text: { body: "STOP" },
			},
			{
				messages: [
					{
						id: "ack-1",
						workspace_id: "ws-1",
						conversation_id: "conv-1",
						contact_id: "contact-1",
						direction: "outbound",
						body: "Nessun problema, grazie per averci avvisato. Se più avanti vorrete valutare qualche proposta, siamo qui.",
						created_at: new Date().toISOString(),
					},
				],
			},
		);

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(store.contacts[0]?.subscriber_status).toBe("unsubscribed");
		expect(store.conversations[0]?.archived_at).toEqual(expect.any(String));
	});
});
