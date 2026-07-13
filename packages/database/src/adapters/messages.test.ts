import { describe, expect, it } from "vitest";
import type { Json, Row as SupabaseRow } from "../../types";
import {
	appendOutboundMessageInSupabase,
	applyProviderStatusUpdate,
	failMessageDispatchInSupabase,
	findOrCreateOutboundConversationInSupabase,
	loadMessageDispatchContext,
	recordInboundReactionInSupabase,
	resolveServiceWindowState,
	softDeleteMessageInSupabase,
} from "./messages";

type Row = Record<string, unknown>;

type FakeDb = {
	audit_logs: Row[];
	campaign_recipients: Row[];
	channels: Row[];
	contacts: Row[];
	conversations: Row[];
	message_drafts: Row[];
	message_events: Row[];
	messages: Row[];
	outbox_jobs: Row[];
	templates: Row[];
	template_versions: Row[];
};

const baseTimestamp = "2026-04-28T10:00:00.000Z";

const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		audit_logs: [],
		campaign_recipients: [],
		channels: [],
		contacts: [],
		conversations: [],
		message_drafts: [],
		message_events: [],
		messages: [],
		outbox_jobs: [],
		templates: [],
		template_versions: [],
		...seed,
	};
	const idCounters: Record<string, number> = {};

	const nextId = (table: string) => {
		idCounters[table] = (idCounters[table] ?? 0) + 1;
		return `${table}-${idCounters[table]}`;
	};

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private orderBy: { column: string; ascending: boolean } | null = null;
		private limitCount: number | null = null;
		private rangeStart = 0;

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		neq(column: string, value: unknown) {
			this.filters.push((row) => row[column] !== value);
			return this;
		}

		like(column: string, pattern: string) {
			const regex = new RegExp(
				`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`,
			);
			this.filters.push((row) => regex.test(String(row[column] ?? "")));
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			const valueSet = new Set(values);
			this.filters.push((row) => valueSet.has(row[column]));
			return this;
		}

		order(column: string, options: { ascending?: boolean } = {}) {
			this.orderBy = { column, ascending: options.ascending ?? true };
			return this;
		}

		limit(count: number) {
			this.limitCount = count;
			return this;
		}

		range(start: number, end: number) {
			this.rangeStart = start;
			this.limitCount = Math.max(0, end - start + 1);
			return this;
		}

		insert(row: Row | Row[]) {
			const entries = Array.isArray(row) ? row : [row];
			if (this.table === "messages") {
				const duplicate = entries.find(
					(entry) =>
						entry.client_message_id &&
						db.messages.some(
							(message) =>
								message.workspace_id === entry.workspace_id &&
								message.client_message_id === entry.client_message_id,
						),
				);
				if (duplicate) {
					return new MutationQuery([], {
						message: "duplicate key value violates unique constraint",
					});
				}
			}
			const inserted = entries.map((entry) => ({
				id: entry.id ?? nextId(String(this.table)),
				created_at: entry.created_at ?? baseTimestamp,
				updated_at: entry.updated_at ?? baseTimestamp,
				...entry,
			}));
			db[this.table].push(...inserted);
			return new MutationQuery(inserted);
		}

		upsert(row: Row | Row[], options?: { onConflict?: string }) {
			const upserted: Row[] = [];
			for (const entry of Array.isArray(row) ? row : [row]) {
				const existing =
					this.table === "message_events" &&
					options?.onConflict === "workspace_id,provider_event_id"
						? db.message_events.find(
								(event) =>
									event.workspace_id === entry.workspace_id &&
									event.provider_event_id === entry.provider_event_id,
							)
						: undefined;
				if (existing) {
					Object.assign(existing, entry);
					upserted.push(existing);
					continue;
				}
				const inserted = {
					id: entry.id ?? nextId(String(this.table)),
					created_at: entry.created_at ?? baseTimestamp,
					updated_at: entry.updated_at ?? baseTimestamp,
					...entry,
				};
				db[this.table].push(inserted);
				upserted.push(inserted);
			}
			return new MutationQuery(upserted);
		}

		update(patch: Row) {
			return new UpdateQuery(this.table, this.filters, patch);
		}

		maybeSingle() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		single() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.rows(), error: null }).then(resolve);
		}

		private rows() {
			let rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.orderBy) {
				const { column, ascending } = this.orderBy;
				rows = [...rows].sort((left, right) => {
					const leftValue = String(left[column] ?? "");
					const rightValue = String(right[column] ?? "");
					return ascending
						? leftValue.localeCompare(rightValue)
						: rightValue.localeCompare(leftValue);
				});
			}
			if (this.limitCount !== null) {
				rows = rows.slice(this.rangeStart, this.rangeStart + this.limitCount);
			}
			return rows;
		}
	}

	class MutationQuery {
		constructor(
			private readonly rows: Row[],
			private readonly error: { message: string } | null = null,
		) {}

		select() {
			return this;
		}

		single() {
			return Promise.resolve({
				data: this.error ? null : (this.rows[0] ?? null),
				error: this.error,
			});
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutation builders are awaitable in adapter tests.
		then(
			resolve: (value: {
				data: Row[];
				error: { message: string } | null;
			}) => unknown,
		) {
			return Promise.resolve({ data: this.rows, error: this.error }).then(
				resolve,
			);
		}
	}

	class UpdateQuery {
		private filters: Array<(row: Row) => boolean>;

		constructor(
			private readonly table: keyof FakeDb,
			filters: Array<(row: Row) => boolean>,
			private readonly patch: Row,
		) {
			this.filters = [...filters];
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		neq(column: string, value: unknown) {
			this.filters.push((row) => row[column] !== value);
			return this;
		}

		like(column: string, pattern: string) {
			const regex = new RegExp(
				`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`,
			);
			this.filters.push((row) => regex.test(String(row[column] ?? "")));
			return this;
		}

		select() {
			return this;
		}

		maybeSingle() {
			return Promise.resolve({ data: this.apply()[0] ?? null, error: null });
		}

		single() {
			return Promise.resolve({ data: this.apply()[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutation builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.apply(), error: null }).then(resolve);
		}

		private apply() {
			const updated: Row[] = [];
			for (const row of db[this.table]) {
				if (this.filters.every((filter) => filter(row))) {
					Object.assign(row, this.patch);
					updated.push(row);
				}
			}
			return updated;
		}
	}

	return {
		db,
		admin: {
			from(table: keyof FakeDb) {
				if (!(table in db)) {
					throw new Error(`missing fake table: ${String(table)}`);
				}
				return new Query(table);
			},
		},
	};
};

const createCampaignMessage = (overrides: Row = {}): Row => ({
	id: "msg-1",
	workspace_id: "ws-1",
	conversation_id: "conversation-1",
	channel_id: "channel-1",
	contact_id: "contact-1",
	provider_message_id: "wamid.campaign.1",
	direction: "outbound",
	status: "accepted",
	send_mode: "template",
	author_label: "Campaign",
	body: "Campaign message",
	payload: {
		campaignId: "campaign-1",
		campaignRecipientId: "recipient-1",
	},
	created_at: baseTimestamp,
	updated_at: baseTimestamp,
	template_name: "futura_initial_campaign",
	error_code: null,
	client_message_id: "client-message-1",
	...overrides,
});

const createCampaignRecipient = (overrides: Row = {}): Row => ({
	id: "recipient-1",
	workspace_id: "ws-1",
	campaign_id: "campaign-1",
	contact_id: "contact-1",
	message_id: null,
	status: "accepted",
	error_code: null,
	error_message: null,
	attempt_count: 1,
	last_attempt_at: baseTimestamp,
	delivered_at: null,
	read_at: null,
	failed_at: null,
	created_at: baseTimestamp,
	updated_at: baseTimestamp,
	...overrides,
});

const createContact = (overrides: Row = {}): Row => ({
	id: "contact-1",
	workspace_id: "ws-1",
	phone_e164: "+155****4567",
	subscriber_status: "subscribed",
	...overrides,
});

const createChannel = (overrides: Row = {}): Row => ({
	id: "channel-1",
	workspace_id: "ws-1",
	provider: "meta_whatsapp_cloud",
	channel_type: "production",
	phone_number_id: "phone-channel-1",
	phone_number_e164: "+155****0001",
	waba_id: "waba-1",
	is_active: true,
	created_at: baseTimestamp,
	updated_at: baseTimestamp,
	...overrides,
});

const createTemplate = (overrides: Row = {}): Row => ({
	id: "template-1",
	workspace_id: "ws-1",
	channel_id: "channel-1",
	name: "approved_template",
	locale: "it",
	category: "utility",
	status: "approved",
	workspace_hidden: false,
	components: [],
	variables: [],
	preview: "",
	last_synced_at: baseTimestamp,
	created_at: baseTimestamp,
	updated_at: baseTimestamp,
	...overrides,
});

const createTemplateVersion = (overrides: Row = {}): Row => ({
	id: "template-version-1",
	workspace_id: "ws-1",
	template_id: "template-1",
	channel_id: "channel-1",
	version_number: 1,
	content_hash: "0123456789abcdef0123456789abcdef",
	source: "meta",
	components: [],
	variables: [],
	preview: "Versioned preview",
	category: "utility",
	locale: "it",
	status: "approved",
	meta_template_id: "meta-template-1",
	source_metadata: {},
	submitted_at: null,
	approved_at: baseTimestamp,
	created_at: baseTimestamp,
	updated_at: baseTimestamp,
	...overrides,
});

const createConversation = (overrides: Row = {}): Row => ({
	id: "conversation-1",
	workspace_id: "ws-1",
	channel_id: "channel-1",
	contact_id: "contact-1",
	status: "open",
	service_window_state: "template_only",
	service_window_closes_at: null,
	last_message_at: baseTimestamp,
	...overrides,
});

const createQueuedTemplateMessage = (overrides: Row = {}): Row => ({
	id: "message-1",
	workspace_id: "ws-1",
	conversation_id: "conversation-1",
	channel_id: "channel-1",
	contact_id: "contact-1",
	client_message_id: "client-message-1",
	direction: "outbound",
	status: "queued",
	send_mode: "template",
	author_label: "Operator",
	body: "Template message",
	template_name: "approved_template",
	payload: { templateLocale: "it" },
	created_at: baseTimestamp,
	updated_at: baseTimestamp,
	error_code: null,
	provider_message_id: null,
	...overrides,
});

describe("softDeleteMessageInSupabase", () => {
	it("marks a message deleted without removing the database row", async () => {
		const { admin, db } = createFakeAdmin({
			messages: [
				createCampaignMessage({
					id: "message-soft-delete-1",
					conversation_id: "conversation-1",
					payload: { body: "Keep row" },
				}),
			],
		});

		const result = await softDeleteMessageInSupabase(admin as never, {
			workspaceId: "ws-1",
			conversationId: "conversation-1",
			messageId: "message-soft-delete-1",
			deletedBy: "user-1",
			deletedAt: "2026-04-28T10:10:00.000Z",
		});

		expect(db.messages).toHaveLength(1);
		expect(db.messages[0]).toMatchObject({
			id: "message-soft-delete-1",
			payload: {
				body: "Keep row",
				deletedAt: "2026-04-28T10:10:00.000Z",
				deletedBy: "user-1",
			},
		});
		expect(result).toMatchObject({
			id: "message-soft-delete-1",
			meta: {
				deletedAt: "2026-04-28T10:10:00.000Z",
				deletedBy: "user-1",
			},
		});
	});
});

describe("appendOutboundMessageInSupabase unsubscribe acknowledgements", () => {
	it("queues outbound reaction dispatch against the referenced provider message id", async () => {
		const { admin, db } = createFakeAdmin({
			channels: [createChannel()],
			contacts: [createContact()],
			conversations: [createConversation({ service_window_state: "open" })],
			messages: [
				createCampaignMessage({
					id: "target-message",
					provider_message_id: "wamid.target.1",
					conversation_id: "conversation-1",
				}),
			],
		});

		const result = await appendOutboundMessageInSupabase(
			admin as never,
			"conversation-1",
			{
				body: "👍",
				sendMode: "reaction",
				reactionTargetMessageId: "target-message",
			},
			"ws-1",
		);

		expect(result?.sendMode).toBeUndefined();
		expect(db.messages).toHaveLength(2);
		expect(db.messages[1]).toMatchObject({
			send_mode: "reaction",
			body: "👍",
			payload: {
				reactionTargetMessageId: "target-message",
				reactionTargetProviderMessageId: "wamid.target.1",
				reactionEmoji: "👍",
			},
		});
		expect(db.outbox_jobs[0]).toMatchObject({
			job_type: "message.reaction.dispatch",
			payload: {
				reactionTargetMessageId: "target-message",
				reactionTargetProviderMessageId: "wamid.target.1",
				reactionEmoji: "👍",
			},
		});
	});

	it("rejects outbound reactions when a supplied provider target does not match the scoped message", async () => {
		const { admin } = createFakeAdmin({
			channels: [createChannel()],
			contacts: [createContact()],
			conversations: [createConversation({ service_window_state: "open" })],
			messages: [
				createCampaignMessage({
					id: "target-message",
					provider_message_id: "wamid.target.1",
					conversation_id: "conversation-1",
				}),
			],
		});

		await expect(
			appendOutboundMessageInSupabase(
				admin as never,
				"conversation-1",
				{
					body: "👍",
					sendMode: "reaction",
					reactionTargetMessageId: "target-message",
					reactionTargetProviderMessageId: "wamid.attacker",
				},
				"ws-1",
			),
		).rejects.toThrow("reaction_target_provider_message_id_mismatch");
	});

	it("persists the transactional opt-out acknowledgement override in message payload", async () => {
		const { admin, db } = createFakeAdmin({
			channels: [createChannel()],
			contacts: [
				createContact({
					subscriber_status: "unsubscribed",
					consent_state: "opted_out",
				}),
			],
			conversations: [createConversation()],
		});

		await appendOutboundMessageInSupabase(
			admin as never,
			"conversation-1",
			{
				body: "Nessun problema, grazie per averci avvisato.",
				sendMode: "freeform",
				allowUnsubscribedTransactionalAck: true,
			},
			"ws-1",
		);

		expect(db.messages[0]?.payload).toMatchObject({
			allowUnsubscribedTransactionalAck: true,
		});
	});
});

describe("resolveServiceWindowState", () => {
	it("keeps Meta status conversation expirations in seconds open while in the future", () => {
		const expiresAtSeconds = Math.floor(Date.now() / 1000) + 24 * 60 * 60;

		expect(resolveServiceWindowState(String(expiresAtSeconds))).toBe("open");
	});

	it("keeps ISO conversation expirations open while in the future", () => {
		const expiresAtIso = new Date(
			Date.now() + 24 * 60 * 60 * 1000,
		).toISOString();

		expect(resolveServiceWindowState(expiresAtIso)).toBe("open");
	});
});

describe("loadMessageDispatchContext", () => {
	it("uses the message-pinned template version instead of mutable current template state", async () => {
		const { admin } = createFakeAdmin({
			channels: [createChannel()],
			contacts: [createContact()],
			conversations: [createConversation()],
			messages: [
				createQueuedTemplateMessage({
					template_version_id: "template-version-old",
					payload: {
						templateLocale: "it",
						templateVersionId: "template-version-old",
					},
				}),
			],
			templates: [
				createTemplate({
					current_version_id: "template-version-new",
					status: "paused",
					locale: "en_US",
				}),
			],
			template_versions: [
				createTemplateVersion({
					id: "template-version-old",
					version_number: 1,
					locale: "it",
					status: "approved",
					category: "utility",
				}),
				createTemplateVersion({
					id: "template-version-new",
					version_number: 2,
					locale: "en_US",
					status: "paused",
					category: "marketing",
				}),
			],
		});
		const job = {
			id: "job-1",
			workspace_id: "ws-1",
			payload: {
				messageId: "message-1",
				templateLocale: "it",
				templateVersionId: "template-version-old",
			} as Json,
		} as SupabaseRow<"outbox_jobs">;

		const context = await loadMessageDispatchContext(admin as never, job);

		expect(context.message.template_version_id).toBe("template-version-old");
		expect(context.templateVersion?.id).toBe("template-version-old");
		expect(context.template?.status).toBe("approved");
		expect(context.template?.locale).toBe("it");
		expect(context.template?.category).toBe("utility");
	});

	it("fails closed when the only matching template belongs to a different WABA", async () => {
		const { admin } = createFakeAdmin({
			channels: [
				createChannel({ id: "channel-a", waba_id: "waba-a" }),
				createChannel({
					id: "channel-b",
					waba_id: "waba-b",
					phone_number_id: "phone-channel-b",
				}),
			],
			contacts: [createContact()],
			conversations: [createConversation({ channel_id: "channel-b" })],
			messages: [
				createQueuedTemplateMessage({
					channel_id: "channel-b",
					template_name: "shared_template",
					payload: { templateLocale: "it" },
				}),
			],
			templates: [
				createTemplate({
					id: "template-a",
					channel_id: "channel-a",
					name: "shared_template",
					locale: "it",
					updated_at: "2026-04-28T11:00:00.000Z",
				}),
			],
		});
		const job = {
			id: "job-1",
			workspace_id: "ws-1",
			payload: { messageId: "message-1", templateLocale: "it" } as Json,
		} as SupabaseRow<"outbox_jobs">;

		await expect(
			loadMessageDispatchContext(admin as never, job),
		).rejects.toThrow(
			"load template for dispatch shared_template: missing data",
		);
	});

	it("allows a template scoped to another phone channel under the same WABA", async () => {
		const { admin } = createFakeAdmin({
			channels: [
				createChannel({ id: "channel-a", waba_id: "waba-shared" }),
				createChannel({
					id: "channel-b",
					waba_id: "waba-shared",
					phone_number_id: "phone-channel-b",
				}),
			],
			contacts: [createContact()],
			conversations: [createConversation({ channel_id: "channel-b" })],
			messages: [
				createQueuedTemplateMessage({
					channel_id: "channel-b",
					template_name: "shared_template",
					payload: { templateLocale: "it" },
				}),
			],
			templates: [
				createTemplate({
					id: "template-a",
					channel_id: "channel-a",
					name: "shared_template",
					locale: "it",
				}),
			],
		});
		const job = {
			id: "job-1",
			workspace_id: "ws-1",
			payload: { messageId: "message-1", templateLocale: "it" } as Json,
		} as SupabaseRow<"outbox_jobs">;

		const context = await loadMessageDispatchContext(admin as never, job);

		expect(context.channel.id).toBe("channel-b");
		expect(context.template?.id).toBe("template-a");
	});

	it("fails closed when the selected channel has no WABA", async () => {
		const { admin } = createFakeAdmin({
			channels: [createChannel({ waba_id: "" })],
			contacts: [createContact()],
			conversations: [createConversation()],
			messages: [createQueuedTemplateMessage()],
			templates: [createTemplate()],
		});
		const job = {
			id: "job-1",
			workspace_id: "ws-1",
			payload: { messageId: "message-1", templateLocale: "it" } as Json,
		} as SupabaseRow<"outbox_jobs">;

		await expect(
			loadMessageDispatchContext(admin as never, job),
		).rejects.toThrow("template_waba_required");
	});
});

describe("findOrCreateOutboundConversationInSupabase", () => {
	it("returns an existing closed/template-only conversation without opening or extending it", async () => {
		const { admin, db } = createFakeAdmin({
			contacts: [createContact()],
			channels: [createChannel()],
			conversations: [
				{
					id: "conv-closed",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					status: "open",
					unread_count: 7,
					service_window_state: "template_only",
					service_window_closes_at: "2026-04-27T10:00:00.000Z",
					last_message_at: "2026-04-27T09:00:00.000Z",
				},
			],
		});

		const result = await findOrCreateOutboundConversationInSupabase(
			admin as never,
			{
				workspaceId: "ws-1",
				channelId: "channel-1",
				contactId: "contact-1",
			},
		);

		expect(result.id).toBe("conv-closed");
		expect(db.conversations).toHaveLength(1);
		expect(db.conversations[0]).toMatchObject({
			unread_count: 7,
			service_window_state: "template_only",
			service_window_closes_at: "2026-04-27T10:00:00.000Z",
			last_message_at: "2026-04-27T09:00:00.000Z",
		});
	});

	it("creates a missing outbound conversation without opening a service window", async () => {
		const { admin, db } = createFakeAdmin({
			contacts: [createContact()],
			channels: [createChannel()],
		});

		const result = await findOrCreateOutboundConversationInSupabase(
			admin as never,
			{
				workspaceId: "ws-1",
				channelId: "channel-1",
				contactId: "contact-1",
			},
		);

		expect(result).toMatchObject({
			workspace_id: "ws-1",
			channel_id: "channel-1",
			contact_id: "contact-1",
			unread_count: 0,
			service_window_state: "template_only",
			service_window_closes_at: null,
		});
		expect(db.conversations).toHaveLength(1);
	});

	it("scopes lookup by workspace, channel, and contact", async () => {
		const { admin, db } = createFakeAdmin({
			contacts: [createContact()],
			channels: [createChannel()],
			conversations: [
				{
					id: "conv-other-channel",
					workspace_id: "ws-1",
					channel_id: "channel-2",
					contact_id: "contact-1",
					unread_count: 3,
					service_window_state: "open",
					service_window_closes_at: "2026-04-28T10:00:00.000Z",
					last_message_at: "2026-04-27T09:00:00.000Z",
				},
			],
		});

		const result = await findOrCreateOutboundConversationInSupabase(
			admin as never,
			{
				workspaceId: "ws-1",
				channelId: "channel-1",
				contactId: "contact-1",
			},
		);

		expect(result.id).not.toBe("conv-other-channel");
		expect(db.conversations).toHaveLength(2);
		expect(db.conversations[0]).toMatchObject({
			id: "conv-other-channel",
			unread_count: 3,
			service_window_state: "open",
			service_window_closes_at: "2026-04-28T10:00:00.000Z",
		});
	});

	it("rejects contacts outside the caller workspace", async () => {
		const { admin } = createFakeAdmin({
			contacts: [createContact({ workspace_id: "ws-2" })],
			channels: [createChannel()],
		});

		await expect(
			findOrCreateOutboundConversationInSupabase(admin as never, {
				workspaceId: "ws-1",
				channelId: "channel-1",
				contactId: "contact-1",
			}),
		).rejects.toThrow("contact_not_found");
	});
});

describe("message provider status reconciliation", () => {
	it("syncs delivered provider statuses into campaign_recipients using campaign payload identity", async () => {
		const deliveredAt = "2026-04-28T10:05:00.000Z";
		const { admin, db } = createFakeAdmin({
			messages: [createCampaignMessage()],
			campaign_recipients: [createCampaignRecipient()],
		});

		await expect(
			applyProviderStatusUpdate(admin as never, "ws-1", {
				providerMessageId: "wamid.campaign.1",
				status: "delivered",
				timestamp: deliveredAt,
				raw: { id: "wamid.campaign.1", status: "delivered" },
			}),
		).resolves.toMatchObject({
			messageId: "msg-1",
			conversationId: "conversation-1",
			providerMessageId: "wamid.campaign.1",
			status: "delivered",
			updatedAt: deliveredAt,
		});

		expect(db.messages[0]).toMatchObject({ status: "delivered" });
		expect(db.campaign_recipients[0]).toMatchObject({
			status: "delivered",
			message_id: "msg-1",
			delivered_at: deliveredAt,
			read_at: null,
			failed_at: null,
		});
	});

	it("keeps conversations open when Meta status sends a future Unix-second expiration", async () => {
		const deliveredAt = "2026-04-28T10:05:00.000Z";
		const expirationSeconds = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
		const { admin, db } = createFakeAdmin({
			messages: [createCampaignMessage()],
			campaign_recipients: [createCampaignRecipient()],
			conversations: [
				createConversation({
					service_window_state: "template_only",
					service_window_closes_at: null,
				}),
			],
		});

		await applyProviderStatusUpdate(admin as never, "ws-1", {
			providerMessageId: "wamid.campaign.1",
			status: "delivered",
			timestamp: deliveredAt,
			conversationExpiration: String(expirationSeconds),
			raw: {
				id: "wamid.campaign.1",
				status: "delivered",
				conversation: { expiration_timestamp: String(expirationSeconds) },
			},
		});

		expect(db.conversations[0]).toMatchObject({
			service_window_state: "open",
			service_window_closes_at: new Date(
				expirationSeconds * 1000,
			).toISOString(),
		});
	});

	it("keeps duplicate and out-of-order provider statuses idempotent for campaign recipients", async () => {
		const deliveredAt = "2026-04-28T10:05:00.000Z";
		const readAt = "2026-04-28T10:06:00.000Z";
		const olderDeliveredAt = "2026-04-28T10:04:00.000Z";
		const { admin, db } = createFakeAdmin({
			messages: [createCampaignMessage()],
			campaign_recipients: [createCampaignRecipient()],
		});

		await applyProviderStatusUpdate(admin as never, "ws-1", {
			providerMessageId: "wamid.campaign.1",
			status: "delivered",
			timestamp: deliveredAt,
			raw: { id: "wamid.campaign.1", status: "delivered" },
		});
		await applyProviderStatusUpdate(admin as never, "ws-1", {
			providerMessageId: "wamid.campaign.1",
			status: "delivered",
			timestamp: deliveredAt,
			raw: { id: "wamid.campaign.1", status: "delivered" },
		});
		await applyProviderStatusUpdate(admin as never, "ws-1", {
			providerMessageId: "wamid.campaign.1",
			status: "read",
			timestamp: readAt,
			raw: { id: "wamid.campaign.1", status: "read" },
		});
		await applyProviderStatusUpdate(admin as never, "ws-1", {
			providerMessageId: "wamid.campaign.1",
			status: "delivered",
			timestamp: olderDeliveredAt,
			raw: { id: "wamid.campaign.1", status: "delivered" },
		});

		expect(db.messages[0]).toMatchObject({
			status: "read",
			updated_at: readAt,
		});
		expect(db.campaign_recipients[0]).toMatchObject({
			status: "read",
			delivered_at: deliveredAt,
			read_at: readAt,
		});
	});

	it("marks campaign recipients failed with provider error details", async () => {
		const failedAt = "2026-04-28T10:07:00.000Z";
		const { admin, db } = createFakeAdmin({
			messages: [createCampaignMessage({ status: "sent" })],
			campaign_recipients: [createCampaignRecipient({ status: "sent" })],
		});

		await applyProviderStatusUpdate(admin as never, "ws-1", {
			providerMessageId: "wamid.campaign.1",
			status: "failed",
			timestamp: failedAt,
			errorCode: "131047",
			raw: {
				id: "wamid.campaign.1",
				status: "failed",
				errors: [{ message: "Message expired before delivery" }],
			},
		});

		expect(db.campaign_recipients[0]).toMatchObject({
			status: "failed",
			failed_at: failedAt,
			error_code: "131047",
			error_message: "Message expired before delivery",
		});
	});

	it("finds campaign recipients by message id when payload only has campaign scope", async () => {
		const deliveredAt = "2026-04-28T10:05:00.000Z";
		const { admin, db } = createFakeAdmin({
			messages: [
				createCampaignMessage({
					payload: { campaignId: "campaign-1" },
				}),
			],
			campaign_recipients: [
				createCampaignRecipient({
					message_id: "msg-1",
				}),
			],
		});

		await applyProviderStatusUpdate(admin as never, "ws-1", {
			providerMessageId: "wamid.campaign.1",
			status: "delivered",
			timestamp: deliveredAt,
			raw: { id: "wamid.campaign.1", status: "delivered" },
		});

		expect(db.campaign_recipients[0]).toMatchObject({
			status: "delivered",
			delivered_at: deliveredAt,
		});
	});

	it("marks an accepted campaign recipient failed when message.dispatch fails", async () => {
		const { admin, db } = createFakeAdmin({
			messages: [createCampaignMessage()],
			campaign_recipients: [createCampaignRecipient({ message_id: "msg-1" })],
		});
		const job = {
			id: "job-1",
			workspace_id: "ws-1",
			payload: {
				messageId: "msg-1",
				campaignId: "campaign-1",
				campaignRecipientId: "recipient-1",
			} as Json,
		} as SupabaseRow<"outbox_jobs">;

		await failMessageDispatchInSupabase(
			admin as never,
			job,
			"template_not_approved",
		);

		expect(db.messages[0]).toMatchObject({
			status: "failed",
			error_code: "template_not_approved",
		});
		expect(db.campaign_recipients[0]).toMatchObject({
			status: "failed",
			error_code: "template_not_approved",
			error_message: "template_not_approved",
		});
		expect(db.campaign_recipients[0]?.failed_at).toEqual(expect.any(String));
	});

	it("records inbound reaction events against the referenced provider message", async () => {
		const { admin, db } = createFakeAdmin({
			messages: [
				createCampaignMessage({
					id: "target-message",
					provider_message_id: "wamid.target.1",
				}),
			],
		});

		await recordInboundReactionInSupabase(admin as never, {
			workspaceId: "ws-1",
			reactionProviderMessageId: "wamid.reaction.1",
			targetProviderMessageId: "wamid.target.1",
			emoji: "👍",
			timestamp: "2026-04-28T10:05:00.000Z",
			raw: {
				type: "reaction",
				reaction: { message_id: "wamid.target.1", emoji: "👍" },
			},
		});

		expect(db.message_events).toHaveLength(1);
		expect(db.message_events[0]).toMatchObject({
			workspace_id: "ws-1",
			message_id: "target-message",
			event_type: "provider.reaction",
			provider_event_id: "wamid.reaction.1:reaction:wamid.target.1",
			payload: {
				reactionProviderMessageId: "wamid.reaction.1",
				targetProviderMessageId: "wamid.target.1",
				emoji: "👍",
				removed: false,
			},
		});
	});

	it("scopes message dispatch failure updates to the outbox job workspace", async () => {
		const { admin, db } = createFakeAdmin({
			messages: [
				createCampaignMessage({ workspace_id: "ws-2" }),
				createCampaignMessage({
					id: "msg-2",
					workspace_id: "ws-1",
					provider_message_id: "wamid.campaign.2",
				}),
			],
			campaign_recipients: [
				createCampaignRecipient({ message_id: "msg-1", workspace_id: "ws-2" }),
			],
		});
		const job = {
			id: "job-1",
			workspace_id: "ws-1",
			payload: { messageId: "msg-1" } as Json,
		} as SupabaseRow<"outbox_jobs">;

		await failMessageDispatchInSupabase(
			admin as never,
			job,
			"channel_inactive",
		);

		expect(db.messages[0]).toMatchObject({
			workspace_id: "ws-2",
			status: "accepted",
			error_code: null,
		});
		expect(db.campaign_recipients[0]).toMatchObject({
			workspace_id: "ws-2",
			status: "accepted",
			error_code: null,
		});
		expect(db.message_events).toHaveLength(0);
	});

	it("does not touch campaign recipients for non-campaign messages", async () => {
		const { admin, db } = createFakeAdmin({
			messages: [
				createCampaignMessage({
					id: "msg-non-campaign",
					provider_message_id: "wamid.non.campaign",
					payload: {},
				}),
			],
			campaign_recipients: [
				createCampaignRecipient({
					id: "recipient-other-workspace",
					workspace_id: "ws-2",
					message_id: "msg-non-campaign",
				}),
			],
		});

		await applyProviderStatusUpdate(admin as never, "ws-1", {
			providerMessageId: "wamid.non.campaign",
			status: "delivered",
			timestamp: "2026-04-28T10:05:00.000Z",
			raw: { id: "wamid.non.campaign", status: "delivered" },
		});

		expect(db.messages[0]).toMatchObject({ status: "delivered" });
		expect(db.campaign_recipients[0]).toMatchObject({
			workspace_id: "ws-2",
			status: "accepted",
			delivered_at: null,
		});
	});
});

describe("appendOutboundMessageInSupabase", () => {
	it("pins template sends to the immutable current template version at enqueue time", async () => {
		const { admin, db } = createFakeAdmin({
			channels: [createChannel()],
			contacts: [createContact()],
			conversations: [createConversation()],
			templates: [
				createTemplate({
					current_version_id: "template-version-old",
					name: "approved_template",
					locale: "it",
				}),
			],
			template_versions: [
				createTemplateVersion({
					id: "template-version-old",
					version_number: 1,
				}),
				createTemplateVersion({
					id: "template-version-new",
					version_number: 2,
					status: "approved",
				}),
			],
		});

		const result = await appendOutboundMessageInSupabase(
			admin as never,
			"conversation-1",
			{
				body: "Approved template",
				sendMode: "template",
				templateName: "approved_template",
				templateLocale: "it",
				clientMessageId: "template-send-1",
			},
			"ws-1",
		);

		expect(result?.templateName).toBe("approved_template");
		expect(db.messages[0]).toMatchObject({
			template_version_id: "template-version-old",
			payload: expect.objectContaining({
				templateVersionId: "template-version-old",
			}),
		});
		expect(db.outbox_jobs[0]?.payload).toEqual(
			expect.objectContaining({
				templateVersionId: "template-version-old",
			}),
		);

		db.templates[0].current_version_id = "template-version-new";
		const context = await loadMessageDispatchContext(
			admin as never,
			db.outbox_jobs[0] as SupabaseRow<"outbox_jobs">,
		);

		expect(context.message.template_version_id).toBe("template-version-old");
		expect(context.templateVersion?.id).toBe("template-version-old");
	});

	it("returns an existing outbound message for the same client message id", async () => {
		const { admin, db } = createFakeAdmin({
			channels: [createChannel()],
			contacts: [createContact()],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					status: "open",
					service_window_state: "open",
					service_window_closes_at: "2099-04-28T11:00:00.000Z",
					last_message_at: baseTimestamp,
				},
			],
			messages: [
				{
					id: "message-existing",
					workspace_id: "ws-1",
					conversation_id: "conversation-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					client_message_id: "local-duplicate",
					direction: "outbound",
					status: "queued",
					send_mode: "freeform",
					author_label: "Operator",
					body: "Already queued",
					payload: { body: "Already queued", sendMode: "freeform" },
					created_at: baseTimestamp,
					updated_at: baseTimestamp,
					template_name: null,
					error_code: null,
					provider_message_id: null,
				},
			],
		});

		const result = await appendOutboundMessageInSupabase(
			admin as never,
			"conversation-1",
			{
				body: "Already queued",
				sendMode: "freeform",
				clientMessageId: "local-duplicate",
			},
			"ws-1",
		);

		expect(result?.id).toBe("message-existing");
		expect(db.messages).toHaveLength(1);
		expect(db.audit_logs).toHaveLength(0);
	});

	it("returns existing message if a concurrent insert hits the client id unique constraint", async () => {
		const { admin, db } = createFakeAdmin({
			channels: [createChannel()],
			contacts: [createContact()],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					status: "open",
					service_window_state: "open",
					service_window_closes_at: "2099-04-28T11:00:00.000Z",
					last_message_at: baseTimestamp,
				},
			],
			messages: [],
		});
		let insertedByConcurrentRequest = false;
		const originalMessagesSome = db.messages.some.bind(db.messages);
		db.messages.some = ((predicate: (row: Row) => boolean) => {
			const result = originalMessagesSome(predicate);
			if (!result && !insertedByConcurrentRequest) {
				insertedByConcurrentRequest = true;
				db.messages.push({
					id: "message-concurrent",
					workspace_id: "ws-1",
					conversation_id: "conversation-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					client_message_id: "local-race",
					direction: "outbound",
					status: "queued",
					send_mode: "freeform",
					author_label: "Operator",
					body: "Race reply",
					payload: { body: "Race reply", sendMode: "freeform" },
					created_at: baseTimestamp,
					updated_at: baseTimestamp,
					template_name: null,
					error_code: null,
					provider_message_id: null,
				});
				return true;
			}
			return result;
		}) as typeof db.messages.some;

		const result = await appendOutboundMessageInSupabase(
			admin as never,
			"conversation-1",
			{
				body: "Race reply",
				sendMode: "freeform",
				clientMessageId: "local-race",
			},
			"ws-1",
		);

		expect(result?.id).toBe("message-concurrent");
		expect(db.messages).toHaveLength(1);
		expect(db.audit_logs).toHaveLength(0);
	});

	it("does not let authorLabel bypass operator template picker validation", async () => {
		const { admin } = createFakeAdmin({
			channels: [createChannel()],
			contacts: [createContact()],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					status: "open",
					service_window_state: "template_only",
					service_window_closes_at: null,
					last_message_at: baseTimestamp,
				},
			],
			templates: [
				createTemplate({
					name: "hidden_english_template",
					locale: "en_US",
					workspace_hidden: true,
				}),
			],
		});

		await expect(
			appendOutboundMessageInSupabase(
				admin as never,
				"conversation-1",
				{
					body: "Hidden template",
					sendMode: "template",
					templateName: "hidden_english_template",
					templateLocale: "en_US",
					authorLabel: "API Impersonator",
				},
				"ws-1",
			),
		).rejects.toThrow("Template is hidden or unavailable");
	});

	it("allows trusted transactional paths to skip operator picker validation", async () => {
		const { admin, db } = createFakeAdmin({
			channels: [createChannel()],
			contacts: [createContact()],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					status: "open",
					service_window_state: "template_only",
					service_window_closes_at: null,
					last_message_at: baseTimestamp,
				},
			],
		});

		const result = await appendOutboundMessageInSupabase(
			admin as never,
			"conversation-1",
			{
				body: "Transactional template",
				sendMode: "template",
				templateName: "approved_utility",
				templateLocale: "en_US",
				authorLabel: "API",
				skipOperatorTemplatePickerValidation: true,
			},
			"ws-1",
		);

		expect(result?.templateName).toBe("approved_utility");
		expect(db.messages).toHaveLength(1);
	});

	it("creates a new WhatsApp message and queues Meta dispatch when no client message id is provided", async () => {
		const { admin, db } = createFakeAdmin({
			channels: [createChannel()],
			contacts: [createContact()],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					status: "open",
					service_window_state: "open",
					service_window_closes_at: "2099-04-28T11:00:00.000Z",
					last_message_at: baseTimestamp,
				},
			],
		});

		const result = await appendOutboundMessageInSupabase(
			admin as never,
			"conversation-1",
			{ body: "New reply", sendMode: "freeform" },
			"ws-1",
		);

		expect(result?.body).toBe("New reply");
		expect(db.messages).toHaveLength(1);
		expect(db.messages[0].client_message_id).toEqual(expect.any(String));
		expect(db.messages[0].status).toBe("queued");
		expect(db.outbox_jobs).toEqual([
			expect.objectContaining({ job_type: "message.dispatch" }),
		]);
		expect(
			db.audit_logs.some((entry) => entry.action === "message.queued"),
		).toBe(true);
	});

	it("persists website widget freeform replies without Meta dispatch", async () => {
		const { admin, db } = createFakeAdmin({
			channels: [
				createChannel({
					id: "widget-channel-1",
					provider: "website_widget",
					phone_number_id: null,
					phone_number_e164: null,
					waba_id: null,
				}),
			],
			contacts: [
				createContact({
					phone_e164: "widget:visitor-1",
					wa_id: null,
				}),
			],
			conversations: [
				createConversation({
					channel_id: "widget-channel-1",
					service_window_state: "template_only",
				}),
			],
		});

		const result = await appendOutboundMessageInSupabase(
			admin as never,
			"conversation-1",
			{
				body: "Hello from support",
				sendMode: "freeform",
				clientMessageId: "operator-widget-1",
				authorLabel: "Nadia Operator",
				createdBy: "user-1",
			},
			"ws-1",
		);

		expect(result).toMatchObject({
			body: "Hello from support",
			deliveryStatus: "sent",
			sendMode: "freeform",
			authorLabel: "Nadia Operator",
		});
		expect(db.messages).toEqual([
			expect.objectContaining({
				channel_id: "widget-channel-1",
				status: "sent",
				send_mode: "freeform",
				author_label: "Nadia Operator",
				created_by: "user-1",
				payload: expect.objectContaining({
					body: "Hello from support",
					provider: "website_widget",
					source: "website_widget",
					authorLabel: "Nadia Operator",
				}),
			}),
		]);
		expect(db.outbox_jobs).toHaveLength(0);
		expect(db.conversations[0].last_message_at).not.toBe(baseTimestamp);
		expect(db.contacts[0].last_outbound_at).toEqual(expect.any(String));
		expect(db.audit_logs.some((entry) => entry.action === "message.sent")).toBe(
			true,
		);
	});

	it("expires pending message_drafts when a human operator sends an outbound reply (human takeover)", async () => {
		const { admin, db } = createFakeAdmin({
			channels: [createChannel()],
			contacts: [createContact()],
			conversations: [
				createConversation({
					service_window_state: "open",
					service_window_closes_at: "2099-04-28T11:00:00.000Z",
				}),
			],
			message_drafts: [
				{
					id: "draft-1",
					workspace_id: "ws-1",
					conversation_id: "conversation-1",
					status: "pending",
					route: "draft_reply",
					metadata: { escalation: "keep-me" },
				},
				{
					id: "draft-2",
					workspace_id: "ws-1",
					conversation_id: "conversation-1",
					status: "pending",
					route: "human_review",
					metadata: {},
				},
				// A different conversation's pending draft must be untouched.
				{
					id: "draft-other",
					workspace_id: "ws-1",
					conversation_id: "conversation-2",
					status: "pending",
					route: "draft_reply",
					metadata: {},
				},
			],
		});

		await appendOutboundMessageInSupabase(
			admin as never,
			"conversation-1",
			{
				body: "I'll take it from here.",
				sendMode: "freeform",
				clientMessageId: "operator-takeover-1",
				authorLabel: "Nadia Operator",
				createdBy: "user-1",
			},
			"ws-1",
		);

		// Both pending drafts for this conversation are now expired with an
		// audit marker; existing metadata is merged (not clobbered).
		const d1 = db.message_drafts.find((d) => d.id === "draft-1");
		const d2 = db.message_drafts.find((d) => d.id === "draft-2");
		expect(d1?.status).toBe("expired");
		expect(d2?.status).toBe("expired");
		expect((d1?.metadata as Record<string, unknown>).expiredReason).toBe(
			"human_reply_takeover",
		);
		expect((d1?.metadata as Record<string, unknown>).escalation).toBe(
			"keep-me",
		);
		// The other conversation's draft is left pending.
		expect(db.message_drafts.find((d) => d.id === "draft-other")?.status).toBe(
			"pending",
		);
	});

	it("rejects WhatsApp-only template replies for website widget conversations", async () => {
		const { admin, db } = createFakeAdmin({
			channels: [
				createChannel({
					id: "widget-channel-1",
					provider: "website_widget",
					phone_number_id: null,
					phone_number_e164: null,
					waba_id: null,
				}),
			],
			contacts: [
				createContact({ phone_e164: "widget:visitor-1", wa_id: null }),
			],
			conversations: [createConversation({ channel_id: "widget-channel-1" })],
		});

		await expect(
			appendOutboundMessageInSupabase(
				admin as never,
				"conversation-1",
				{
					body: "Template",
					sendMode: "template",
					templateName: "approved_template",
				},
				"ws-1",
			),
		).rejects.toThrow("unsupported_channel_provider");
		expect(db.messages).toHaveLength(0);
		expect(db.outbox_jobs).toHaveLength(0);
	});

	it("persists outbound media columns and attribution", async () => {
		const { admin, db } = createFakeAdmin({
			channels: [createChannel()],
			contacts: [createContact()],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					status: "open",
					service_window_state: "open",
					service_window_closes_at: "2099-04-28T11:00:00.000Z",
					last_message_at: baseTimestamp,
				},
			],
		});

		const result = await appendOutboundMessageInSupabase(
			admin as never,
			"conversation-1",
			{
				body: "Look",
				sendMode: "media",
				mediaUrl: "https://cdn.example.com/photo.jpg",
				mediaType: "image",
				mediaCaption: "Look",
				mediaFilename: "photo.jpg",
				authorLabel: "Nadia Operator",
				createdBy: "user-1",
			},
			"ws-1",
		);

		expect(result).toMatchObject({
			authorLabel: "Nadia Operator",
			media: {
				type: "image",
				url: "https://cdn.example.com/photo.jpg",
				caption: "Look",
				filename: "photo.jpg",
			},
		});
		expect(db.messages[0]).toMatchObject({
			author_label: "Nadia Operator",
			created_by: "user-1",
			media_type: "image",
			media_url: "https://cdn.example.com/photo.jpg",
			media_caption: "Look",
			media_filename: "photo.jpg",
		});
	});
});
