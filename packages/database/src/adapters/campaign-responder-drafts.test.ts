import { describe, expect, it } from "vitest";
import { runCampaignResponderDraftInSupabase } from "./campaign-responder-drafts";

type Row = Record<string, unknown>;

type FakeDb = {
	campaigns: Row[];
	campaign_recipients: Row[];
	contacts: Row[];
	conversations: Row[];
	messages: Row[];
	templates: Row[];
	message_drafts: Row[];
	outbox_jobs: Row[];
};

const timestamp = "2026-05-01T10:05:00.000Z";

const createResponderOutput = (overrides: Row = {}) => ({
	version: "responder_output_v1",
	route: "draft_reply",
	intent: "campaign_positive_interest",
	confidence: 0.91,
	replyDraft:
		"Ciao Ada, grazie! Ti aiuto volentieri a scegliere la data migliore per il viaggio.",
	qualification: {
		status: "qualified",
		interestLevel: "high",
		bookingStatus: "not_booked",
		requestedFollowUp: true,
		reasons: ["Customer replied positively to the campaign invite"],
		destination: "Futura",
	},
	handoff: { required: false, reason: "none" },
	evidenceRefs: [
		{ type: "message", id: "inbound-1", quote: "Sì, mi interessa" },
		{ type: "campaign", id: "campaign-1" },
	],
	...overrides,
});

const createBaseDb = (overrides: Partial<FakeDb> = {}): FakeDb => ({
	campaigns: [
		{
			id: "campaign-1",
			workspace_id: "ws-1",
			name: "Futura May campaign",
			template_id: "template-1",
			metadata: { slug: "futura-may" },
			status: "running",
			channel_id: "channel-1",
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
			delivered_at: "2026-05-01T10:01:00.000Z",
			read_at: null,
		},
	],
	contacts: [
		{
			id: "contact-1",
			workspace_id: "ws-1",
			name: "Ada Lovelace",
			locale: "it",
			wa_id: "393001112222",
			phone_e164: "+393****2222",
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
			created_at: "2026-05-01T10:00:00.000Z",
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
			payload: { messageType: "text", context: { id: "wamid.outbound-1" } },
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
	message_drafts: [],
	outbox_jobs: [],
	...overrides,
});

const createFakeAdmin = (db: FakeDb) => {
	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private limitCount: number | null = null;
		private orderBy: { column: string; ascending: boolean } | null = null;
		private pendingInsert: Row[] | null = null;
		private pendingUpdate: Row | null = null;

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

		range(from: number, to: number) {
			this.limitCount = to - from + 1;
			return this;
		}

		insert(row: Row | Row[]) {
			this.pendingInsert = (Array.isArray(row) ? row : [row]).map((entry) => ({
				id: entry.id ?? `${String(this.table)}-${db[this.table].length + 1}`,
				...structuredClone(entry),
			}));
			db[this.table].push(...this.pendingInsert);
			return this;
		}

		update(values: Row) {
			this.pendingUpdate = structuredClone(values);
			return this;
		}

		maybeSingle() {
			const rows = this.resultRows();
			return Promise.resolve({ data: rows[0] ?? null, error: null });
		}

		single() {
			const rows = this.resultRows();
			return Promise.resolve({ data: rows[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.resultRows(), error: null }).then(
				resolve,
			);
		}

		private resultRows() {
			if (this.pendingInsert) return this.pendingInsert;
			if (this.pendingUpdate) {
				const matched = this.rows();
				for (const row of matched) Object.assign(row, this.pendingUpdate);
				return matched;
			}
			return this.rows();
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
		from(table: keyof FakeDb) {
			if (!(table in db))
				throw new Error(`missing fake table: ${String(table)}`);
			return new Query(table);
		},
	};
};

describe("runCampaignResponderDraftInSupabase", () => {
	it("creates campaign reply draft payload and metadata only without outbound send", async () => {
		const db = createBaseDb();
		const admin = createFakeAdmin(db);

		const result = await runCampaignResponderDraftInSupabase(admin as never, {
			workspaceId: "ws-1",
			inboundMessageId: "inbound-1",
			agentId: "agent-1",
			agentVersion: "test-agent-v1",
			executeResponder: async ({ campaignContext }) => {
				expect(campaignContext.kind).toBe("campaign");
				return createResponderOutput();
			},
		});

		expect(result.action).toBe("created_draft");
		expect(db.message_drafts).toHaveLength(1);
		expect(db.message_drafts[0]).toMatchObject({
			workspace_id: "ws-1",
			conversation_id: "conversation-1",
			source: "ai_agent",
			agent_id: "agent-1",
			status: "pending",
			content:
				"Ciao Ada, grazie! Ti aiuto volentieri a scegliere la data migliore per il viaggio.",
		});
		expect(db.message_drafts[0].metadata).toMatchObject({
			inboundMessageId: "inbound-1",
			route: "draft_reply",
			confidence: 0.91,
			intent: "campaign_positive_interest",
			campaignId: "campaign-1",
			campaignRecipientId: "recipient-1",
			attribution: { kind: "campaign" },
			policyDecisions: {
				draftOnly: true,
				externalSendQueued: false,
				consentOk: true,
				serviceWindowOpen: true,
			},
		});
		expect((db.message_drafts[0].metadata as Row).qualification).toMatchObject({
			status: "qualified",
			interestLevel: "high",
		});
		expect((db.message_drafts[0].metadata as Row).evidenceRefs).toHaveLength(2);
		expect(db.messages).toHaveLength(2);
		expect(db.outbox_jobs).toEqual([]);
	});

	it("is idempotent for workspace/conversation/inboundMessageId/agentVersion", async () => {
		const db = createBaseDb();
		const admin = createFakeAdmin(db);
		let executionCount = 0;
		const input = {
			workspaceId: "ws-1",
			inboundMessageId: "inbound-1",
			agentId: "agent-1",
			agentVersion: "test-agent-v1",
			executeResponder: async () => {
				executionCount += 1;
				return createResponderOutput();
			},
		};

		const first = await runCampaignResponderDraftInSupabase(
			admin as never,
			input,
		);
		const second = await runCampaignResponderDraftInSupabase(
			admin as never,
			input,
		);

		expect(first.action).toBe("created_draft");
		expect(second.action).toBe("duplicate_skipped");
		expect(second.draftId).toBe(first.draftId);
		expect(executionCount).toBe(1);
		expect(db.message_drafts).toHaveLength(1);
	});

	it("marks human review output as a deterministic handoff and needs_human proposal", async () => {
		const db = createBaseDb();
		const admin = createFakeAdmin(db);

		const result = await runCampaignResponderDraftInSupabase(admin as never, {
			workspaceId: "ws-1",
			inboundMessageId: "inbound-1",
			agentId: "agent-1",
			agentVersion: "test-agent-v1",
			executeResponder: async () =>
				createResponderOutput({
					route: "human_review",
					confidence: 0.37,
					replyDraft:
						"Vorrei confermare i dettagli con un collega prima di rispondere.",
					handoff: {
						required: true,
						reason: "low_confidence",
						note: "Customer needs operator confirmation",
					},
				}),
		});

		expect(result.action).toBe("created_draft");
		expect(db.conversations[0].needs_human).toBe(true);
		expect(db.message_drafts[0].metadata).toMatchObject({
			route: "human_review",
			handoff: { required: true, reason: "low_confidence" },
			needsHuman: true,
			policyDecisions: {
				handoffRequired: true,
				needsHumanBeforeRun: false,
				needsHumanAfterRun: true,
			},
		});
	});

	it("does not call responder executor when contact consent blocks processing", async () => {
		const db = createBaseDb({
			contacts: [
				{
					...createBaseDb().contacts[0],
					consent_state: "opted_out",
				},
			],
		});
		const admin = createFakeAdmin(db);
		let executionCount = 0;

		const result = await runCampaignResponderDraftInSupabase(admin as never, {
			workspaceId: "ws-1",
			inboundMessageId: "inbound-1",
			agentId: "agent-1",
			agentVersion: "test-agent-v1",
			executeResponder: async () => {
				executionCount += 1;
				return createResponderOutput();
			},
		});

		expect(executionCount).toBe(0);
		expect(result.action).toBe("skipped_no_draft");
		expect(result.blockedBy).toContain("consent_not_ok");
		expect(db.message_drafts).toEqual([]);
		expect(db.outbox_jobs).toEqual([]);
	});

	it("does not call responder executor when conversation already needs human", async () => {
		const db = createBaseDb({
			conversations: [
				{
					...createBaseDb().conversations[0],
					needs_human: true,
				},
			],
		});
		const admin = createFakeAdmin(db);
		let executionCount = 0;

		const result = await runCampaignResponderDraftInSupabase(admin as never, {
			workspaceId: "ws-1",
			inboundMessageId: "inbound-1",
			agentId: "agent-1",
			agentVersion: "test-agent-v1",
			executeResponder: async () => {
				executionCount += 1;
				return createResponderOutput();
			},
		});

		expect(executionCount).toBe(0);
		expect(result.action).toBe("skipped_no_draft");
		expect(result.blockedBy).toContain("needs_human_before_run");
		expect(db.message_drafts).toEqual([]);
		expect(db.outbox_jobs).toEqual([]);
	});

	it("rejects caller-provided context from a different workspace", async () => {
		const db = createBaseDb();
		const admin = createFakeAdmin(db);
		const campaignContext = {
			workspaceId: "other-ws",
			inbound: {
				id: "inbound-1",
				providerMessageId: "wamid.inbound-1",
				conversationId: "conversation-1",
				contactId: "contact-1",
				channelId: "channel-1",
				body: "Sì, mi interessa",
				createdAt: timestamp,
				messageType: "text",
				buttonId: null,
			},
			contact: null,
			conversation: null,
			evidence: [],
			serviceWindowOpen: true,
			needsHuman: false,
			consentOk: true,
			kind: "unsolicited",
			campaign: null,
			campaignRecipient: null,
			outboundMessage: null,
			template: null,
			campaignSlug: null,
			candidateCampaigns: [],
		} as const;

		await expect(
			runCampaignResponderDraftInSupabase(admin as never, {
				workspaceId: "ws-1",
				inboundMessageId: "inbound-1",
				agentId: "agent-1",
				agentVersion: "test-agent-v1",
				campaignContext,
				executeResponder: async () => createResponderOutput(),
			}),
		).rejects.toThrow(/context workspace other-ws does not match/i);
	});

	it("rejects invalid structured responder output without creating a draft", async () => {
		const db = createBaseDb();
		const admin = createFakeAdmin(db);

		await expect(
			runCampaignResponderDraftInSupabase(admin as never, {
				workspaceId: "ws-1",
				inboundMessageId: "inbound-1",
				agentId: "agent-1",
				agentVersion: "test-agent-v1",
				executeResponder: async () => ({ route: "ship_it" }),
			}),
		).rejects.toThrow(/invalid campaign responder output/i);

		expect(db.message_drafts).toEqual([]);
		expect(db.outbox_jobs).toEqual([]);
	});

	it.each([
		[
			"opt_out",
			{
				route: "opt_out",
				intent: "customer_opt_out",
				confidence: 0.99,
				handoff: { required: true, reason: "opt_out" },
			},
		],
		[
			"no_reply",
			{
				route: "no_reply",
				intent: "no_action_needed",
				confidence: 0.82,
				handoff: { required: false, reason: "none" },
			},
		],
	])("does not create a reply draft or external send for %s route", async (_route, overrides) => {
		const db = createBaseDb();
		const admin = createFakeAdmin(db);

		const result = await runCampaignResponderDraftInSupabase(admin as never, {
			workspaceId: "ws-1",
			inboundMessageId: "inbound-1",
			agentId: "agent-1",
			agentVersion: "test-agent-v1",
			executeResponder: async () =>
				createResponderOutput({
					...overrides,
					replyDraft: undefined,
				}),
		});

		expect(result.action).toBe("skipped_no_draft");
		expect(db.message_drafts).toEqual([]);
		expect(db.messages).toHaveLength(2);
		expect(db.outbox_jobs).toEqual([]);
	});
});
