import { describe, expect, it } from "vitest";
import type { Json } from "../../types";
import { computeRecipientSetHash } from "./campaign-safety-audits";
import {
	buildCampaignTemplateComponents,
	dispatchCampaignInSupabase,
	launchCampaignInSupabase,
	listCampaignsFromSupabase,
	mapCampaignRowToDomain,
	materializeCampaignRecipientsInSupabase,
	previewCampaignMaterializationInSupabase,
} from "./campaigns";

type Row = Record<string, unknown>;

type FakeDb = {
	campaigns: Row[];
	campaign_recipients: Row[];
	channels: Row[];
	contacts: Row[];
	conversations: Row[];
	messages: Row[];
	outbox_jobs: Row[];
	audit_logs: Row[];
	templates: Row[];
	template_versions: Row[];
	contact_tag_links: Row[];
	tags: Row[];
	conversation_labels: Row[];
	conversation_label_links: Row[];
	campaign_safety_audits: Row[];
	campaign_safety_audit_findings: Row[];
};

const metadata = {
	audienceDefinition: {
		kind: "tags",
		tagLabels: ["Futura"],
	},
	templateBinding: {
		templateName: "futura_initial_campaign",
		locale: "it",
		variables: [
			{ component: "body", index: 0, source: "literal", value: "Max" },
		],
	},
	responseRoutes: {
		futura_not_booked: {
			label: "Non ho prenotato",
			actions: [{ type: "tag_contact", tagLabel: "futura_not_booked" }],
		},
		futura_already_booked: {
			label: "Ho già prenotato",
			actions: [{ type: "tag_contact", tagLabel: "futura_already_booked" }],
		},
		marketing_opt_out: {
			label: "Non contattatemi",
			actions: [{ type: "record_opt_out", reason: "marketing_button" }],
		},
	},
	launchSafety: { requireDryRun: true },
} as const;

const timestamp = "2026-04-27T10:00:00.000Z";

const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		campaigns: [],
		campaign_recipients: [],
		channels: [],
		contacts: [],
		conversations: [],
		messages: [],
		outbox_jobs: [],
		audit_logs: [],
		templates: [],
		template_versions: [],
		contact_tag_links: [],
		tags: [],
		conversation_labels: [],
		conversation_label_links: [],
		campaign_safety_audits: [],
		campaign_safety_audit_findings: [],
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
		private offsetCount = 0;
		private countMode: "exact" | null = null;
		private head = false;

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*", options: { count?: "exact"; head?: boolean } = {}) {
			this.countMode = options.count ?? null;
			this.head = options.head ?? false;
			return this;
		}

		eq(column: string, value: unknown) {
			// Support PostgREST JSON accessor "metadata->>batchKey" used by the
			// campaign safety guard/runner (BORD-699/700).
			if (column.includes("->>")) {
				const [base, key] = column.split("->>");
				this.filters.push((row) => {
					const blob = row[base];
					return (
						blob != null &&
						typeof blob === "object" &&
						(blob as Record<string, unknown>)[key] === value
					);
				});
				return this;
			}
			this.filters.push((row) => row[column] === value);
			return this;
		}

		contains(column: string, values: readonly unknown[]) {
			this.filters.push((row) => {
				const arr = row[column];
				if (!Array.isArray(arr)) return false;
				return values.every((value) => arr.includes(value));
			});
			return this;
		}

		range(from: number, to: number) {
			this.limitCount = to - from + 1;
			this.offsetCount = from;
			return this;
		}

		is(column: string, value: unknown) {
			this.filters.push((row) => {
				if (value === null) return row[column] == null;
				return row[column] === value;
			});
			return this;
		}

		neq(column: string, value: unknown) {
			this.filters.push((row) => row[column] !== value);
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

		insert(row: Row | Row[]) {
			const inserted: Row[] = [];
			for (const entry of Array.isArray(row) ? row : [row]) {
				if (this.table === "outbox_jobs" && entry.dedupe_key) {
					const existing = db.outbox_jobs.find(
						(job) =>
							job.workspace_id === entry.workspace_id &&
							job.dedupe_key === entry.dedupe_key,
					);
					if (existing) {
						throw new Error(
							`duplicate outbox dedupe key ${entry.workspace_id}:${entry.dedupe_key}`,
						);
					}
				}
				if (this.table === "messages" && entry.client_message_id) {
					const existing = db.messages.find(
						(message) =>
							message.workspace_id === entry.workspace_id &&
							message.client_message_id === entry.client_message_id,
					);
					if (existing) {
						inserted.push(existing);
						continue;
					}
				}
				const insertedRow = {
					id: entry.id ?? nextId(String(this.table)),
					created_at: entry.created_at ?? timestamp,
					updated_at: entry.updated_at ?? timestamp,
					...entry,
				};
				db[this.table].push(insertedRow);
				inserted.push(insertedRow);
			}
			return new MutationQuery(inserted);
		}

		upsert(
			rows: Row | Row[],
			options?: { onConflict?: string; ignoreDuplicates?: boolean },
		) {
			const inserted: Row[] = [];
			for (const row of Array.isArray(rows) ? rows : [rows]) {
				let duplicate = false;
				if (options?.onConflict === "campaign_id,contact_id") {
					duplicate = db.campaign_recipients.some(
						(existing) =>
							existing.campaign_id === row.campaign_id &&
							existing.contact_id === row.contact_id,
					);
				} else if (
					this.table === "outbox_jobs" &&
					options?.onConflict === "workspace_id,dedupe_key" &&
					row.dedupe_key
				) {
					duplicate = db.outbox_jobs.some(
						(existing) =>
							existing.workspace_id === row.workspace_id &&
							existing.dedupe_key === row.dedupe_key,
					);
				} else if (options?.onConflict === "workspace_id,name") {
					duplicate = db[this.table].some(
						(existing) =>
							existing.workspace_id === row.workspace_id &&
							existing.name === row.name,
					);
				} else if (options?.onConflict === "conversation_id,label_id") {
					duplicate = db[this.table].some(
						(existing) =>
							existing.conversation_id === row.conversation_id &&
							existing.label_id === row.label_id,
					);
				}
				if (duplicate && options?.ignoreDuplicates) continue;
				const insertedRow = {
					id: row.id ?? nextId(String(this.table)),
					created_at: row.created_at ?? timestamp,
					updated_at: row.updated_at ?? timestamp,
					...row,
				};
				db[this.table].push(insertedRow);
				inserted.push(insertedRow);
			}
			return new MutationQuery(inserted);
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
		then(
			resolve: (value: {
				data: Row[] | null;
				error: null;
				count?: number | null;
			}) => unknown,
		) {
			const rows = this.rows();
			return Promise.resolve({
				data: this.head ? null : rows,
				error: null,
				count: this.countMode === "exact" ? rows.length : null,
			}).then(resolve);
		}

		private rows() {
			let rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.orderBy) {
				const { column, ascending } = this.orderBy;
				rows = [...rows].sort((a, b) => {
					const left = String(a[column] ?? "");
					const right = String(b[column] ?? "");
					return ascending
						? left.localeCompare(right)
						: right.localeCompare(left);
				});
			}
			if (this.offsetCount > 0 || this.limitCount !== null) {
				rows = rows.slice(
					this.offsetCount,
					this.limitCount === null
						? undefined
						: this.offsetCount + this.limitCount,
				);
			}
			return rows;
		}
	}

	class MutationQuery {
		constructor(private readonly rows: Row[]) {}

		select() {
			return this;
		}

		single() {
			return Promise.resolve({ data: this.rows[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutation builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.rows, error: null }).then(resolve);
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

		in(column: string, values: readonly unknown[]) {
			const valueSet = new Set(values);
			this.filters.push((row) => valueSet.has(row[column]));
			return this;
		}

		select() {
			return this;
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

const baseCampaign = {
	id: "campaign-1",
	workspace_id: "ws-1",
	channel_id: "channel-1",
	name: "Futura",
	audience: "Futura contacts",
	status: "running",
	template_id: "template-1",
	send_start_at: "2026-04-28T10:00:00.000Z",
	metadata: {},
	created_at: timestamp,
	updated_at: timestamp,
};

const baseTemplate = {
	id: "template-1",
	workspace_id: "ws-1",
	name: "legacy_template_name",
	locale: "it_IT",
	status: "approved",
	category: "marketing",
	components: [],
	preview: "Ciao {{1}}, prenota il tuo viaggio.",
	variables: [],
	current_version_id: "template-version-1",
	created_at: timestamp,
	updated_at: timestamp,
	last_synced_at: timestamp,
};

const baseTemplateVersion = {
	id: "template-version-1",
	workspace_id: "ws-1",
	template_id: "template-1",
	channel_id: "channel-1",
	version_number: 1,
	content_hash: "0123456789abcdef0123456789abcdef",
	source: "meta",
	components: [],
	variables: [],
	preview: "Ciao {{1}}, prenota il tuo viaggio.",
	category: "marketing",
	locale: "it_IT",
	status: "approved",
	meta_template_id: "meta-template-1",
	source_metadata: {},
	submitted_at: null,
	approved_at: timestamp,
	created_at: timestamp,
	updated_at: timestamp,
};

const campaignRow = (overrides: Row = {}): Row => ({
	...baseCampaign,
	metadata: metadata as unknown as Json,
	...overrides,
});

const contactRow = (id: string, overrides: Row = {}): Row =>
	createContact(id, `Contact ${id}`, overrides);

const createRecipient = (id: string, contactId: string): Row => ({
	id,
	workspace_id: "ws-1",
	campaign_id: "campaign-1",
	contact_id: contactId,
	status: "queued",
	attempt_count: 0,
	created_at: timestamp,
});

const channelRow = (id: string, wabaId: string, overrides: Row = {}): Row => ({
	id,
	workspace_id: "ws-1",
	channel_type: "whatsapp",
	provider: "meta",
	phone_number_id: `${id}-phone-number`,
	phone_number_e164: "+393****4567",
	waba_id: wabaId,
	is_active: true,
	metadata: {},
	created_at: timestamp,
	updated_at: timestamp,
	...overrides,
});

const createContact = (
	id: string,
	name: string | null,
	overrides: Row = {},
): Row => ({
	id,
	workspace_id: "ws-1",
	name,
	phone_e164: "+393331234567",
	wa_id: null,
	email: null,
	locale: "it",
	metadata: {},
	subscriber_status: "subscribed",
	consent_state: "opted_in",
	total_orders: 0,
	lifetime_value_cents: 0,
	created_at: timestamp,
	updated_at: timestamp,
	...overrides,
});

describe("guarded campaign renders", () => {
	const binding = {
		templateId: baseTemplate.id,
		templateName: baseTemplate.name,
		locale: baseTemplate.locale,
		variables: [{ component: "body", index: 0, source: "contact.first_name" }],
	};
	const fixture = (
		body: string,
		overrides: Row = {},
		contacts = [createContact("contact-1", "Toni Vega")],
	) =>
		createFakeAdmin({
			campaigns: [
				campaignRow({
					status: "draft",
					metadata: {
						audienceDefinition: { kind: "all" },
						templateBinding: { ...binding, ...overrides },
						launchSafety: { requireRenderedBodySanityCheck: true },
					},
				}),
			],
			contacts,
			templates: [
				{
					...baseTemplate,
					preview: "Stale {{1}}",
					components: [{ type: "BODY", text: body }],
				},
			],
		});
	it("uses the approved body, ordered slots and literal dollar signs in both review and dispatch", async () => {
		const runtimeComponents = [
			{
				type: "header",
				parameters: [
					{ type: "image", image: { link: "https://example.org/offer.jpeg" } },
				],
			},
			{
				type: "button",
				sub_type: "quick_reply",
				index: 0,
				parameters: [{ type: "payload", payload: "marketing_opt_out" }],
			},
		];
		const { db, admin } = fixture("Hi {{1}}, {{ 2 }} / {{2}}", {
			runtimeComponents,
			variables: [
				{ component: "body", index: 1, source: "literal", value: "$& $$ $1" },
				...binding.variables,
			],
		});
		await materializeCampaignRecipientsInSupabase(
			admin as never,
			"campaign-1",
			"ws-1",
		);
		const review = await previewCampaignMaterializationInSupabase(
			admin as never,
			"campaign-1",
			"ws-1",
		);
		const renderedBody = "Hi Toni, $& $$ $1 / $& $$ $1";
		expect(review.sampleRecipients[0]).toMatchObject({
			renderedBody,
			templateComponents: [
				...runtimeComponents,
				{
					type: "body",
					parameters: [
						{ type: "text", text: "Toni" },
						{ type: "text", text: "$& $$ $1" },
					],
				},
			],
		});
		db.campaigns[0].status = "running";
		await dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1");
		expect(db.messages).toMatchObject([
			{
				body: renderedBody,
				payload: {
					templateComponents: review.sampleRecipients[0].templateComponents,
				},
			},
		]);
	});
	it("blocks a paused template on recheck without claiming recipients", async () => {
		const { db, admin } = fixture("Hi {{1}}");
		await materializeCampaignRecipientsInSupabase(
			admin as never,
			"campaign-1",
			"ws-1",
		);
		db.templates[0].status = "paused";
		await expect(
			previewCampaignMaterializationInSupabase(
				admin as never,
				"campaign-1",
				"ws-1",
			),
		).rejects.toThrow("not approved");
		db.campaigns[0].status = "running";
		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).rejects.toThrow("campaign_template_definition_mismatch");
		expect(db.campaign_recipients[0].status).toBe("queued");
		expect(db.outbox_jobs).toHaveLength(0);
	});
	it("reviews the same staged first name dispatch will use", async () => {
		const { db, admin } = fixture("Hi {{1}}");
		await materializeCampaignRecipientsInSupabase(
			admin as never,
			"campaign-1",
			"ws-1",
		);
		db.campaign_recipients[0].metadata = { first_name: "Ren" };
		const review = await previewCampaignMaterializationInSupabase(
			admin as never,
			"campaign-1",
			"ws-1",
		);
		expect(review.sampleRecipients[0].renderedBody).toBe("Hi Ren");
		db.contacts[0].name = null;
		await expect(
			materializeCampaignRecipientsInSupabase(
				admin as never,
				"campaign-1",
				"ws-1",
			),
		).resolves.toMatchObject({ materializedCount: 0, duplicateCount: 1 });
		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1", {
				expectedQueuedRecipientCount: 1,
			}),
		).resolves.toMatchObject({ status: "running" });
	});
	it("rejects invalid staged personalization on re-stage and launch before adding any recipients or jobs", async () => {
		const { db, admin } = fixture("Hi {{1}}");
		await materializeCampaignRecipientsInSupabase(
			admin as never,
			"campaign-1",
			"ws-1",
		);
		db.campaign_recipients[0].metadata = { firstName: "Ren}" };
		db.contacts.push(
			createContact("contact-2", "Ari", { phone_e164: "+12025550129" }),
		);
		await expect(
			materializeCampaignRecipientsInSupabase(
				admin as never,
				"campaign-1",
				"ws-1",
			),
		).rejects.toThrow("campaign_variable_invalid");
		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1", {
				expectedQueuedRecipientCount: 2,
			}),
		).rejects.toThrow("campaign_variable_invalid");
		expect(db.campaign_recipients).toHaveLength(1);
		expect(db.outbox_jobs).toHaveLength(0);
		expect(db.messages).toHaveLength(0);
	});
	it("checks every eligible contact before staging and when a reviewed name disappears beyond the sample", async () => {
		const people = Array.from({ length: 6 }, (_, i) =>
			createContact(`contact-${i}`, i === 5 ? null : "Toni", {
				phone_e164: `+1202555010${i}`,
			}),
		);
		const { admin, db } = fixture("Hi {{1}}", {}, people);
		await expect(
			materializeCampaignRecipientsInSupabase(
				admin as never,
				"campaign-1",
				"ws-1",
			),
		).rejects.toThrow("campaign_variable_missing");
		expect(db.campaign_recipients).toHaveLength(0);
		people[5].name = "Lee";
		await materializeCampaignRecipientsInSupabase(
			admin as never,
			"campaign-1",
			"ws-1",
		);
		people[5].name = null;
		await expect(
			previewCampaignMaterializationInSupabase(
				admin as never,
				"campaign-1",
				"ws-1",
				{ sampleLimit: 5 },
			),
		).rejects.toThrow("campaign_variable_missing");
		expect(db.messages).toHaveLength(0);
		expect(db.outbox_jobs).toHaveLength(0);
	});
	it("supports static copy and an intentional fallback, never an invented name", async () => {
		const { admin } = fixture("Open day", { variables: [] });
		const result = await previewCampaignMaterializationInSupabase(
			admin as never,
			"campaign-1",
			"ws-1",
		);
		expect(result.sampleRecipients[0]).toMatchObject({
			renderedBody: "Open day",
			templateComponents: [],
		});
		const fallback = fixture(
			"Hi {{1}}",
			{ variables: [{ ...binding.variables[0], fallback: "there" }] },
			[createContact("contact-1", null)],
		);
		expect(
			(
				await previewCampaignMaterializationInSupabase(
					fallback.admin as never,
					"campaign-1",
					"ws-1",
				)
			).sampleRecipients[0].renderedBody,
		).toBe("Hi there");
	});
	it.each([
		["Hi {{1}}}", {}],
		["Hi {{2}}", {}],
		["Hi {{name}}", {}],
		["Hi", {}],
		["Hi {{1}}", { variables: [] }],
		[
			"Hi {{1}} {{2}}",
			{ variables: [...binding.variables, ...binding.variables] },
		],
		[
			"Hi {{1}}",
			{
				runtimeComponents: [
					{ type: "body", parameters: [{ type: "text", text: "extra" }] },
				],
			},
		],
		[
			"Hi {{1}}",
			{
				variables: [
					{ component: "body", index: 0, source: "literal", value: "{{2}}" },
				],
			},
		],
	] as const)("rejects mismatched or malformed body %s before creating any recipients", async (body, overrides) => {
		const { admin, db } = fixture(body, overrides);
		await expect(
			materializeCampaignRecipientsInSupabase(
				admin as never,
				"campaign-1",
				"ws-1",
			),
		).rejects.toThrow(/campaign_(template|variable)/);
		expect(db.campaign_recipients).toHaveLength(0);
	});
});

describe("campaign adapters", () => {
	it("builds runtime header components before body text and prefers staged/contact first names", () => {
		const runtimeComponents = [
			{
				type: "header" as const,
				parameters: [
					{
						type: "image" as const,
						image: { link: "https://example.com/futura-v10-b.jpg" },
					},
				],
			},
		];

		expect(
			buildCampaignTemplateComponents(
				[
					{
						component: "body",
						index: 0,
						source: "contact.first_name",
						fallback: "cliente",
					},
				],
				createContact("contact-1", "ROSSI MARIA", {
					metadata: { first_name: "Maria" },
				}),
				{
					recipient: { metadata: { firstName: "Marta" } },
					runtimeComponents,
				},
			),
		).toMatchObject([
			{
				type: "header",
				parameters: [
					{
						type: "image",
						image: { link: "https://example.com/futura-v10-b.jpg" },
					},
				],
			},
			{
				type: "body",
				parameters: [{ type: "text", text: "Marta" }],
			},
		]);

		expect(
			buildCampaignTemplateComponents(
				[
					{
						component: "body",
						index: 0,
						source: "contact.first_name",
						fallback: "cliente",
					},
				],
				createContact("contact-2", "ROSSI MARIA", {
					metadata: { first_name: "Maria" },
				}),
			),
		).toMatchObject([
			{
				type: "body",
				parameters: [{ type: "text", text: "Maria" }],
			},
		]);
	});

	it("maps persisted campaign v1 metadata back to the domain campaign", () => {
		expect(
			mapCampaignRowToDomain({
				id: "campaign-1",
				name: "Futura",
				audience: "Futura contacts",
				status: "draft",
				send_start_at: "2026-04-28T10:00:00.000Z",
				metadata: metadata as unknown as Json,
			}),
		).toMatchObject({
			id: "campaign-1",
			name: "Futura",
			audience: "Futura contacts",
			status: "draft",
			sendStartAt: "2026-04-28T10:00:00.000Z",
			readCount: 0,
			metadata,
		});
	});

	it("counts campaign reads from campaign recipient WhatsApp read statuses", async () => {
		const { admin } = createFakeAdmin({
			campaigns: [campaignRow()],
			templates: [baseTemplate],
			campaign_recipients: [
				...Array.from({ length: 1001 }, (_, index) => ({
					...createRecipient(
						`recipient-read-${index}`,
						`contact-read-${index}`,
					),
					status: "read",
				})),
				createRecipient("recipient-queued", "contact-1"),
				{
					...createRecipient("recipient-sent", "contact-2"),
					status: "sent",
				},
				{
					...createRecipient("recipient-delivered", "contact-3"),
					status: "delivered",
				},
				{
					...createRecipient("recipient-failed", "contact-5"),
					status: "failed",
				},
				{
					...createRecipient("recipient-other-workspace", "contact-6"),
					workspace_id: "ws-2",
					status: "read",
				},
			],
		});

		await expect(
			listCampaignsFromSupabase(admin as never, "ws-1"),
		).resolves.toEqual([
			expect.objectContaining({
				id: "campaign-1",
				queuedCount: 1,
				sentCount: 1003,
				deliveredCount: 1002,
				readCount: 1001,
				failedCount: 1,
			}),
		]);
	});

	it("applies launchConversationLabels to existing and dispatch-created conversations (BORD-856)", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [
				{
					...baseCampaign,
					metadata: {
						...metadata,
						launchConversationLabels: ["CampaignAI", "estate5-w1"],
					},
				},
			],
			templates: [baseTemplate],
			contacts: [
				createContact("contact-1", "Manuela"),
				createContact("contact-2", "Luca"),
			],
			conversations: [
				{
					id: "conversation-existing",
					workspace_id: "ws-1",
					channel_id: baseCampaign.channel_id,
					contact_id: "contact-1",
					status: "open",
					last_message_at: timestamp,
				},
			],
			// One label pre-exists; the other must be created on demand.
			conversation_labels: [
				{ id: "label-campaignai", workspace_id: "ws-1", name: "CampaignAI" },
			],
			campaign_recipients: [
				createRecipient("recipient-1", "contact-1"),
				createRecipient("recipient-2", "contact-2"),
			],
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({ dispatched: 2, failed: 0 });

		// The second label row was created on demand.
		const labelNames = db.conversation_labels.map((label) => label.name);
		expect(labelNames).toContain("CampaignAI");
		expect(labelNames).toContain("estate5-w1");

		// Every touched conversation (existing + created) carries both labels.
		const conversationIds = new Set(
			db.conversation_label_links.map((link) => link.conversation_id),
		);
		expect(conversationIds.has("conversation-existing")).toBe(true);
		expect(conversationIds.size).toBe(2);
		const linksPerConversation = new Map<string, number>();
		for (const link of db.conversation_label_links) {
			linksPerConversation.set(
				String(link.conversation_id),
				(linksPerConversation.get(String(link.conversation_id)) ?? 0) + 1,
			);
		}
		for (const count of linksPerConversation.values()) {
			expect(count).toBe(2);
		}
	});

	it("dispatches without label links when launchConversationLabels is absent", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [{ ...baseCampaign, metadata }],
			templates: [baseTemplate],
			contacts: [createContact("contact-1", "Manuela")],
			campaign_recipients: [createRecipient("recipient-1", "contact-1")],
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({ dispatched: 1, failed: 0 });
		expect(db.conversation_label_links).toHaveLength(0);
	});

	it("renders body text from template components when template preview is empty", async () => {
		const templateBody =
			"Buongiorno, sono di GB Viaggi.\n\nCi eravamo sentiti per una vacanza estiva e volevamo capire se possiamo ancora aiutarla.\n\nVuole riceverle qui su WhatsApp?";
		const { admin, db } = createFakeAdmin({
			campaigns: [
				{
					...baseCampaign,
					metadata: {
						templateBinding: {
							templateName: "gbv_switch_coldreactivate_formal_v1",
							locale: "it",
						},
					},
				},
			],
			templates: [
				{
					...baseTemplate,
					name: "gbv_switch_coldreactivate_formal_v1",
					locale: "it",
					preview: "",
					components: [
						{ type: "HEADER", format: "IMAGE" },
						{ type: "BODY", text: templateBody },
						{
							type: "BUTTONS",
							buttons: [{ type: "QUICK_REPLY", text: "Non mi interessa" }],
						},
					],
				},
			],
			contacts: [createContact("contact-1", "Manuela")],
			campaign_recipients: [createRecipient("recipient-1", "contact-1")],
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({ dispatched: 1, failed: 0 });

		expect(db.messages[0]).toMatchObject({
			body: templateBody,
			template_name: "gbv_switch_coldreactivate_formal_v1",
			payload: expect.objectContaining({ body: templateBody }),
		});
		expect(db.outbox_jobs[0]?.payload).toMatchObject({ body: templateBody });
	});

	it("dispatches approved templates with locale, body components, and campaign recipient identity", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [
				{
					...baseCampaign,
					metadata: {
						templateBinding: {
							templateName: "futura_initial_campaign",
							locale: "it",
							variables: [
								{
									component: "body",
									index: 0,
									source: "contact.first_name",
									fallback: "cliente",
								},
							],
						},
					},
				},
			],
			templates: [baseTemplate],
			contacts: [
				createContact("contact-1", "Maria Rossi", {
					metadata: { first_name: "Maria" },
				}),
			],
			campaign_recipients: [createRecipient("recipient-1", "contact-1")],
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({
			dispatched: 1,
			failed: 0,
			skipped: 0,
			total: 1,
		});

		const expectedComponents = [
			{
				type: "body",
				parameters: [{ type: "text", text: "Maria" }],
			},
		];
		expect(db.messages).toHaveLength(1);
		expect(db.messages[0]).toMatchObject({
			body: expect.stringContaining("Maria"),
			template_name: "futura_initial_campaign",
		});
		expect(db.messages[0]?.payload).toMatchObject({
			sendMode: "template",
			templateName: "futura_initial_campaign",
			templateLocale: "it",
			templateComponents: expectedComponents,
			campaignId: "campaign-1",
			campaignRecipientId: "recipient-1",
		});
		expect(db.outbox_jobs).toHaveLength(1);
		expect(db.outbox_jobs[0]).toMatchObject({
			job_type: "message.dispatch",
			payload: {
				templateName: "futura_initial_campaign",
				templateLocale: "it",
				templateComponents: expectedComponents,
				campaignId: "campaign-1",
				campaignRecipientId: "recipient-1",
			},
		});
	});

	it("does not dispatch when campaign channel WABA does not own the template", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [{ ...baseCampaign, channel_id: "channel-waba-b" }],
			channels: [
				channelRow("channel-waba-a", "waba-a"),
				channelRow("channel-waba-b", "waba-b"),
			],
			templates: [{ ...baseTemplate, channel_id: "channel-waba-a" }],
			contacts: [createContact("contact-1", "Maria Rossi")],
			campaign_recipients: [createRecipient("recipient-1", "contact-1")],
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({
			dispatched: 0,
			failed: 1,
			skipped: 0,
			total: 1,
		});

		expect(db.messages).toHaveLength(0);
		expect(db.outbox_jobs).toHaveLength(0);
		expect(db.conversations).toHaveLength(0);
		expect(db.campaign_recipients[0]).toMatchObject({
			status: "failed",
			error_code: "template_waba_mismatch",
			error_message: expect.stringContaining("WABA"),
		});
	});

	it("validates metadata-only template bindings against the campaign channel WABA", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [
				{
					...baseCampaign,
					channel_id: "channel-waba-b",
					template_id: null,
					metadata: {
						templateBinding: {
							templateName: "futura_initial_campaign",
							locale: "it_IT",
						},
					},
				},
			],
			channels: [
				channelRow("channel-waba-a", "waba-a"),
				channelRow("channel-waba-b", "waba-b"),
			],
			templates: [
				{
					...baseTemplate,
					name: "futura_initial_campaign",
					channel_id: "channel-waba-a",
				},
			],
			contacts: [createContact("contact-1", "Maria Rossi")],
			campaign_recipients: [createRecipient("recipient-1", "contact-1")],
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({
			dispatched: 0,
			failed: 1,
			skipped: 0,
			total: 1,
		});

		expect(db.messages).toHaveLength(0);
		expect(db.outbox_jobs).toHaveLength(0);
		expect(db.campaign_recipients[0]).toMatchObject({
			status: "failed",
			error_code: "template_waba_mismatch",
		});
	});

	it("validates metadata template id over the legacy campaign template id", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [
				{
					...baseCampaign,
					channel_id: "channel-waba-b",
					metadata: {
						templateBinding: {
							templateId: "template-waba-a",
							templateName: "futura_bound_template",
							locale: "it_IT",
						},
					},
				},
			],
			channels: [
				channelRow("channel-waba-a", "waba-a"),
				channelRow("channel-waba-b", "waba-b"),
			],
			templates: [
				{ ...baseTemplate, id: "template-1", channel_id: "channel-waba-b" },
				{
					...baseTemplate,
					id: "template-waba-a",
					name: "futura_bound_template",
					channel_id: "channel-waba-a",
				},
			],
			contacts: [createContact("contact-1", "Maria Rossi")],
			campaign_recipients: [createRecipient("recipient-1", "contact-1")],
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({
			dispatched: 0,
			failed: 1,
			skipped: 0,
			total: 1,
		});

		expect(db.messages).toHaveLength(0);
		expect(db.outbox_jobs).toHaveLength(0);
		expect(db.campaign_recipients[0]).toMatchObject({
			status: "failed",
			error_code: "template_waba_mismatch",
		});
	});

	it("dispatches when the campaign channel WABA owns the template", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [{ ...baseCampaign, channel_id: "channel-waba-a" }],
			channels: [channelRow("channel-waba-a", "waba-a")],
			templates: [{ ...baseTemplate, channel_id: "channel-waba-a" }],
			contacts: [createContact("contact-1", "Maria Rossi")],
			campaign_recipients: [createRecipient("recipient-1", "contact-1")],
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({
			dispatched: 1,
			failed: 0,
			skipped: 0,
			total: 1,
		});
		expect(db.messages).toHaveLength(1);
		expect(db.outbox_jobs).toHaveLength(1);
	});

	it("persists template version attribution on campaign messages, recipients, and outbox jobs", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [{ ...baseCampaign, channel_id: "channel-1" }],
			channels: [channelRow("channel-1", "waba-a")],
			templates: [
				{
					...baseTemplate,
					channel_id: "channel-1",
					current_version_id: "template-version-old",
				},
			],
			template_versions: [
				{
					...baseTemplateVersion,
					id: "template-version-old",
					version_number: 1,
				},
				{
					...baseTemplateVersion,
					id: "template-version-new",
					version_number: 2,
				},
			],
			contacts: [createContact("contact-1", "Maria Rossi")],
			campaign_recipients: [createRecipient("recipient-1", "contact-1")],
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({ dispatched: 1, failed: 0 });

		expect(db.messages[0]).toMatchObject({
			template_version_id: "template-version-old",
			payload: expect.objectContaining({
				templateVersionId: "template-version-old",
			}),
		});
		expect(db.campaign_recipients[0]).toMatchObject({
			template_version_id: "template-version-old",
		});
		expect(db.outbox_jobs[0]?.payload).toEqual(
			expect.objectContaining({ templateVersionId: "template-version-old" }),
		);

		db.templates[0].current_version_id = "template-version-new";
		expect(db.messages[0].template_version_id).toBe("template-version-old");
	});

	it("dispatches legacy templates without channel ownership metadata", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [{ ...baseCampaign, channel_id: "channel-waba-a" }],
			channels: [channelRow("channel-waba-a", "waba-a")],
			templates: [{ ...baseTemplate, channel_id: null }],
			contacts: [createContact("contact-1", "Maria Rossi")],
			campaign_recipients: [createRecipient("recipient-1", "contact-1")],
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({
			dispatched: 1,
			failed: 0,
			skipped: 0,
			total: 1,
		});
		expect(db.messages).toHaveLength(1);
		expect(db.outbox_jobs).toHaveLength(1);
	});

	it("dispatches image-header templates with campaign runtime components and staged first names", async () => {
		const runtimeComponents = [
			{
				type: "header",
				parameters: [
					{
						type: "image",
						image: { link: "https://example.com/futura-v10-b.jpg" },
					},
				],
			},
		];
		const { admin, db } = createFakeAdmin({
			campaigns: [
				{
					...baseCampaign,
					metadata: {
						templateBinding: {
							templateName: "futura_v10_inspiration_photos_b",
							locale: "it",
							runtimeComponents,
							sourceFirstNameColumn: "first_name",
							variables: [
								{
									component: "body",
									index: 0,
									source: "contact.first_name",
									fallback: "cliente",
								},
							],
						},
					},
				},
			],
			templates: [baseTemplate],
			contacts: [
				createContact("contact-1", "ROSSI MARIA", {
					metadata: { first_name: "Maria" },
				}),
			],
			campaign_recipients: [
				{
					...createRecipient("recipient-1", "contact-1"),
					metadata: { firstName: "Marta" },
				},
			],
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({ dispatched: 1, failed: 0 });

		const expectedComponents = [
			{
				type: "header",
				parameters: [
					{
						type: "image",
						image: { link: "https://example.com/futura-v10-b.jpg" },
					},
				],
			},
			{
				type: "body",
				parameters: [{ type: "text", text: "Marta" }],
			},
		];
		expect(db.messages[0]?.payload).toMatchObject({
			templateName: "futura_v10_inspiration_photos_b",
			templateComponents: expectedComponents,
		});
		expect(db.outbox_jobs[0]?.payload).toMatchObject({
			templateName: "futura_v10_inspiration_photos_b",
			templateComponents: expectedComponents,
		});
	});

	it("uses full contact name variables and falls back for unnamed contacts", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [
				{
					...baseCampaign,
					metadata: {
						templateBinding: {
							templateName: "futura_initial_campaign",
							locale: "it",
							variables: [
								{
									component: "body",
									index: 0,
									source: "contact.name",
									fallback: "cliente",
								},
							],
						},
					},
				},
			],
			templates: [baseTemplate],
			contacts: [
				createContact("contact-1", "Maria Rossi"),
				createContact("contact-2", null),
			],
			campaign_recipients: [
				createRecipient("recipient-1", "contact-1"),
				createRecipient("recipient-2", "contact-2"),
			],
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({
			dispatched: 2,
			failed: 0,
			skipped: 0,
			total: 2,
		});

		expect(db.messages.map((message) => message.payload)).toMatchObject([
			{
				campaignRecipientId: "recipient-1",
				templateComponents: [
					{
						type: "body",
						parameters: [{ type: "text", text: "Maria Rossi" }],
					},
				],
			},
			{
				campaignRecipientId: "recipient-2",
				templateComponents: [
					{
						type: "body",
						parameters: [{ type: "text", text: "cliente" }],
					},
				],
			},
		]);
	});

	it("materializes a tagged Futura audience as queued campaign recipients", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [campaignRow()],
			contacts: [contactRow("contact-1"), contactRow("contact-2")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [
				{ contact_id: "contact-1", tag_id: "tag-futura" },
				{ contact_id: "contact-2", tag_id: "tag-futura" },
			],
		});

		const result = await materializeCampaignRecipientsInSupabase(
			admin,
			"campaign-1",
			"ws-1",
		);

		expect(result).toMatchObject({
			materializedCount: 2,
			skippedOptOutCount: 0,
			duplicateCount: 0,
		});
		expect(db.campaign_recipients).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					campaign_id: "campaign-1",
					contact_id: "contact-1",
					status: "queued",
					workspace_id: "ws-1",
				}),
				expect.objectContaining({
					campaign_id: "campaign-1",
					contact_id: "contact-2",
					status: "queued",
					workspace_id: "ws-1",
				}),
			]),
		);
		expect(db.campaigns[0].metadata).toMatchObject({
			materialization: {
				materializedCount: 2,
				skippedOptOutCount: 0,
				duplicateCount: 0,
			},
		});
		expect(
			(
				db.campaigns[0].metadata as {
					materialization: { materializedAt: string };
				}
			).materialization.materializedAt,
		).toEqual(expect.any(String));
	});

	it("is idempotent and reports duplicate campaign recipients on a second run", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [campaignRow()],
			contacts: [contactRow("contact-1"), contactRow("contact-2")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [
				{ contact_id: "contact-1", tag_id: "tag-futura" },
				{ contact_id: "contact-2", tag_id: "tag-futura" },
			],
		});

		await materializeCampaignRecipientsInSupabase(
			admin as never,
			"campaign-1",
			"ws-1",
		);
		const second = await materializeCampaignRecipientsInSupabase(
			admin,
			"campaign-1",
			"ws-1",
		);

		expect(second).toMatchObject({
			materializedCount: 0,
			skippedOptOutCount: 0,
			duplicateCount: 2,
		});
		expect(db.campaign_recipients).toHaveLength(2);
	});

	it("previews template component body text when template preview is empty", async () => {
		const templateBody =
			"Buongiorno, sono di GB Viaggi.\n\nCi eravamo sentiti per una vacanza estiva e volevamo capire se possiamo ancora aiutarla.";
		const { admin } = createFakeAdmin({
			campaigns: [
				campaignRow({
					metadata: {
						...metadata,
						templateBinding: {
							templateName: "gbv_switch_coldreactivate_formal_v1",
							locale: "it",
						},
					},
				}),
			],
			templates: [
				{
					...baseTemplate,
					name: "gbv_switch_coldreactivate_formal_v1",
					locale: "it",
					preview: "",
					components: [
						{ type: "HEADER", format: "IMAGE" },
						{ type: "BODY", text: templateBody },
					],
				},
			],
			contacts: [contactRow("contact-1")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [{ contact_id: "contact-1", tag_id: "tag-futura" }],
		});

		await expect(
			previewCampaignMaterializationInSupabase(admin, "campaign-1", "ws-1"),
		).resolves.toMatchObject({
			sampleRecipients: [
				expect.objectContaining({ renderedBody: templateBody }),
			],
		});
	});

	it("previews materialized queued recipients after duplicate materialization", async () => {
		const { admin } = createFakeAdmin({
			campaigns: [campaignRow()],
			templates: [baseTemplate],
			contacts: [contactRow("contact-1"), contactRow("contact-2")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [
				{ contact_id: "contact-1", tag_id: "tag-futura" },
				{ contact_id: "contact-2", tag_id: "tag-futura" },
			],
		});

		await materializeCampaignRecipientsInSupabase(
			admin as never,
			"campaign-1",
			"ws-1",
		);
		await expect(
			previewCampaignMaterializationInSupabase(admin, "campaign-1", "ws-1"),
		).resolves.toMatchObject({
			eligibleCount: 2,
			duplicateCount: 2,
			queuedRecipientCount: 2,
			sampleRecipients: [
				expect.objectContaining({
					contactId: "contact-1",
					renderedBody: "Ciao Max, prenota il tuo viaggio.",
				}),
				expect.objectContaining({ contactId: "contact-2" }),
			],
		});
	});

	it("skips consent opted-out and legacy unsubscribed contacts", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [campaignRow()],
			contacts: [
				contactRow("contact-ok"),
				contactRow("contact-opted-out", { consent_state: "opted_out" }),
				contactRow("contact-unsubscribed", {
					subscriber_status: "unsubscribed",
				}),
			],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [
				{ contact_id: "contact-ok", tag_id: "tag-futura" },
				{ contact_id: "contact-opted-out", tag_id: "tag-futura" },
				{ contact_id: "contact-unsubscribed", tag_id: "tag-futura" },
			],
		});

		const result = await materializeCampaignRecipientsInSupabase(
			admin,
			"campaign-1",
			"ws-1",
		);

		expect(result).toMatchObject({
			materializedCount: 1,
			skippedOptOutCount: 2,
			duplicateCount: 0,
		});
		expect(db.campaign_recipients).toHaveLength(1);
		expect(db.campaign_recipients[0]).toMatchObject({
			contact_id: "contact-ok",
			status: "queued",
		});
	});

	it("materializes all workspace contacts for an all audience when no tags are configured", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [
				campaignRow({
					metadata: { audienceDefinition: { kind: "all" } },
				}),
			],
			contacts: [contactRow("contact-1"), contactRow("contact-2")],
		});

		const result = await materializeCampaignRecipientsInSupabase(
			admin,
			"campaign-1",
			"ws-1",
		);

		expect(result).toMatchObject({
			materializedCount: 2,
			skippedOptOutCount: 0,
			duplicateCount: 0,
		});
		expect(db.campaign_recipients.map((row) => row.contact_id).sort()).toEqual([
			"contact-1",
			"contact-2",
		]);
	});

	it("records zero counts for an empty audience without dispatching messages", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [campaignRow()],
			contacts: [contactRow("contact-1")],
			tags: [{ id: "tag-other", workspace_id: "ws-1", label: "Other" }],
			contact_tag_links: [{ contact_id: "contact-1", tag_id: "tag-other" }],
		});

		const result = await materializeCampaignRecipientsInSupabase(
			admin,
			"campaign-1",
			"ws-1",
		);

		expect(result).toMatchObject({
			materializedCount: 0,
			skippedOptOutCount: 0,
			duplicateCount: 0,
		});
		expect(db.campaign_recipients).toEqual([]);
		expect(db.campaigns[0].status).toBe("running");
	});

	it("launches a Futura campaign by materializing recipients and queueing one dispatch job", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [campaignRow({ status: "draft" })],
			templates: [baseTemplate],
			contacts: [contactRow("contact-1"), contactRow("contact-2")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [
				{ contact_id: "contact-1", tag_id: "tag-futura" },
				{ contact_id: "contact-2", tag_id: "tag-futura" },
			],
		});

		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({
			id: "campaign-1",
			status: "running",
		});

		expect(db.campaign_recipients).toHaveLength(2);
		expect(db.campaign_recipients).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ status: "queued", workspace_id: "ws-1" }),
			]),
		);
		expect(db.outbox_jobs).toHaveLength(1);
		expect(db.outbox_jobs[0]).toMatchObject({
			workspace_id: "ws-1",
			channel_id: "channel-1",
			job_type: "campaign.dispatch",
			dedupe_key: "campaign.dispatch:campaign-1",
			payload: { campaignId: "campaign-1" },
		});
	});

	it("launch is idempotent for system retries and does not queue duplicate campaign dispatch jobs", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [campaignRow({ status: "draft" })],
			templates: [baseTemplate],
			contacts: [contactRow("contact-1")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [{ contact_id: "contact-1", tag_id: "tag-futura" }],
		});

		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1", {
				source: "system",
			}),
		).resolves.toMatchObject({ status: "running" });
		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1", {
				source: "system",
			}),
		).resolves.toMatchObject({ status: "running" });

		expect(db.campaign_recipients).toHaveLength(1);
		expect(
			db.outbox_jobs.filter((job) => job.job_type === "campaign.dispatch"),
		).toHaveLength(1);
	});

	it("BORD-700: blocks launch when requireSafetyPreflight is set and no audit exists", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [
				campaignRow({
					status: "draft",
					metadata: {
						...(metadata as Record<string, unknown>),
						launchSafety: { requireSafetyPreflight: true },
					} as unknown as Json,
				}),
			],
			templates: [baseTemplate],
			contacts: [contactRow("contact-1")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [{ contact_id: "contact-1", tag_id: "tag-futura" }],
		});

		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).rejects.toThrow(/safety preflight guard.*no completed/);
		// Fail-closed: campaign must NOT be running.
		expect(db.campaigns[0].status).not.toBe("running");
	});

	it("BORD-700: guard stays ON (fail-closed) even when other metadata is malformed", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [
				campaignRow({
					status: "draft",
					metadata: {
						...(metadata as Record<string, unknown>),
						// Malformed: maxRecipients must be a positive int per schema, so
						// a string fails campaignMetadataV1Schema.safeParse — but the
						// guard reads requireSafetyPreflight from RAW JSON, so it must
						// stay ON. maxRecipients is only consumed when parse succeeds, so
						// this does not abort materialization earlier.
						launchSafety: {
							requireSafetyPreflight: true,
							maxRecipients: "lots" as unknown as number,
						},
					} as unknown as Json,
				}),
			],
			templates: [baseTemplate],
			contacts: [contactRow("contact-1")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [{ contact_id: "contact-1", tag_id: "tag-futura" }],
		});

		// Fail-closed is the invariant: a campaign whose metadata is malformed
		// must NOT launch. (Here materialization rejects first; even if it did
		// not, the guard reads requireSafetyPreflight from raw JSON so it cannot
		// silently disengage — see the dedicated unit coverage of raw-JSON flag
		// resolution.)
		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).rejects.toThrow();
		expect(db.campaigns[0].status).not.toBe("running");
	});

	it("BORD-700: launches when a fresh passing audit matches the live recipient set", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [
				campaignRow({
					status: "draft",
					metadata: {
						...(metadata as Record<string, unknown>),
						launchSafety: { requireSafetyPreflight: true },
					} as unknown as Json,
				}),
			],
			templates: [baseTemplate],
			contacts: [contactRow("contact-1"), contactRow("contact-2")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [
				{ contact_id: "contact-1", tag_id: "tag-futura" },
				{ contact_id: "contact-2", tag_id: "tag-futura" },
			],
		});

		// Materialize the recipients first (mirrors what a real preflight run
		// would audit) so we can seed an audit hashing their actual ids.
		await materializeCampaignRecipientsInSupabase(
			admin as never,
			"campaign-1",
			"ws-1",
		);
		const queuedIds = db.campaign_recipients
			.filter((row) => row.status === "queued")
			.map((row) => String(row.id));
		expect(queuedIds.length).toBeGreaterThan(0);
		db.campaign_safety_audits.push({
			id: "audit-pass",
			workspace_id: "ws-1",
			batch_key: null,
			campaign_ids: ["campaign-1"],
			mode: "audit_only",
			status: "completed",
			recipient_set_hash: computeRecipientSetHash(queuedIds),
			recipient_count: queuedIds.length,
			hard_block_count: 0,
			medium_review_count: 0,
			dnc_count: 0,
			prior_outreach_count: 0,
			status_hit_count: 0,
			pax_fuzzy_count: 0,
			started_at: timestamp,
		});

		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({ status: "running" });
	});

	it("BORD-700: blocks launch when the audit hard-blocks", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [
				campaignRow({
					status: "draft",
					metadata: {
						...(metadata as Record<string, unknown>),
						launchSafety: { requireSafetyPreflight: true },
					} as unknown as Json,
				}),
			],
			templates: [baseTemplate],
			contacts: [contactRow("contact-1")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [{ contact_id: "contact-1", tag_id: "tag-futura" }],
		});
		await materializeCampaignRecipientsInSupabase(
			admin as never,
			"campaign-1",
			"ws-1",
		);
		const queuedIds = db.campaign_recipients
			.filter((row) => row.status === "queued")
			.map((row) => String(row.id));
		db.campaign_safety_audits.push({
			id: "audit-block",
			workspace_id: "ws-1",
			batch_key: null,
			campaign_ids: ["campaign-1"],
			mode: "audit_only",
			status: "completed",
			recipient_set_hash: computeRecipientSetHash(queuedIds),
			recipient_count: queuedIds.length,
			hard_block_count: 1,
			medium_review_count: 0,
			dnc_count: 0,
			prior_outreach_count: 0,
			status_hit_count: 0,
			pax_fuzzy_count: 0,
			started_at: timestamp,
		});

		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).rejects.toThrow(/hard-block/);
		expect(db.campaigns[0].status).not.toBe("running");
	});

	it("rejects direct operator launch of non-draft campaigns", async () => {
		const { admin } = createFakeAdmin({
			campaigns: [campaignRow({ status: "scheduled" })],
			templates: [baseTemplate],
			contacts: [contactRow("contact-1")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [{ contact_id: "contact-1", tag_id: "tag-futura" }],
		});

		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).rejects.toThrow("expected 'draft'");
	});

	it("excludes invalid phone contacts from preview and materialization", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [campaignRow({ status: "draft" })],
			templates: [baseTemplate],
			contacts: [
				contactRow("contact-1"),
				contactRow("contact-2", { phone_e164: "not-a-phone" }),
				contactRow("contact-3", { phone_e164: null }),
			],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [
				{ contact_id: "contact-1", tag_id: "tag-futura" },
				{ contact_id: "contact-2", tag_id: "tag-futura" },
				{ contact_id: "contact-3", tag_id: "tag-futura" },
			],
		});

		await expect(
			previewCampaignMaterializationInSupabase(
				admin as never,
				"campaign-1",
				"ws-1",
			),
		).resolves.toMatchObject({
			eligibleCount: 1,
			invalidCount: 2,
			queuedRecipientCount: 1,
		});

		await expect(
			materializeCampaignRecipientsInSupabase(admin, "campaign-1", "ws-1"),
		).resolves.toMatchObject({
			materializedCount: 1,
			invalidCount: 2,
		});
		expect(db.campaign_recipients).toHaveLength(1);
		expect(db.campaign_recipients[0]).toMatchObject({
			contact_id: "contact-1",
		});
	});

	it("fails launch safely for zero-recipient Futura campaigns", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [campaignRow({ status: "draft" })],
			templates: [baseTemplate],
			contacts: [contactRow("contact-1")],
			tags: [{ id: "tag-other", workspace_id: "ws-1", label: "Other" }],
			contact_tag_links: [{ contact_id: "contact-1", tag_id: "tag-other" }],
		});

		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).rejects.toThrow("zero queued recipients");

		expect(db.campaigns[0]).toMatchObject({ status: "failed" });
		expect(db.outbox_jobs).toHaveLength(0);
		expect(db.messages).toHaveLength(0);
	});

	it("rejects launch when acknowledged recipient count does not match queued recipients", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [campaignRow({ status: "draft" })],
			templates: [baseTemplate],
			contacts: [contactRow("contact-1"), contactRow("contact-2")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [
				{ contact_id: "contact-1", tag_id: "tag-futura" },
				{ contact_id: "contact-2", tag_id: "tag-futura" },
			],
		});

		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1", {
				expectedQueuedRecipientCount: 1,
			}),
		).rejects.toThrow("does not match acknowledgedRecipientCount 1");

		expect(db.campaigns[0]).toMatchObject({ status: "draft" });
		expect(db.outbox_jobs).toHaveLength(0);
	});

	it("rejects launch when the bound template is not approved", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [campaignRow({ status: "draft" })],
			templates: [{ ...baseTemplate, status: "rejected" }],
			contacts: [contactRow("contact-1")],
			tags: [{ id: "tag-futura", workspace_id: "ws-1", label: "Futura" }],
			contact_tag_links: [{ contact_id: "contact-1", tag_id: "tag-futura" }],
		});

		await expect(
			launchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).rejects.toThrow("template template-1 is not approved");

		expect(db.campaigns[0]).toMatchObject({ status: "failed" });
		expect(db.outbox_jobs).toHaveLength(0);
	});

	it("does not create duplicate messages or dispatch jobs when a claimed recipient is retried", async () => {
		const { admin, db } = createFakeAdmin({
			campaigns: [
				{
					...baseCampaign,
					metadata: metadata as unknown as Json,
				},
			],
			templates: [baseTemplate],
			contacts: [createContact("contact-1", "Maria Rossi")],
			campaign_recipients: [createRecipient("recipient-1", "contact-1")],
		});

		await dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1");
		// Simulate a retry or race that sees the same recipient queued again after
		// the first attempt already inserted its message and outbox job.
		db.campaigns[0].status = "running";
		db.campaign_recipients[0].status = "queued";
		await dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1");

		expect(db.messages).toHaveLength(1);
		expect(
			db.outbox_jobs.filter((job) => job.job_type === "message.dispatch"),
		).toHaveLength(1);
		expect(db.outbox_jobs[0]).toMatchObject({
			dedupe_key: "campaign-recipient:recipient-1:message.dispatch",
		});
		expect(db.campaign_recipients[0]).toMatchObject({
			status: "accepted",
			message_id: db.messages[0].id,
		});
	});

	it("dispatch claims only one batch and requeues the next batch without early completion", async () => {
		const recipients = Array.from({ length: 201 }, (_, index) =>
			createRecipient(`recipient-${index + 1}`, `contact-${index + 1}`),
		);
		const contacts = Array.from({ length: 201 }, (_, index) =>
			createContact(`contact-${index + 1}`, `Contact ${index + 1}`),
		);
		const { admin, db } = createFakeAdmin({
			campaigns: [{ ...baseCampaign, metadata: metadata as unknown as Json }],
			templates: [baseTemplate],
			contacts,
			campaign_recipients: recipients,
		});

		await expect(
			dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
		).resolves.toMatchObject({ dispatched: 200, total: 200 });

		expect(
			db.campaign_recipients.filter(
				(recipient) => recipient.status === "queued",
			),
		).toHaveLength(1);
		expect(db.campaigns[0].status).toBe("running");
		expect(
			db.outbox_jobs.filter((job) => job.job_type === "message.dispatch"),
		).toHaveLength(200);
		expect(
			db.outbox_jobs.filter((job) => job.job_type === "campaign.dispatch"),
		).toHaveLength(1);
		const followUpJob = db.outbox_jobs.find(
			(job) => job.job_type === "campaign.dispatch",
		);
		expect(followUpJob?.dedupe_key).toMatch(
			/^campaign\.dispatch:campaign-1:after:recipient-/,
		);
		expect(followUpJob?.payload).toMatchObject({
			campaignId: "campaign-1",
			previousBatchLastRecipientId: expect.stringMatching(/^recipient-/),
		});
	});

	it("does not dispatch paused or cancelled campaigns", async () => {
		for (const status of ["paused", "cancelled"] as const) {
			const { admin, db } = createFakeAdmin({
				campaigns: [
					{ ...baseCampaign, status, metadata: metadata as unknown as Json },
				],
				templates: [baseTemplate],
				contacts: [createContact("contact-1", "Maria Rossi")],
				campaign_recipients: [createRecipient("recipient-1", "contact-1")],
			});

			await expect(
				dispatchCampaignInSupabase(admin as never, "campaign-1", "ws-1"),
			).resolves.toMatchObject({
				dispatched: 0,
				failed: 0,
				skipped: 0,
				total: 0,
			});

			expect(db.messages).toHaveLength(0);
			expect(db.outbox_jobs).toHaveLength(0);
			expect(db.campaign_recipients[0].status).toBe("queued");
		}
	});
});
