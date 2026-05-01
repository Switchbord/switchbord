import { describe, expect, it } from "vitest";
import { resolveCampaignResponderContextInSupabase } from "./campaign-responder-context";

type Row = Record<string, unknown>;

type FakeDb = {
	campaigns: Row[];
	campaign_recipients: Row[];
	contacts: Row[];
	conversations: Row[];
	messages: Row[];
	templates: Row[];
};

const timestamp = "2026-05-01T10:05:00.000Z";
const outboundTimestamp = "2026-05-01T10:00:00.000Z";

const createBaseDb = (overrides: Partial<FakeDb> = {}): FakeDb => ({
	campaigns: [
		{
			id: "campaign-1",
			workspace_id: "ws-1",
			name: "Futura May campaign",
			template_id: "template-1",
			metadata: { slug: "futura-may" },
			status: "running",
			audience: "all",
			channel_id: "channel-1",
			send_start_at: "2026-05-01T09:00:00.000Z",
		},
	],
	campaign_recipients: [
		{
			id: "recipient-1",
			workspace_id: "ws-1",
			campaign_id: "campaign-1",
			contact_id: "contact-1",
			message_id: "outbound-1",
			status: "delivered",
		},
	],
	contacts: [
		{
			id: "contact-1",
			workspace_id: "ws-1",
			name: "Ada Lovelace",
			locale: "it",
			wa_id: "393001112222",
			phone_e164: "+393001112222",
			subscriber_status: "subscribed",
			consent_state: "opted_in",
		},
	],
	conversations: [
		{
			id: "conversation-1",
			workspace_id: "ws-1",
			channel_id: "channel-1",
			contact_id: "contact-1",
			status: "open",
			queue: "sales",
			needs_human: false,
			service_window_state: "open",
			service_window_closes_at: "2026-05-02T10:05:00.000Z",
			last_message_at: timestamp,
		},
	],
	messages: [
		{
			id: "outbound-1",
			workspace_id: "ws-1",
			conversation_id: "conversation-1",
			channel_id: "channel-1",
			contact_id: "contact-1",
			provider_message_id: "wamid.outbound-1",
			direction: "outbound",
			status: "delivered",
			send_mode: "template",
			author_label: "Campaign",
			body: "Ciao Ada, vuoi prenotare?",
			template_name: "futura_invite",
			created_at: outboundTimestamp,
			payload: {
				campaignId: "campaign-1",
				campaignRecipientId: "recipient-1",
				campaignSlug: "futura-may",
			},
		},
		{
			id: "inbound-1",
			workspace_id: "ws-1",
			conversation_id: "conversation-1",
			channel_id: "channel-1",
			contact_id: "contact-1",
			provider_message_id: "wamid.inbound-1",
			direction: "inbound",
			status: "delivered",
			send_mode: "freeform",
			author_label: "Customer",
			body: "Sì, mi interessa",
			created_at: timestamp,
			payload: {
				messageType: "text",
				context: { id: "wamid.outbound-1" },
			},
		},
	],
	templates: [
		{
			id: "template-1",
			workspace_id: "ws-1",
			name: "futura_invite",
			pretty_name: "Futura invite",
			locale: "it",
			status: "approved",
			preview: "Ciao {{1}}, vuoi prenotare?",
		},
	],
	...overrides,
});

const createFakeAdmin = (db: FakeDb) => {
	const mutations: string[] = [];

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private limitCount: number | null = null;
		private orderBy: { column: string; ascending: boolean } | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		gte(column: string, value: unknown) {
			this.filters.push(
				(row) => String(row[column] ?? "") >= String(value ?? ""),
			);
			return this;
		}

		lte(column: string, value: unknown) {
			this.filters.push(
				(row) => String(row[column] ?? "") <= String(value ?? ""),
			);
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

		insert() {
			mutations.push(`${String(this.table)}.insert`);
			throw new Error("resolver must be read-only");
		}

		update() {
			mutations.push(`${String(this.table)}.update`);
			throw new Error("resolver must be read-only");
		}

		upsert() {
			mutations.push(`${String(this.table)}.upsert`);
			throw new Error("resolver must be read-only");
		}

		delete() {
			mutations.push(`${String(this.table)}.delete`);
			throw new Error("resolver must be read-only");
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
					const comparison = String(left[column] ?? "").localeCompare(
						String(right[column] ?? ""),
					);
					return ascending ? comparison : -comparison;
				});
			}
			if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
			return rows;
		}
	}

	return {
		mutations,
		from(table: keyof FakeDb) {
			if (!(table in db))
				throw new Error(`missing fake table: ${String(table)}`);
			return new Query(table);
		},
	};
};

const resolveContext = async (db: FakeDb, inboundMessageId = "inbound-1") => {
	const admin = createFakeAdmin(db);
	const result = await resolveCampaignResponderContextInSupabase(
		admin as never,
		{
			workspaceId: "ws-1",
			inboundMessageId,
			attributionWindowHours: 24,
		},
	);
	return { result, mutations: admin.mutations };
};

describe("resolveCampaignResponderContextInSupabase", () => {
	it("attributes explicit WhatsApp reply context to the outbound campaign message", async () => {
		const db = createBaseDb();

		const { result, mutations } = await resolveContext(db);

		expect(result).toMatchObject({
			kind: "campaign",
			campaign: { id: "campaign-1", name: "Futura May campaign" },
			campaignRecipient: { id: "recipient-1", campaignId: "campaign-1" },
			outboundMessage: {
				id: "outbound-1",
				providerMessageId: "wamid.outbound-1",
			},
			template: { id: "template-1", name: "futura_invite" },
			campaignSlug: "futura-may",
			inbound: { id: "inbound-1", body: "Sì, mi interessa" },
			contact: { id: "contact-1", consentState: "opted_in" },
			conversation: { id: "conversation-1", serviceWindowState: "open" },
			serviceWindowOpen: true,
			needsHuman: false,
			consentOk: true,
		});
		expect(result.evidence[0]).toMatchObject({
			type: "reply_context",
			providerMessageId: "wamid.outbound-1",
		});
		expect(mutations).toEqual([]);
	});

	it("attributes inbound payload campaign ids with button context before recent-message fallback", async () => {
		const db = createBaseDb({
			messages: [
				{
					...(createBaseDb().messages[0] as Row),
					payload: {},
				},
				{
					...(createBaseDb().messages[1] as Row),
					payload: {
						messageType: "interactive",
						buttonId: "futura_not_booked",
						campaignId: "campaign-1",
						campaignRecipientId: "recipient-1",
					},
				},
			],
		});

		const { result } = await resolveContext(db);

		expect(result.kind).toBe("campaign");
		expect(result.evidence[0]).toMatchObject({
			type: "button_payload",
			buttonId: "futura_not_booked",
			campaignId: "campaign-1",
			campaignRecipientId: "recipient-1",
		});
	});

	it("attributes to the only recent campaign outbound in the same conversation", async () => {
		const db = createBaseDb({
			messages: createBaseDb().messages.map((message) =>
				message.id === "inbound-1"
					? { ...message, payload: { messageType: "text" } }
					: message,
			),
		});

		const { result } = await resolveContext(db);

		expect(result).toMatchObject({
			kind: "campaign",
			campaign: { id: "campaign-1" },
			outboundMessage: { id: "outbound-1" },
		});
		expect(result.evidence[0]).toMatchObject({
			type: "recent_campaign_outbound",
			messageId: "outbound-1",
			windowHours: 24,
		});
	});

	it("returns ambiguous when multiple recent campaign outbounds exist in the attribution window", async () => {
		const base = createBaseDb();
		const db = createBaseDb({
			campaigns: [
				...(base.campaigns as Row[]),
				{
					id: "campaign-2",
					workspace_id: "ws-1",
					name: "Second campaign",
					template_id: null,
					metadata: { slug: "second" },
					status: "running",
					audience: "all",
					channel_id: "channel-1",
				},
			],
			campaign_recipients: [
				...(base.campaign_recipients as Row[]),
				{
					id: "recipient-2",
					workspace_id: "ws-1",
					campaign_id: "campaign-2",
					contact_id: "contact-1",
					message_id: "outbound-2",
					status: "delivered",
				},
			],
			messages: [
				...(base.messages as Row[]).map((message) =>
					message.id === "inbound-1"
						? { ...message, payload: { messageType: "text" } }
						: message,
				),
				{
					id: "outbound-2",
					workspace_id: "ws-1",
					conversation_id: "conversation-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					provider_message_id: "wamid.outbound-2",
					direction: "outbound",
					status: "delivered",
					send_mode: "template",
					author_label: "Campaign",
					body: "Second campaign body",
					created_at: "2026-05-01T10:03:00.000Z",
					payload: {
						campaignId: "campaign-2",
						campaignRecipientId: "recipient-2",
					},
				},
			],
		});

		const { result } = await resolveContext(db);

		expect(result.kind).toBe("ambiguous");
		expect(result.campaign).toBeNull();
		expect(result.evidence[0]).toMatchObject({
			type: "recent_campaign_outbound",
			ambiguous: true,
			candidateCount: 2,
			windowHours: 24,
		});
		expect(
			result.candidateCampaigns.map((candidate) => candidate.campaignId).sort(),
		).toEqual(["campaign-1", "campaign-2"]);
	});

	it("returns unsolicited when no campaign attribution evidence is present", async () => {
		const db = createBaseDb({
			campaign_recipients: [],
			messages: createBaseDb().messages.map((message) =>
				message.id === "inbound-1"
					? { ...message, payload: { messageType: "text" } }
					: { ...message, payload: {} },
			),
		});

		const { result } = await resolveContext(db);

		expect(result.kind).toBe("unsolicited");
		expect(result.campaign).toBeNull();
		expect(result.evidence).toEqual([{ type: "no_campaign_attribution" }]);
	});

	it("does not attribute across workspaces even when provider ids collide", async () => {
		const base = createBaseDb();
		const db = createBaseDb({
			campaigns: [
				{
					...(base.campaigns[0] as Row),
					workspace_id: "ws-2",
				},
			],
			campaign_recipients: [
				{
					...(base.campaign_recipients[0] as Row),
					workspace_id: "ws-2",
				},
			],
			messages: [
				{
					...(base.messages[0] as Row),
					workspace_id: "ws-2",
					provider_message_id: "wamid.cross-workspace",
				},
				{
					...(base.messages[1] as Row),
					payload: {
						messageType: "text",
						context: { id: "wamid.cross-workspace" },
					},
				},
			],
			templates: [],
		});

		const { result, mutations } = await resolveContext(db);

		expect(result.kind).toBe("unsolicited");
		expect(result.campaign).toBeNull();
		expect(mutations).toEqual([]);
	});
});
