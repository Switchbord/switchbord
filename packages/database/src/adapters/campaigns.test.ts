import { describe, expect, it } from "vitest";
import {
	mapCampaignRowToDomain,
	materializeCampaignRecipientsInSupabase,
} from "./campaigns";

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

type Row = Record<string, unknown>;

type FakeDb = {
	campaign_recipients: Row[];
	campaigns: Row[];
	contacts: Row[];
	contact_tag_links: Row[];
	tags: Row[];
};

const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		campaign_recipients: [],
		campaigns: [],
		contacts: [],
		contact_tag_links: [],
		tags: [],
		...seed,
	};
	let nextRecipientId = 1;

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private orderBy: { column: string; ascending: boolean } | null = null;
		private limitCount: number | null = null;
		private pendingUpdate: Row | null = null;
		private selectOptions: { count?: "exact"; head?: boolean } | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*", options?: { count?: "exact"; head?: boolean }) {
			this.selectOptions = options ?? null;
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

		update(patch: Row) {
			this.pendingUpdate = patch;
			return this;
		}

		insert(rows: Row | Row[]) {
			const inserted = (Array.isArray(rows) ? rows : [rows]).map((row) => ({
				id:
					row.id ??
					(this.table === "campaign_recipients"
						? `recipient-${nextRecipientId++}`
						: `${String(this.table)}-${Date.now()}`),
				...row,
			}));
			db[this.table].push(...inserted);
			return new WriteResult(inserted);
		}

		upsert(
			rows: Row | Row[],
			options?: { onConflict?: string; ignoreDuplicates?: boolean },
		) {
			const incomingRows = Array.isArray(rows) ? rows : [rows];
			const inserted: Row[] = [];
			for (const row of incomingRows) {
				const duplicate =
					options?.onConflict === "campaign_id,contact_id"
						? db.campaign_recipients.some(
								(existing) =>
									existing.campaign_id === row.campaign_id &&
									existing.contact_id === row.contact_id,
							)
						: false;
				if (duplicate && options?.ignoreDuplicates) continue;
				const insertedRow = {
					id: row.id ?? `recipient-${nextRecipientId++}`,
					...row,
				};
				db[this.table].push(insertedRow);
				inserted.push(insertedRow);
			}
			return new WriteResult(inserted);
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
				count?: number;
				data: Row[] | null;
				error: null;
			}) => unknown,
		) {
			if (this.pendingUpdate) {
				for (const row of this.rows()) {
					Object.assign(row, this.pendingUpdate);
				}
				return Promise.resolve({ data: this.rows(), error: null }).then(
					resolve,
				);
			}
			const rows = this.rows();
			return Promise.resolve({
				count: this.selectOptions?.count === "exact" ? rows.length : undefined,
				data: this.selectOptions?.head ? null : rows,
				error: null,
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
			if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
			return rows;
		}
	}

	class WriteResult {
		constructor(private readonly rows: Row[]) {}
		select() {
			return this;
		}
		single() {
			return Promise.resolve({ data: this.rows[0] ?? null, error: null });
		}
		// biome-ignore lint/suspicious/noThenProperty: fake Supabase write builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.rows, error: null }).then(resolve);
		}
	}

	return {
		db,
		admin: {
			from(table: keyof FakeDb) {
				if (!(table in db))
					throw new Error(`missing fake table: ${String(table)}`);
				return new Query(table);
			},
		},
	};
};

const campaignRow = (overrides: Row = {}) => ({
	id: "campaign-1",
	workspace_id: "ws-1",
	channel_id: "channel-1",
	name: "Futura",
	audience: "Futura contacts",
	status: "draft",
	template_id: null,
	send_start_at: null,
	metadata,
	...overrides,
});

const contactRow = (id: string, overrides: Row = {}) => ({
	id,
	workspace_id: "ws-1",
	name: id,
	phone_e164: `+1555${id}`,
	consent_state: "opted_in",
	subscriber_status: "subscribed",
	created_at: "2026-04-27T10:00:00.000Z",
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
				metadata,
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

		await materializeCampaignRecipientsInSupabase(admin, "campaign-1", "ws-1");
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
		expect(db.campaigns[0].status).toBe("draft");
	});
});
