import type { TemplateComponent } from "@repo/whatsapp";
import { describe, expect, it } from "vitest";
import type { Json } from "../../types";
import {
	compileTransactionalTemplateComponents,
	sendTransactionalTemplateInSupabase,
	TransactionalTemplateSendError,
} from "./transactional-template-sends";

type Row = Record<string, unknown>;

type FakeDb = {
	audit_logs: Row[];
	channels: Row[];
	contacts: Row[];
	conversations: Row[];
	messages: Row[];
	outbox_jobs: Row[];
	templates: Row[];
	template_versions: Row[];
};

const timestamp = "2026-04-28T10:00:00.000Z";

const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		audit_logs: [],
		channels: [],
		contacts: [],
		conversations: [],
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

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*") {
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

		insert(row: Row | Row[]) {
			const entries = Array.isArray(row) ? row : [row];
			const inserted = entries.map((entry) => ({
				id: entry.id ?? nextId(String(this.table)),
				created_at: entry.created_at ?? timestamp,
				updated_at: entry.updated_at ?? timestamp,
				...entry,
			}));
			db[this.table].push(...inserted);
			return new MutationQuery(inserted);
		}

		upsert(
			row: Row | Row[],
			_options?: { onConflict?: string; ignoreDuplicates?: boolean },
		) {
			// Fake adapter does not simulate unique-constraint conflicts; treat
			// upsert like insert so the queueOutboxJob upsert path (which we
			// rely on for ON CONFLICT DO NOTHING in real Postgres) works in
			// tests too. Callers asserting against db.outbox_jobs see the same
			// rows they would have before the upsert migration.
			return this.insert(row);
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
			return this.limitCount === null ? rows : rows.slice(0, this.limitCount);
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

describe("compileTransactionalTemplateComponents", () => {
	it("compiles body variables and Option A URL button variables separately", () => {
		const components = compileTransactionalTemplateComponents({
			body: { "1": "Ada", "2": "INV-123" },
			buttons: {
				url: [{ index: 0, suffix: "pay/INV-123" }],
			},
		});

		expect(components).toEqual<TemplateComponent[]>([
			{
				type: "body",
				parameters: [
					{ type: "text", text: "Ada" },
					{ type: "text", text: "INV-123" },
				],
			},
			{
				type: "button",
				sub_type: "url",
				index: 0,
				parameters: [{ type: "text", text: "pay/INV-123" }],
			},
		]);
	});

	it("compiles Option B document headers and named body parameters", () => {
		const components = compileTransactionalTemplateComponents({
			header: {
				document: {
					link: "https://cdn.example.com/invoices/INV-123.pdf",
					filename: "INV-123.pdf",
				},
			},
			body: { customer_name: "Ada", receipt_number: "INV-123" },
		});

		expect(components).toEqual<TemplateComponent[]>([
			{
				type: "header",
				parameters: [
					{
						type: "document",
						document: {
							link: "https://cdn.example.com/invoices/INV-123.pdf",
							filename: "INV-123.pdf",
						},
					},
				],
			},
			{
				type: "body",
				parameters: [
					{ type: "text", parameter_name: "customer_name", text: "Ada" },
					{
						type: "text",
						parameter_name: "receipt_number",
						text: "INV-123",
					},
				],
			},
		]);
	});

	it("rejects missing URL button variables before enqueue", () => {
		expect(() =>
			compileTransactionalTemplateComponents({
				buttons: { url: [{ index: 0 }] },
			}),
		).toThrow(TransactionalTemplateSendError);
	});

	it("rejects non-HTTPS document links", () => {
		expect(() =>
			compileTransactionalTemplateComponents({
				header: {
					document: {
						link: "http://cdn.example.com/invoice.pdf",
						filename: "invoice.pdf",
					},
				},
			}),
		).toThrow("header.document.link must use HTTPS");
	});
});

describe("sendTransactionalTemplateInSupabase", () => {
	it("persists the resolved template version on the queued message payload", async () => {
		const { admin, db } = createFakeAdmin({
			channels: [
				{
					id: "channel-1",
					workspace_id: "ws-1",
					provider: "meta_whatsapp_cloud",
					waba_id: "waba-1",
					is_active: true,
					updated_at: timestamp,
					created_at: timestamp,
				},
			],
			templates: [
				{
					id: "template-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					name: "receipt_ready",
					locale: "en_US",
					status: "approved",
					category: "utility",
					components: [],
					variables: [],
					preview: "Receipt ready",
					current_version_id: "template-version-1",
					updated_at: timestamp,
					created_at: timestamp,
				},
			],
			template_versions: [
				{
					id: "template-version-1",
					workspace_id: "ws-1",
					template_id: "template-1",
					channel_id: "channel-1",
					version_number: 1,
					status: "approved",
					category: "utility",
					locale: "en_US",
					components: [],
					variables: [],
					preview: "Receipt ready",
				},
			],
		});

		const result = await sendTransactionalTemplateInSupabase(admin as never, {
			workspaceId: "ws-1",
			templateName: "receipt_ready",
			templateLocale: "en_US",
			clientMessageId: "txn-1",
			recipient: { phoneE164: "+15551234567", externalId: "cust-1" },
		});

		expect(result.messageId).toBe(db.messages[0]?.id);
		expect(db.messages[0]).toMatchObject({
			template_version_id: "template-version-1",
			payload: expect.objectContaining({
				templateVersionId: "template-version-1",
				source: "api.template_sends",
			}),
		});
		expect(db.outbox_jobs[0]?.payload as Json).toEqual(
			expect.objectContaining({ templateVersionId: "template-version-1" }),
		);
	});
});
