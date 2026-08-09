// BORD-1008: when a conversation has inbound_blocked_at set, inbound webhooks
// must settle as processed without downloading media, writing message body
// content, inflating unread, unarchiving, or enqueueing agent/proactive jobs.

import { PROACTIVE_DRAFT_JOB_TYPE } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../../../types";
import { processStoredWebhookEventInSupabase } from "../webhook";

const broadcastEventMock = vi.hoisted(() => vi.fn());
const classifyAndTagMessageMock = vi.hoisted(() => vi.fn());
const downloadMetaMediaMock = vi.hoisted(() => vi.fn());
const uploadIncomingMediaMock = vi.hoisted(() => vi.fn());

vi.mock("../../broadcast", () => ({
	broadcastEvent: broadcastEventMock,
}));

vi.mock("../../classifier", () => ({
	classifyAndTagMessage: classifyAndTagMessageMock,
}));

vi.mock("@repo/whatsapp", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@repo/whatsapp")>();
	return {
		...actual,
		downloadMetaMedia: downloadMetaMediaMock,
	};
});

vi.mock("../media", () => ({
	uploadIncomingMedia: uploadIncomingMediaMock,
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

const imageMessage = (id = "wamid.blocked.image.1"): Row => ({
	id,
	from: "15551234567",
	timestamp: "1711111500",
	type: "image",
	image: {
		id: "meta-media-blocked-1",
		mime_type: "image/jpeg",
		sha256: "abc123sha",
		caption: "do not download me",
	},
});

const textMessage = (id = "wamid.unblocked.text.1"): Row => ({
	id,
	from: "15551234567",
	timestamp: "1711111600",
	type: "text",
	text: { body: "hello after unblock" },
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

const buildFakeAdmin = (
	message: Row,
	seed: Partial<Store> = {},
	options: { inboundBlockedAt?: string | null } = {},
) => {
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
				auto_reply_mode: "draft",
				auto_reply_agent_id: "agent-1",
				created_at: "2026-04-16T00:00:00.000Z",
				updated_at: "2026-04-16T00:00:00.000Z",
			},
		],
		contacts: [
			{
				id: "contact-1",
				workspace_id: "ws-1",
				wa_id: "15551234567",
				phone_e164: "+155****4567",
				name: "Salvo",
				subscriber_status: "subscribed",
				consent_state: "opted_in",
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
				archived_at: "2026-06-29T00:00:00.000Z",
				closed_at: "2026-06-29T00:00:00.000Z",
				inbound_blocked_at: options.inboundBlockedAt ?? null,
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
				proactive_draft_trigger_mode: "all_inbound",
				proactive_draft_trigger_keywords: [],
				proactive_draft_auto_send_first: false,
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
			orderColumn: null as string | null,
			orderAscending: true,
			limitCount: null as number | null,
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
				if (column.endsWith("__notNull")) {
					const actualColumn = column.slice(0, -9);
					return row[actualColumn] != null;
				}
				return matchesFilter(row, column, value);
			});
		const filteredRows = () => {
			let result = rows.filter(matchWithComparable);
			if (state.orderColumn) {
				const col = state.orderColumn;
				const asc = state.orderAscending;
				result = [...result].sort((a, b) => {
					const av = String(a[col] ?? "");
					const bv = String(b[col] ?? "");
					return asc ? av.localeCompare(bv) : bv.localeCompare(av);
				});
			}
			if (state.limitCount != null) {
				result = result.slice(0, state.limitCount);
			}
			return result;
		};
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
			not: vi.fn((column: string, op: string, value: unknown) => {
				if (op === "is" && value === null) {
					state.filters.push([`${column}__notNull`, true]);
				}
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
			order: vi.fn((column: string, opts?: { ascending?: boolean }) => {
				state.orderColumn = column;
				state.orderAscending = opts?.ascending !== false;
				return api;
			}),
			limit: vi.fn((count: number) => {
				state.limitCount = count;
				return api;
			}),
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

describe("processStoredWebhookEventInSupabase — BORD-1008 inbound blocked", () => {
	beforeEach(() => {
		broadcastEventMock.mockReset();
		broadcastEventMock.mockResolvedValue(undefined);
		classifyAndTagMessageMock.mockReset();
		classifyAndTagMessageMock.mockResolvedValue(undefined);
		downloadMetaMediaMock.mockReset();
		downloadMetaMediaMock.mockResolvedValue({
			buffer: Buffer.from("fake-image-bytes"),
			mimeType: "image/jpeg",
			sha256: "abc123sha",
			fileSize: 16,
		});
		uploadIncomingMediaMock.mockReset();
		uploadIncomingMediaMock.mockResolvedValue({
			publicUrl: "https://storage.example/blocked.jpg",
			bucket: "message-media",
			s3Key: "ws-1/blocked.jpg",
		});
	});

	it("blocks inbound media: zero download/upload, no message body row, no cascade, settles processed", async () => {
		const { admin, store } = buildFakeAdmin(
			imageMessage(),
			{},
			{
				inboundBlockedAt: "2026-07-01T00:00:00.000Z",
			},
		);
		const unreadBefore = store.conversations[0]?.unread_count;
		const archivedBefore = store.conversations[0]?.archived_at;
		const consentBefore = store.contacts[0]?.consent_state;
		const subscriberBefore = store.contacts[0]?.subscriber_status;

		const result = await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(downloadMetaMediaMock).not.toHaveBeenCalled();
		expect(uploadIncomingMediaMock).not.toHaveBeenCalled();
		expect(classifyAndTagMessageMock).not.toHaveBeenCalled();
		expect(broadcastEventMock).not.toHaveBeenCalled();

		// No normal inbound message row with customer body/media URLs.
		expect(store.messages).toHaveLength(0);
		expect(store.outbox_jobs.some((job) => job.job_type === "agent.run")).toBe(
			false,
		);
		expect(
			store.outbox_jobs.some(
				(job) => job.job_type === PROACTIVE_DRAFT_JOB_TYPE,
			),
		).toBe(false);
		expect(store.consent_events).toHaveLength(0);
		expect(store.contacts[0]?.consent_state).toBe(consentBefore);
		expect(store.contacts[0]?.subscriber_status).toBe(subscriberBefore);
		expect(store.conversations[0]?.unread_count).toBe(unreadBefore);
		expect(store.conversations[0]?.archived_at).toBe(archivedBefore);

		// Bounded forensics evidence without raw customer content.
		const blockedEvidence = store.audit_logs.filter(
			(row) =>
				row.action === "inbound.blocked" ||
				row.action === "conversation.inbound_blocked_message",
		);
		expect(blockedEvidence.length).toBeGreaterThanOrEqual(1);
		const evidence = blockedEvidence[0] as Row;
		const blob = JSON.stringify(evidence);
		expect(blob).toContain("wamid.blocked.image.1");
		expect(blob).toContain("image");
		expect(blob).not.toContain("do not download me");
		expect(blob).not.toContain("meta-media-blocked-1");
		expect(blob).not.toContain("https://");

		// Webhook settles processed so Meta does not retry.
		expect(store.webhook_events[0]?.processing_status).toBe("processed");
		expect(result.processedMessages).toBe(0);
		expect(result.blockedMessages).toBe(1);
		expect(result.duplicateMessages).toBe(0);
	});

	it("is idempotent for a repeated blocked provider message id", async () => {
		const message = imageMessage("wamid.blocked.dup.1");
		const { admin, store } = buildFakeAdmin(
			message,
			{},
			{
				inboundBlockedAt: "2026-07-01T00:00:00.000Z",
			},
		);

		await processStoredWebhookEventInSupabase(admin, "wh-1");
		// Reset webhook event to queued to simulate a Meta retry of the same delivery.
		store.webhook_events[0] = {
			...store.webhook_events[0],
			id: "wh-2",
			processing_status: "queued",
			processed_at: null,
			delivery_id: "delivery-2",
			dedupe_key: "meta:delivery-2",
		};

		await processStoredWebhookEventInSupabase(admin, "wh-2");

		expect(downloadMetaMediaMock).not.toHaveBeenCalled();
		expect(store.messages).toHaveLength(0);
		expect(store.webhook_events[0]?.processing_status).toBe("processed");
		// Evidence retained; no content cascade on either pass.
		expect(
			store.outbox_jobs.some(
				(job) => job.job_type === PROACTIVE_DRAFT_JOB_TYPE,
			),
		).toBe(false);
	});

	it("leaves the unblocked path unchanged (message persisted, cascade eligible)", async () => {
		const { admin, store } = buildFakeAdmin(
			textMessage(),
			{},
			{
				inboundBlockedAt: null,
			},
		);

		await processStoredWebhookEventInSupabase(admin, "wh-1");

		expect(store.messages.length).toBeGreaterThanOrEqual(1);
		expect(store.messages[0]?.body).toContain("hello after unblock");
		expect(store.conversations[0]?.unread_count).toBeGreaterThanOrEqual(1);
		// Archived conversation is unarchived on normal inbound.
		expect(store.conversations[0]?.archived_at).toBeNull();
		expect(store.webhook_events[0]?.processing_status).toBe("processed");
	});
});
