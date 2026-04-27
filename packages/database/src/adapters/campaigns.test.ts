import { describe, expect, it } from "vitest";
import type { Json } from "../../types";
import {
	dispatchCampaignInSupabase,
	mapCampaignRowToDomain,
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
		private countMode: "exact" | null = null;
		private head = false;

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*", options: { count?: "exact"; head?: boolean } = {}) {
			this.countMode = options.count ?? null;
			this.head = options.head ?? false;
			return this;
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

		order(column: string, options: { ascending?: boolean } = {}) {
			this.orderBy = { column, ascending: options.ascending ?? true };
			return this;
		}

		limit(count: number) {
			this.limitCount = count;
			return this;
		}

		insert(row: Row) {
			const inserted = {
				id: row.id ?? nextId(String(this.table)),
				created_at: row.created_at ?? timestamp,
				updated_at: row.updated_at ?? timestamp,
				...row,
			};
			db[this.table].push(inserted);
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
			if (this.limitCount !== null) {
				rows = rows.slice(0, this.limitCount);
			}
			return rows;
		}
	}

	class MutationQuery {
		constructor(private readonly row: Row) {}

		select() {
			return this;
		}

		single() {
			return Promise.resolve({ data: this.row, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutation builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row; error: null }) => unknown) {
			return Promise.resolve({ data: this.row, error: null }).then(resolve);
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
	created_at: timestamp,
	updated_at: timestamp,
	last_synced_at: timestamp,
};

const createRecipient = (id: string, contactId: string): Row => ({
	id,
	workspace_id: "ws-1",
	campaign_id: "campaign-1",
	contact_id: contactId,
	status: "queued",
	attempt_count: 0,
	created_at: timestamp,
});

const createContact = (
	id: string,
	name: string | null,
	overrides: Row = {},
): Row => ({
	id,
	workspace_id: "ws-1",
	name,
	phone_e164: "+393****2222",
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

describe("campaign adapters", () => {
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
			metadata,
		});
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
});
