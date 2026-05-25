import { describe, expect, it } from "vitest";
import { executeCampaignResponseRouteInSupabase } from "./campaigns";

type Row = Record<string, unknown>;

type FakeDb = {
	campaigns: Row[];
	campaign_recipients: Row[];
	channels: Row[];
	contacts: Row[];
	conversations: Row[];
	journeys: Row[];
	journey_versions: Row[];
	messages: Row[];
	message_events: Row[];
	outbox_jobs: Row[];
	consent_events: Row[];
	tags: Row[];
	contact_tag_links: Row[];
	conversation_labels: Row[];
	conversation_label_links: Row[];
	audit_logs: Row[];
};

const timestamp = "2026-04-28T10:00:00.000Z";

const metadata = {
	responseRoutes: {
		futura_not_booked: {
			label: "Non ho prenotato",
			actions: [
				{ type: "tag_contact", tagLabel: "Futura interested/not booked" },
				{ type: "open_conversation", queue: "sales" },
			],
		},
		futura_already_booked: {
			label: "Ho già prenotato",
			actions: [{ type: "tag_contact", tagLabel: "Futura already booked" }],
		},
		marketing_opt_out: {
			label: "Non contattatemi",
			actions: [{ type: "record_opt_out", reason: "marketing_button" }],
		},
	},
};

const createBaseDb = (overrides: Partial<FakeDb> = {}): FakeDb => ({
	campaigns: [
		{
			id: "campaign-1",
			workspace_id: "ws-1",
			channel_id: "channel-1",
			metadata,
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
			metadata: {},
			responded_at: null,
			response_button_id: null,
			response_button_title: null,
			response_inbound_message_id: null,
		},
	],
	channels: [
		{
			id: "channel-1",
			workspace_id: "ws-1",
			is_active: true,
		},
	],
	contacts: [
		{
			id: "contact-1",
			workspace_id: "ws-1",
			wa_id: "393001112222",
			phone_e164: "+393001112222",
			subscriber_status: "subscribed",
			consent_state: "opted_in",
			metadata: {},
		},
	],
	conversations: [
		{
			id: "conversation-1",
			workspace_id: "ws-1",
			channel_id: "channel-1",
			contact_id: "contact-1",
			status: "resolved",
			queue: "general",
			metadata: {},
		},
	],
	journeys: [
		{
			id: "journey-1",
			workspace_id: "ws-1",
			name: "Futura follow-up",
			status: "published",
			last_published_at: "2026-04-28T09:00:00.000Z",
			definition: {},
		},
	],
	journey_versions: [
		{
			id: "journey-version-1",
			journey_id: "journey-1",
			version_number: 1,
			graph: {},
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
			payload: {
				campaignId: "campaign-1",
				campaignRecipientId: "recipient-1",
			},
		},
	],
	message_events: [],
	outbox_jobs: [],
	consent_events: [],
	tags: [],
	contact_tag_links: [],
	conversation_labels: [],
	conversation_label_links: [],
	audit_logs: [],
	...overrides,
});

const createFakeAdmin = (db: FakeDb) => {
	const idCounters: Record<string, number> = {};
	const nextId = (table: string) => {
		idCounters[table] = (idCounters[table] ?? 0) + 1;
		return `${table}-${idCounters[table]}`;
	};

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private limitCount: number | null = null;
		private pendingUpdate: Row | null = null;
		private pendingInsert: Row | Row[] | null = null;
		private updatedRows: Row[] | null = null;
		private upsertOptions: { onConflict?: string; ignoreDuplicates?: boolean } =
			{};

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		is(column: string, value: unknown) {
			this.filters.push((row) => {
				if (value === null) return row[column] == null;
				return row[column] === value;
			});
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			const valueSet = new Set(values);
			this.filters.push((row) => valueSet.has(row[column]));
			return this;
		}

		order(_column: string, _options: { ascending?: boolean } = {}) {
			return this;
		}

		limit(count: number) {
			this.limitCount = count;
			return this;
		}

		insert(row: Row | Row[]) {
			this.pendingInsert = row;
			this.upsertOptions = {};
			return this;
		}

		upsert(
			row: Row | Row[],
			options: { onConflict?: string; ignoreDuplicates?: boolean } = {},
		) {
			this.pendingInsert = row;
			this.upsertOptions = options;
			return this;
		}

		update(patch: Row) {
			this.pendingUpdate = patch;
			return this;
		}

		maybeSingle() {
			this.applyUpdate();
			return Promise.resolve({
				data: this.rows()[0] ?? null,
				error: null,
			});
		}

		single() {
			this.applyUpdate();
			return Promise.resolve({
				data: this.rows()[0] ?? null,
				error: null,
			});
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[] | null; error: null }) => unknown) {
			this.applyUpdate();
			return Promise.resolve({
				data: this.rows(),
				error: null,
			}).then(resolve);
		}

		private rows() {
			const inserted = this.applyInsert();
			let rows =
				this.updatedRows ??
				inserted ??
				db[this.table].filter((row) =>
					this.filters.every((filter) => filter(row)),
				);
			if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
			return rows;
		}

		private applyUpdate() {
			if (!this.pendingUpdate) return;
			const rowsToUpdate = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			for (const row of rowsToUpdate) {
				Object.assign(row, this.pendingUpdate);
			}
			this.updatedRows = rowsToUpdate;
			this.pendingUpdate = null;
		}

		private applyInsert() {
			if (!this.pendingInsert) return null;
			const inputRows = Array.isArray(this.pendingInsert)
				? this.pendingInsert
				: [this.pendingInsert];
			const inserted: Row[] = [];
			for (const entry of inputRows) {
				const duplicate = this.findDuplicate(entry);
				if (duplicate) {
					if (!this.upsertOptions.ignoreDuplicates)
						Object.assign(duplicate, entry);
					inserted.push(duplicate);
					continue;
				}
				const row = {
					id: entry.id ?? nextId(String(this.table)),
					created_at: entry.created_at ?? timestamp,
					updated_at: entry.updated_at ?? timestamp,
					...entry,
				};
				db[this.table].push(row);
				inserted.push(row);
			}
			this.pendingInsert = null;
			return inserted;
		}

		private findDuplicate(entry: Row) {
			if (!this.upsertOptions.onConflict) return undefined;
			const columns = this.upsertOptions.onConflict
				.split(",")
				.map((column) => column.trim());
			return db[this.table].find((row) =>
				columns.every((column) => row[column] === entry[column]),
			);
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

const executeRoute = async (
	db: FakeDb,
	buttonId: string,
	overrides: Partial<
		Parameters<typeof executeCampaignResponseRouteInSupabase>[2]
	> = {},
) =>
	executeCampaignResponseRouteInSupabase(createFakeAdmin(db) as never, "ws-1", {
		contactId: "contact-1",
		channelId: "channel-1",
		conversationId: "conversation-1",
		buttonId,
		buttonTitle: "Button title",
		inboundMessageId: "inbound-1",
		providerMessageId: "wamid.inbound-1",
		originProviderMessageId: "wamid.outbound-1",
		...overrides,
	});

describe("executeCampaignResponseRouteInSupabase", () => {
	it("records conversation labels for configured campaign routes", async () => {
		const db = createBaseDb({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					metadata: {
						responseRoutes: {
							futura_not_booked: {
								label: "Non ho prenotato",
								actions: [
									{
										type: "tag_conversation",
										labelName: "Needs follow-up",
									},
								],
							},
						},
					},
				},
			],
		});

		await expect(executeRoute(db, "futura_not_booked")).resolves.toMatchObject({
			handled: true,
			duplicate: false,
			actions: ["tagged", "conversation_tagged"],
		});
		expect(db.conversation_labels).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					workspace_id: "ws-1",
					name: "Needs follow-up",
				}),
			]),
		);
		expect(db.conversation_label_links).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					conversation_id: "conversation-1",
				}),
			]),
		);
	});

	it("queues a configured start_journey action exactly once with campaign trigger context", async () => {
		const db = createBaseDb({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					metadata: {
						responseRoutes: {
							futura_not_booked: {
								label: "Non ho prenotato",
								actions: [{ type: "start_journey", journeyId: "journey-1" }],
							},
						},
					},
				},
			],
		});

		await expect(executeRoute(db, "futura_not_booked")).resolves.toMatchObject({
			handled: true,
			duplicate: false,
			actions: ["tagged", "journey_queued"],
		});

		expect(db.outbox_jobs).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				channel_id: "channel-1",
				job_type: "journey_trigger",
				dedupe_key:
					"campaign-response:start-journey:recipient-1:futura_not_booked:journey-1",
				payload: {
					journeyId: "journey-1",
					contactId: "contact-1",
					channelId: "channel-1",
					triggerContext: {
						source: "campaign_response",
						campaignId: "campaign-1",
						campaignRecipientId: "recipient-1",
						buttonId: "futura_not_booked",
						inboundMessageId: "inbound-1",
					},
				},
			}),
		]);

		await expect(executeRoute(db, "futura_not_booked")).resolves.toMatchObject({
			handled: true,
			duplicate: true,
		});
		expect(db.outbox_jobs).toHaveLength(1);
	});

	it("rejects start_journey actions for journeys outside the workspace", async () => {
		const db = createBaseDb({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					metadata: {
						responseRoutes: {
							futura_not_booked: {
								label: "Non ho prenotato",
								actions: [
									{ type: "start_journey", journeyId: "journey-other" },
								],
							},
						},
					},
				},
			],
			journeys: [
				{
					id: "journey-other",
					workspace_id: "ws-2",
					status: "published",
					last_published_at: "2026-04-28T09:00:00.000Z",
				},
			],
		});

		await expect(executeRoute(db, "futura_not_booked")).rejects.toThrow(
			"not found in workspace ws-1",
		);
		expect(db.outbox_jobs).toHaveLength(0);
	});

	it("records marketing opt-out even when a later opt-out response loses the first-response claim", async () => {
		const db = createBaseDb();

		await executeRoute(db, "futura_already_booked");
		await expect(
			executeRoute(db, "marketing_opt_out", {
				inboundMessageId: "inbound-2",
				providerMessageId: "wamid.inbound-2",
			}),
		).resolves.toMatchObject({
			handled: false,
			reason: "not_first_response",
		});

		expect(db.consent_events).toEqual([
			expect.objectContaining({
				event_type: "opted_out",
				source: "campaign_button",
				metadata: expect.objectContaining({
					buttonId: "marketing_opt_out",
					sourceResolution: "not_first_response",
				}),
			}),
		]);
		expect(db.contacts[0]).toMatchObject({
			subscriber_status: "unsubscribed",
			consent_state: "opted_out",
		});
	});

	it("records marketing opt-out and can start the opt-out acknowledgement journey when configured", async () => {
		const db = createBaseDb({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					metadata: {
						responseRoutes: {
							marketing_opt_out: {
								label: "Non contattatemi",
								actions: [
									{ type: "record_opt_out", reason: "marketing_button" },
									{ type: "start_journey", journeyId: "journey-1" },
								],
							},
						},
					},
				},
			],
		});

		await expect(executeRoute(db, "marketing_opt_out")).resolves.toMatchObject({
			handled: true,
			actions: ["consent_opt_out", "journey_queued"],
		});
		expect(db.consent_events).toHaveLength(1);
		expect(db.outbox_jobs).toEqual([
			expect.objectContaining({
				job_type: "journey_trigger",
				payload: expect.objectContaining({ journeyId: "journey-1" }),
			}),
		]);
		expect(db.contacts[0]).toMatchObject({
			subscriber_status: "unsubscribed",
			consent_state: "opted_out",
		});
	});

	it("records futura_not_booked, tags the contact, and opens a sales conversation", async () => {
		const db = createBaseDb({
			conversations: [
				{
					id: "conversation-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					status: "resolved",
					queue: "general",
					metadata: { existing: true },
				},
			],
		});

		await expect(executeRoute(db, "futura_not_booked")).resolves.toMatchObject({
			handled: true,
			buttonId: "futura_not_booked",
		});

		expect(db.campaign_recipients[0]?.metadata).toMatchObject({
			response: {
				buttonId: "futura_not_booked",
				buttonTitle: "Button title",
				inboundMessageId: "inbound-1",
				providerMessageId: "wamid.inbound-1",
			},
		});
		expect(db.tags).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				label: "Futura interested/not booked",
			}),
		]);
		expect(db.contact_tag_links).toEqual([
			expect.objectContaining({ contact_id: "contact-1", tag_id: "tags-1" }),
		]);
		expect(db.conversations[0]).toMatchObject({
			status: "open",
			queue: "sales",
			metadata: {
				existing: true,
				campaignResponseRoute: expect.objectContaining({
					buttonId: "futura_not_booked",
				}),
			},
		});
	});

	it("records futura_already_booked and does not opt the contact out", async () => {
		const db = createBaseDb();

		await executeRoute(db, "futura_already_booked");

		expect(db.campaign_recipients[0]?.metadata).toMatchObject({
			response: { buttonId: "futura_already_booked" },
		});
		expect(db.tags).toEqual([
			expect.objectContaining({ label: "Futura already booked" }),
		]);
		expect(db.consent_events).toHaveLength(0);
		expect(db.contacts[0]).toMatchObject({
			subscriber_status: "subscribed",
			consent_state: "opted_in",
		});
	});

	it("records marketing_opt_out, creates a campaign_button consent event, and suppresses future sends", async () => {
		const db = createBaseDb();

		await executeRoute(db, "marketing_opt_out");

		expect(db.campaign_recipients[0]?.metadata).toMatchObject({
			response: { buttonId: "marketing_opt_out" },
		});
		expect(db.consent_events).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				contact_id: "contact-1",
				event_type: "opted_out",
				source: "campaign_button",
				metadata: expect.objectContaining({
					buttonId: "marketing_opt_out",
					campaignId: "campaign-1",
					campaignRecipientId: "recipient-1",
				}),
			}),
		]);
		expect(db.contacts[0]).toMatchObject({
			subscriber_status: "unsubscribed",
			consent_state: "opted_out",
		});
	});

	it("is idempotent for duplicate webhook deliveries", async () => {
		const db = createBaseDb();

		await executeRoute(db, "marketing_opt_out");
		await executeRoute(db, "marketing_opt_out");

		expect(db.consent_events).toHaveLength(1);
		expect(
			db.audit_logs.filter((row) => row.action === "campaign.response.routed"),
		).toHaveLength(1);
	});

	it("records a retryable failed route status when the first attempt fails after claiming the response", async () => {
		const db = createBaseDb();
		const admin = createFakeAdmin(db);
		let firstAttempt = true;
		const originalFrom = admin.from;
		admin.from = ((table: keyof FakeDb) => {
			const query = originalFrom(table) as ReturnType<typeof originalFrom>;
			if (table !== "consent_events") return query;
			const originalInsert = query.insert.bind(query);
			query.insert = ((row: Row | Row[]) => {
				if (firstAttempt) {
					firstAttempt = false;
					throw new Error("transient consent insert failure");
				}
				return originalInsert(row);
			}) as typeof query.insert;
			return query;
		}) as typeof admin.from;

		await expect(
			executeCampaignResponseRouteInSupabase(admin as never, "ws-1", {
				contactId: "contact-1",
				channelId: "channel-1",
				conversationId: "conversation-1",
				buttonId: "marketing_opt_out",
				buttonTitle: "Button title",
				inboundMessageId: "inbound-1",
				providerMessageId: "wamid.inbound-1",
				originProviderMessageId: "wamid.outbound-1",
			}),
		).rejects.toThrow("transient consent insert failure");
		expect(db.campaign_recipients[0]?.metadata).toMatchObject({
			response: {
				inboundMessageId: "inbound-1",
				routeActionStatus: "failed",
				routeActionError: "transient consent insert failure",
			},
		});

		await expect(
			executeCampaignResponseRouteInSupabase(admin as never, "ws-1", {
				contactId: "contact-1",
				channelId: "channel-1",
				conversationId: "conversation-1",
				buttonId: "marketing_opt_out",
				buttonTitle: "Button title",
				inboundMessageId: "inbound-1",
				providerMessageId: "wamid.inbound-1",
				originProviderMessageId: "wamid.outbound-1",
			}),
		).resolves.toMatchObject({ handled: true, duplicate: false });
		expect(db.consent_events).toHaveLength(1);
		expect(db.campaign_recipients[0]?.metadata).toMatchObject({
			response: {
				inboundMessageId: "inbound-1",
				routeActionStatus: "succeeded",
			},
		});
	});

	it("keeps canonical raw opt-out button ids authoritative over mismatched visible titles", async () => {
		const db = createBaseDb({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					metadata: {
						responseRouteFallbacks: {
							buttonTitleToRouteId: {
								"Sì, 2 idee": "FUT14_SEND_2_IDEAS",
							},
						},
						responseRoutes: {
							marketing_opt_out: {
								label: "Stop promozioni",
								actions: [
									{ type: "record_opt_out", reason: "marketing_button" },
								],
							},
							FUT14_SEND_2_IDEAS: {
								label: "Sì, 2 idee",
								actions: [
									{
										type: "start_journey",
										journeyKey: "quote_qualification_futura_v1",
									},
								],
							},
						},
					},
				},
			],
		});

		await expect(
			executeRoute(db, "marketing_opt_out", { buttonTitle: "Sì, 2 idee" }),
		).resolves.toMatchObject({
			handled: true,
			buttonId: "marketing_opt_out",
			actions: ["consent_opt_out"],
		});
		expect(db.outbox_jobs).toHaveLength(0);
		expect(db.contacts[0]).toMatchObject({
			subscriber_status: "unsubscribed",
			consent_state: "opted_out",
		});
	});

	it("maps visible button-title fallback to canonical route ids before routing", async () => {
		const db = createBaseDb({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					metadata: {
						responseRouteFallbacks: {
							buttonTitleToRouteId: {
								"Sì, 2 idee": "FUT14_SEND_2_IDEAS",
							},
						},
						responseRoutes: {
							FUT14_SEND_2_IDEAS: {
								label: "Sì, 2 idee",
								actions: [
									{ type: "tag_contact", tagLabel: "futura_interested" },
									{
										type: "start_journey",
										journeyKey: "quote_qualification_futura_v1",
									},
								],
							},
						},
					},
				},
			],
			journeys: [
				{
					id: "journey-flow",
					workspace_id: "ws-1",
					name: "Quote qualification",
					status: "active",
					definition: { key: "quote_qualification_futura_v1" },
				},
			],
			journey_versions: [
				{
					id: "journey-version-flow",
					journey_id: "journey-flow",
					version_number: 1,
					graph: {},
				},
			],
		});

		await expect(
			executeRoute(db, "Sì, 2 idee", { buttonTitle: "Sì, 2 idee" }),
		).resolves.toMatchObject({
			handled: true,
			buttonId: "FUT14_SEND_2_IDEAS",
			actions: ["tagged", "journey_queued"],
		});
		expect(db.outbox_jobs[0]).toMatchObject({
			job_type: "journey_trigger",
			payload: expect.objectContaining({ journeyId: "journey-flow" }),
		});
		expect(db.campaign_recipients[0]?.metadata).toMatchObject({
			response: expect.objectContaining({
				buttonId: "FUT14_SEND_2_IDEAS",
				buttonTitle: "Sì, 2 idee",
			}),
		});
	});

	it("does not queue campaign responder draft bridge when route metadata keeps responder automation disabled", async () => {
		const db = createBaseDb({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					metadata: {
						...metadata,
						responderAutomation: { enabled: false },
					},
				},
			],
		});

		await expect(executeRoute(db, "futura_not_booked")).resolves.toMatchObject({
			handled: true,
			buttonId: "futura_not_booked",
		});
		expect(db.outbox_jobs).toEqual(
			expect.not.arrayContaining([
				expect.objectContaining({ job_type: "campaign.responder.draft" }),
			]),
		);
	});

	it("queues one default-off campaign.responder.draft job when campaign responder automation is explicitly enabled", async () => {
		const db = createBaseDb({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					metadata: {
						...metadata,
						responderAutomation: {
							enabled: true,
							agentId: "agent-1",
							agentVersion: "futura-pilot:v1",
							modelProvider: "anthropic",
							modelId: "claude-3-5-haiku-20241022",
						},
					},
				},
			],
		});

		await expect(executeRoute(db, "futura_not_booked")).resolves.toMatchObject({
			handled: true,
			buttonId: "futura_not_booked",
		});
		expect(
			db.outbox_jobs.filter(
				(job) => job.job_type === "campaign.responder.draft",
			),
		).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				job_type: "campaign.responder.draft",
				dedupe_key:
					"campaign.responder.draft:campaign-1:recipient-1:inbound-1:futura-pilot:v1",
				payload: expect.objectContaining({
					enabled: true,
					inboundMessageId: "inbound-1",
					agentId: "agent-1",
					agentVersion: "futura-pilot:v1",
					campaignId: "campaign-1",
					campaignRecipientId: "recipient-1",
					modelProvider: "anthropic",
					modelId: "claude-3-5-haiku-20241022",
				}),
			}),
		]);
		expect(db.outbox_jobs).toEqual(
			expect.not.arrayContaining([
				expect.objectContaining({ job_type: "message.dispatch" }),
			]),
		);

		await expect(executeRoute(db, "futura_not_booked")).resolves.toMatchObject({
			handled: true,
			duplicate: true,
		});
		expect(
			db.outbox_jobs.filter(
				(job) => job.job_type === "campaign.responder.draft",
			),
		).toHaveLength(1);
	});

	it("safely no-ops unknown buttons and unknown campaign source without side effects", async () => {
		const unknownButtonDb = createBaseDb();
		await expect(
			executeRoute(unknownButtonDb, "does_not_exist"),
		).resolves.toMatchObject({
			handled: false,
			reason: "unknown_button",
		});
		expect(unknownButtonDb.campaign_recipients[0]?.metadata).toEqual({});
		expect(unknownButtonDb.consent_events).toHaveLength(0);
		expect(unknownButtonDb.contact_tag_links).toHaveLength(0);

		const unknownSourceDb = createBaseDb();
		await expect(
			executeRoute(unknownSourceDb, "futura_not_booked", {
				originProviderMessageId: "wamid.missing",
				campaignId: null,
				campaignRecipientId: null,
			}),
		).resolves.toMatchObject({ handled: false, reason: "unknown_source" });
		expect(unknownSourceDb.campaign_recipients[0]?.metadata).toEqual({});
		expect(unknownSourceDb.contact_tag_links).toHaveLength(0);
	});

	it("records marketing opt-out even when campaign source cannot be resolved", async () => {
		const db = createBaseDb();

		await expect(
			executeRoute(db, "marketing_opt_out", {
				originProviderMessageId: "wamid.missing",
				campaignId: null,
				campaignRecipientId: null,
			}),
		).resolves.toMatchObject({ handled: false, reason: "unknown_source" });
		expect(db.campaign_recipients[0]?.metadata).toEqual({});
		expect(db.consent_events).toEqual([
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
		expect(db.contacts[0]).toMatchObject({
			subscriber_status: "unsubscribed",
			consent_state: "opted_out",
		});
	});

	it("sends a configured acknowledgement and archives the conversation for negative button automation", async () => {
		const db = createBaseDb({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					metadata: {
						responseRoutes: {
							marketing_opt_out: {
								label: "Non contattatemi",
								actions: [
									{ type: "record_opt_out", reason: "marketing_button" },
									{
										type: "send_acknowledgement",
										body: "Perfetto, non ti invieremo altre promozioni. Grazie!",
										allowAfterOptOut: true,
									},
									{
										type: "archive_conversation",
										reason: "negative_button_ack_sent",
									},
								],
							},
						},
						buttonReplyAutomation: { enabled: true },
					},
				},
			],
		});

		await expect(executeRoute(db, "marketing_opt_out")).resolves.toMatchObject({
			handled: true,
			actions: [
				"consent_opt_out",
				"acknowledgement_queued",
				"conversation_archived",
			],
		});
		expect(db.messages).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					direction: "outbound",
					status: "queued",
					send_mode: "freeform",
					body: "Perfetto, non ti invieremo altre promozioni. Grazie!",
					payload: expect.objectContaining({
						allowUnsubscribedTransactionalAck: true,
						campaignResponseAction: "send_acknowledgement",
					}),
				}),
			]),
		);
		expect(
			db.outbox_jobs.filter((job) => job.job_type === "message.dispatch"),
		).toHaveLength(1);
		expect(db.conversations[0]).toMatchObject({
			archived_at: expect.any(String),
			closed_at: expect.any(String),
			metadata: expect.objectContaining({
				campaignResponseArchive: expect.objectContaining({
					reason: "negative_button_ack_sent",
					buttonId: "marketing_opt_out",
				}),
			}),
		});
	});

	it("does not run configured button reply automation actions when the campaign switch is off", async () => {
		const db = createBaseDb({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					metadata: {
						responseRoutes: {
							marketing_opt_out: {
								label: "Non contattatemi",
								actions: [
									{ type: "record_opt_out", reason: "marketing_button" },
									{
										type: "send_acknowledgement",
										body: "Ok, non ti scriviamo più.",
									},
									{ type: "archive_conversation" },
									{
										type: "start_journey",
										journeyId: "journey-1",
									},
								],
							},
						},
						buttonReplyAutomation: { enabled: false },
					},
				},
			],
		});

		await expect(executeRoute(db, "marketing_opt_out")).resolves.toMatchObject({
			handled: true,
			actions: ["consent_opt_out", "journey_queued"],
		});
		expect(db.messages).toHaveLength(1);
		expect(db.outbox_jobs).toEqual([
			expect.objectContaining({ job_type: "journey_trigger" }),
		]);
		expect(db.conversations[0]?.archived_at).toBeUndefined();
	});

	it("does not link a configured tagId from another workspace", async () => {
		const db = createBaseDb({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					metadata: {
						responseRoutes: {
							futura_already_booked: {
								label: "Ho già prenotato",
								actions: [{ type: "tag_contact", tagId: "tag-other" }],
							},
						},
					},
				},
			],
			tags: [
				{
					id: "tag-other",
					workspace_id: "ws-2",
					label: "Wrong workspace",
				},
			],
		});

		await expect(
			executeRoute(db, "futura_already_booked"),
		).resolves.toMatchObject({ handled: true, actions: ["audit"] });
		expect(db.contact_tag_links).toHaveLength(0);
		expect(db.audit_logs).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					action: "campaign.response.tag_workspace_mismatch",
				}),
			]),
		);
	});

	it("preserves the first campaign response and ignores later different buttons", async () => {
		const db = createBaseDb();

		await executeRoute(db, "futura_already_booked");
		await expect(
			executeRoute(db, "futura_not_booked", {
				inboundMessageId: "inbound-2",
				providerMessageId: "wamid.inbound-2",
			}),
		).resolves.toMatchObject({
			handled: false,
			reason: "not_first_response",
		});

		expect(db.campaign_recipients[0]?.metadata).toMatchObject({
			response: { buttonId: "futura_already_booked" },
		});
		expect(db.contact_tag_links).toHaveLength(1);
		expect(db.conversations[0]).toMatchObject({ status: "resolved" });
	});
});
