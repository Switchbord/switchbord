import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../types";

import { runCampaignSafetyPreflightInSupabase } from "./campaign-safety-preflight";

type Row = Record<string, unknown>;

type FakeDb = {
	campaigns: Row[];
	campaign_recipients: Row[];
	contacts: Row[];
	campaign_safety_audits: Row[];
	campaign_safety_audit_findings: Row[];
};

const timestamp = "2026-06-12T12:00:00.000Z";

/**
 * Purpose-built in-memory fake admin. Mirrors the campaigns.test.ts Query pattern
 * but trimmed to what the preflight adapter touches: from/select/eq/in/insert/
 * update/single/maybeSingle. It additionally understands two PostgREST features
 * the adapter relies on: the embedded `contacts:contact_id (...)` join select on
 * campaign_recipients, and the `metadata->>batchKey` eq filter on campaigns.
 */
const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		campaigns: [],
		campaign_recipients: [],
		contacts: [],
		campaign_safety_audits: [],
		campaign_safety_audit_findings: [],
		...seed,
	};
	const idCounters: Record<string, number> = {};
	const nextId = (table: string) => {
		idCounters[table] = (idCounters[table] ?? 0) + 1;
		return `${table}-${idCounters[table]}`;
	};

	const matchesFilter = (row: Row, column: string, value: unknown): boolean => {
		if (column === "metadata->>batchKey") {
			const metadata = (row.metadata ?? {}) as Record<string, unknown>;
			return metadata.batchKey === value;
		}
		return row[column] === value;
	};

	const embedContacts = (rows: Row[], clause: string): Row[] => {
		if (!clause.includes("contacts:contact_id")) return rows;
		return rows.map((row) => {
			const contact =
				db.contacts.find((candidate) => candidate.id === row.contact_id) ??
				null;
			return { ...row, contacts: contact };
		});
	};

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private clause = "*";
		private orderBy: { column: string; ascending: boolean } | null = null;
		private limitCount: number | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(clause = "*") {
			this.clause = clause;
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => matchesFilter(row, column, value));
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

		update(patch: Row) {
			return new UpdateQuery(db, this.table, this.filters, patch);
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
			rows = embedContacts(rows, this.clause);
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

	class MutationQuery {
		constructor(private readonly inserted: Row[]) {}
		select() {
			return this;
		}
		single() {
			return Promise.resolve({ data: this.inserted[0] ?? null, error: null });
		}
		// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutation builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.inserted, error: null }).then(
				resolve,
			);
		}
	}

	class UpdateQuery {
		private filters: Array<(row: Row) => boolean>;
		constructor(
			private readonly database: FakeDb,
			private readonly table: keyof FakeDb,
			filters: Array<(row: Row) => boolean>,
			private readonly patch: Row,
		) {
			this.filters = [...filters];
		}
		eq(column: string, value: unknown) {
			this.filters.push((row) => matchesFilter(row, column, value));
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
			for (const row of this.database[this.table]) {
				if (this.filters.every((filter) => filter(row))) {
					Object.assign(row, this.patch);
					updated.push(row);
				}
			}
			return updated;
		}
	}

	const admin = {
		from(table: keyof FakeDb) {
			if (!(table in db)) {
				throw new Error(`missing fake table: ${String(table)}`);
			}
			return new Query(table);
		},
	} as unknown as SupabaseClient<Database>;

	return { db, admin };
};

const contactRow = (id: string, overrides: Row = {}): Row => ({
	id,
	workspace_id: "ws-1",
	phone_e164: "+393331234567",
	consent_state: "opted_in",
	subscriber_status: "subscribed",
	deleted_at: null,
	deletion_requested_at: null,
	metadata: {},
	created_at: timestamp,
	updated_at: timestamp,
	...overrides,
});

const recipientRow = (
	id: string,
	contactId: string,
	overrides: Row = {},
): Row => ({
	id,
	workspace_id: "ws-1",
	campaign_id: "campaign-1",
	contact_id: contactId,
	status: "queued",
	created_at: timestamp,
	...overrides,
});

describe("runCampaignSafetyPreflightInSupabase", () => {
	it("completes a clean recipient set with zero hard blocks and a recipient_set_hash", async () => {
		const { db, admin } = createFakeAdmin({
			contacts: [contactRow("contact-1"), contactRow("contact-2")],
			campaign_recipients: [
				recipientRow("recipient-1", "contact-1"),
				recipientRow("recipient-2", "contact-2"),
			],
		});

		const summary = await runCampaignSafetyPreflightInSupabase(admin, {
			workspaceId: "ws-1",
			campaignIds: ["campaign-1"],
		});

		expect(summary.status).toBe("completed");
		expect(summary.hardBlockCount).toBe(0);
		expect(summary.dncCount).toBe(0);
		expect(summary.recipientCount).toBe(2);
		expect(summary.recipientSetHash).toMatch(/^sha256:/);

		expect(db.campaign_safety_audits).toHaveLength(1);
		expect(db.campaign_safety_audits[0]?.status).toBe("completed");
		expect(db.campaign_safety_audit_findings).toHaveLength(0);
	});

	it("flags an opted-out contact as a dnc finding (dnc_count=1) and completes the audit", async () => {
		const { db, admin } = createFakeAdmin({
			contacts: [
				contactRow("contact-1"),
				contactRow("contact-2", { consent_state: "opted_out" }),
			],
			campaign_recipients: [
				recipientRow("recipient-1", "contact-1"),
				recipientRow("recipient-2", "contact-2"),
			],
		});

		const summary = await runCampaignSafetyPreflightInSupabase(admin, {
			workspaceId: "ws-1",
			campaignIds: ["campaign-1"],
		});

		expect(summary.status).toBe("completed");
		expect(summary.hardBlockCount).toBe(0);
		expect(summary.dncCount).toBe(1);

		expect(db.campaign_safety_audit_findings).toHaveLength(1);
		const finding = db.campaign_safety_audit_findings[0];
		expect(finding?.severity).toBe("dnc");
		expect(finding?.finding_type).toBe("dnc_opted_out");
		expect(finding?.campaign_recipient_id).toBe("recipient-2");
		expect(finding?.contact_id).toBe("contact-2");

		expect(db.campaign_safety_audits[0]?.status).toBe("completed");
	});

	it("resolves campaigns by batchKey via metadata->>'batchKey'", async () => {
		const { db, admin } = createFakeAdmin({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					metadata: { batchKey: "june-batch" },
				},
				{
					id: "campaign-2",
					workspace_id: "ws-1",
					metadata: { batchKey: "other-batch" },
				},
			],
			contacts: [
				contactRow("contact-1", { subscriber_status: "unsubscribed" }),
			],
			campaign_recipients: [recipientRow("recipient-1", "contact-1")],
		});

		const summary = await runCampaignSafetyPreflightInSupabase(admin, {
			workspaceId: "ws-1",
			batchKey: "june-batch",
		});

		expect(summary.status).toBe("completed");
		expect(summary.campaignIds).toEqual(["campaign-1"]);
		expect(summary.dncCount).toBe(1);
		expect(db.campaign_safety_audits[0]?.batch_key).toBe("june-batch");
	});
});
