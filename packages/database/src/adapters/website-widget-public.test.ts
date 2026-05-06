import { describe, expect, it } from "vitest";
import {
	createWebsiteWidgetSessionInSupabase,
	updateWebsiteWidgetVisitorIdentityInSupabase,
	type WebsiteWidgetVerifiedIdentity,
} from "./website-widget-public";

type Row = Record<string, unknown>;
type FakeDb = Record<string, Row[]>;

const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		contact_merge_suggestions: [],
		contacts: [],
		conversations: [],
		messages: [],
		website_widget_sessions: [],
		website_widget_visitors: [],
		...seed,
	};

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private orderColumn: string | null = null;
		private orderAscending = true;
		private limitCount: number | null = null;
		private pendingInsert: Row | null = null;
		private pendingUpdate: Row | null = null;
		private pendingUpsert: Row | null = null;
		private selected = "*";

		constructor(private readonly table: string) {}

		select(clause = "*") {
			this.selected = clause;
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
		ilike(column: string, value: string) {
			this.filters.push(
				(row) =>
					String(row[column] ?? "").toLowerCase() === value.toLowerCase(),
			);
			return this;
		}
		is(column: string, value: unknown) {
			this.filters.push((row) =>
				value === null ? row[column] == null : row[column] === value,
			);
			return this;
		}
		order(column: string, options?: { ascending?: boolean }) {
			this.orderColumn = column;
			this.orderAscending = options?.ascending ?? true;
			return this;
		}
		limit(count: number) {
			this.limitCount = count;
			return this;
		}
		in(column: string, values: readonly unknown[]) {
			const allowed = new Set(values);
			this.filters.push((row) => allowed.has(row[column]));
			return this;
		}
		gt(column: string, value: unknown) {
			this.filters.push((row) => String(row[column] ?? "") > String(value));
			return this;
		}
		insert(payload: Row) {
			this.pendingInsert = { ...payload };
			return this;
		}
		update(payload: Row) {
			this.pendingUpdate = { ...payload };
			return this;
		}
		upsert(payload: Row) {
			this.pendingUpsert = { ...payload };
			return this;
		}
		maybeSingle() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}
		single() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}
		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are intentionally thenable.
		then<TResult1 = { data: Row[]; error: null }, TResult2 = never>(
			onfulfilled?:
				| ((value: {
						data: Row[];
						error: null;
				  }) => TResult1 | PromiseLike<TResult1>)
				| null,
			onrejected?:
				| ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
				| null,
		) {
			return Promise.resolve({ data: this.rows(), error: null }).then(
				onfulfilled,
				onrejected,
			);
		}
		private project(rows: Row[]) {
			if (this.selected === "*") return rows;
			const cols = this.selected
				.split(",")
				.map((col) => col.trim())
				.filter(Boolean);
			return rows.map((row) =>
				Object.fromEntries(cols.map((col) => [col, row[col]])),
			);
		}
		private rows() {
			if (!db[this.table]) {
				db[this.table] = [];
			}
			const table = db[this.table] ?? [];
			if (this.pendingInsert) {
				const row = {
					id: `${this.table}-${table.length + 1}`,
					started_at: "2026-05-06T00:00:00.000Z",
					first_seen_at: "2026-05-06T00:00:00.000Z",
					created_at: "2026-05-06T00:00:00.000Z",
					updated_at: "2026-05-06T00:00:00.000Z",
					...this.pendingInsert,
				};
				table.push(row);
				return this.project([row]);
			}
			if (this.pendingUpdate) {
				const rows = table.filter((row) =>
					this.filters.every((filter) => filter(row)),
				);
				for (const row of rows) Object.assign(row, this.pendingUpdate);
				return this.project(rows);
			}
			if (this.pendingUpsert) {
				const key = this.pendingUpsert.external_reference_id
					? ["workspace_id", "external_reference_id"]
					: ["id"];
				const existing = table.find((row) =>
					key.every((column) => row[column] === this.pendingUpsert?.[column]),
				);
				if (existing) {
					Object.assign(existing, this.pendingUpsert);
					return this.project([existing]);
				}
				const row = {
					id: `${this.table}-${table.length + 1}`,
					...this.pendingUpsert,
				};
				table.push(row);
				return this.project([row]);
			}
			let rows = table.filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.orderColumn) {
				rows = [...rows].sort(
					(a, b) =>
						String(a[this.orderColumn ?? ""]).localeCompare(
							String(b[this.orderColumn ?? ""]),
						) * (this.orderAscending ? 1 : -1),
				);
			}
			if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
			return this.project(rows);
		}
	}

	return { admin: { from: (table: string) => new Query(table) }, db } as const;
};

describe("website widget public identity adapter", () => {
	it("reuses the same anonymous visitor and open conversation for the same channel", async () => {
		const { admin, db } = createFakeAdmin({});
		const first = await createWebsiteWidgetSessionInSupabase(
			admin as unknown as never,
			{
				workspaceId: "ws-1",
				channelId: "channel-1",
				anonymousId: "anon-1",
				displayName: "Visitor",
			},
		);
		const second = await createWebsiteWidgetSessionInSupabase(
			admin as unknown as never,
			{
				workspaceId: "ws-1",
				channelId: "channel-1",
				anonymousId: "anon-1",
			},
		);

		expect(first.visitorId).toBe(second.visitorId);
		expect(first.conversationId).toBe(second.conversationId);
		expect(db.website_widget_visitors).toHaveLength(1);
		expect(db.conversations).toHaveLength(1);
	});

	it("verified login updates verified fields without replacing synthetic contact phone", async () => {
		const { admin, db } = createFakeAdmin({
			contacts: [
				{
					id: "existing-contact",
					workspace_id: "ws-1",
					external_reference_id: "crm-123",
					phone_e164: "+15551234567",
					email: "ada@example.com",
				},
			],
		});
		const session = await createWebsiteWidgetSessionInSupabase(
			admin as unknown as never,
			{
				workspaceId: "ws-1",
				channelId: "channel-1",
				anonymousId: "anon-1",
				displayName: "Browser Ada",
			},
		);
		const verifiedIdentity: WebsiteWidgetVerifiedIdentity = {
			externalId: "customer-123",
			email: "ada@example.com",
			phone: "+15551234567",
			name: "Ada Lovelace",
			customFields: { plan: "pro" },
		};

		const result = await updateWebsiteWidgetVisitorIdentityInSupabase(
			admin as unknown as never,
			{
				workspaceId: "ws-1",
				channelId: "channel-1",
				sessionId: session.sessionId,
				sessionToken: session.sessionToken,
				action: "login",
				anonymousId: "anon-1",
				verifiedIdentity,
			},
		);

		expect(result?.session.identityState).toBe("verified");
		const widgetContact = db.contacts.find(
			(row) => row.id === result?.session.contactId,
		);
		expect(widgetContact?.phone_e164).toMatch(/^widget:channel-1:/);
		expect(widgetContact?.email).toBe("ada@example.com");
		expect(widgetContact?.custom_fields).toEqual({ plan: "pro" });
		expect(db.contact_merge_suggestions).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					reason: "email",
					target_contact_id: "existing-contact",
				}),
				expect.objectContaining({
					reason: "phone",
					target_contact_id: "existing-contact",
				}),
			]),
		);
	});

	it("verified login resumes an existing verified visitor without stealing a bootstrap anonymous id", async () => {
		const { admin, db } = createFakeAdmin({
			website_widget_visitors: [
				{
					id: "verified-visitor",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					external_visitor_id: null,
					anonymous_id: "old-anon",
					verified_external_id: "customer-123",
					identity_state: "verified",
					display_name: "Known Ada",
					email: "known@example.com",
					metadata: {},
					attributes: {},
					first_seen_at: "2026-05-01T00:00:00.000Z",
					last_seen_at: "2026-05-01T00:00:00.000Z",
				},
			],
		});
		const session = await createWebsiteWidgetSessionInSupabase(
			admin as unknown as never,
			{
				workspaceId: "ws-1",
				channelId: "channel-1",
				anonymousId: "new-anon",
			},
		);

		const result = await updateWebsiteWidgetVisitorIdentityInSupabase(
			admin as unknown as never,
			{
				workspaceId: "ws-1",
				channelId: "channel-1",
				sessionId: session.sessionId,
				sessionToken: session.sessionToken,
				action: "login",
				anonymousId: "new-anon",
				verifiedIdentity: {
					externalId: "customer-123",
					email: "ada@example.com",
				},
			},
		);

		expect(result?.session.visitorId).toBe("verified-visitor");
		const verified = db.website_widget_visitors.find(
			(row) => row.id === "verified-visitor",
		);
		const bootstrap = db.website_widget_visitors.find(
			(row) => row.id === session.visitorId,
		);
		expect(verified?.anonymous_id).toBe("old-anon");
		expect(bootstrap?.anonymous_id).toBe("new-anon");
	});

	it("unsigned identity updates cannot overwrite verified contact fields", async () => {
		const { admin, db } = createFakeAdmin({});
		const session = await createWebsiteWidgetSessionInSupabase(
			admin as unknown as never,
			{
				workspaceId: "ws-1",
				channelId: "channel-1",
				anonymousId: "anon-1",
			},
		);
		await updateWebsiteWidgetVisitorIdentityInSupabase(
			admin as unknown as never,
			{
				workspaceId: "ws-1",
				channelId: "channel-1",
				sessionId: session.sessionId,
				sessionToken: session.sessionToken,
				action: "login",
				verifiedIdentity: {
					externalId: "customer-123",
					email: "verified@example.com",
					name: "Verified Visitor",
				},
			},
		);

		await updateWebsiteWidgetVisitorIdentityInSupabase(
			admin as unknown as never,
			{
				workspaceId: "ws-1",
				channelId: "channel-1",
				sessionId: session.sessionId,
				sessionToken: session.sessionToken,
				action: "setVisitor",
				displayName: "Spoofed Name",
				email: "spoofed@example.com",
				attributes: { color: "blue" },
			},
		);

		const visitor = db.website_widget_visitors[0];
		expect(visitor.verified_email).toBe("verified@example.com");
		expect(visitor.verified_name).toBe("Verified Visitor");
		const contact = db.contacts.find(
			(row) => row.external_reference_id === `website_widget:${visitor.id}`,
		);
		expect(contact?.email).toBe("verified@example.com");
	});
});
