import { beforeEach, describe, expect, it, vi } from "vitest";
import { broadcastEvent } from "../broadcast";
import {
	appendWebsiteWidgetVisitorMessageInSupabase,
	createWebsiteWidgetSessionInSupabase,
	updateWebsiteWidgetVisitorIdentityInSupabase,
	type WebsiteWidgetVerifiedIdentity,
} from "./website-widget-public";

vi.mock("../broadcast", () => ({
	broadcastEvent: vi.fn().mockResolvedValue(undefined),
}));

type Row = Record<string, unknown>;
type FakeDb = Record<string, Row[]>;

const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		contact_merge_suggestions: [],
		contacts: [],
		conversations: [],
		gb_agent_user_access: [],
		gb_agent_workspace_settings: [],
		messages: [],
		outbox_jobs: [],
		website_widget_channels: [],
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
		like(column: string, pattern: string) {
			const regex = new RegExp(
				`^${pattern
					.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
					.replace(/%/g, ".*")
					.replace(/_/g, ".")}$`,
			);
			this.filters.push((row) => regex.test(String(row[column] ?? "")));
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

describe("website widget visitor message side-effects", () => {
	beforeEach(() => {
		vi.mocked(broadcastEvent).mockClear();
		vi.mocked(broadcastEvent).mockResolvedValue(undefined);
	});

	const seedSession = async (
		admin: unknown,
	): Promise<{ sessionId: string; sessionToken: string }> => {
		const session = await createWebsiteWidgetSessionInSupabase(admin as never, {
			workspaceId: "ws-1",
			channelId: "channel-1",
			anonymousId: "anon-1",
		});
		return {
			sessionId: session.sessionId,
			sessionToken: session.sessionToken,
		};
	};

	const appendMessage = (
		admin: unknown,
		session: { sessionId: string; sessionToken: string },
		clientMessageId = "cmid-1",
	) =>
		appendWebsiteWidgetVisitorMessageInSupabase(admin as never, {
			workspaceId: "ws-1",
			channelId: "channel-1",
			sessionId: session.sessionId,
			sessionToken: session.sessionToken,
			text: "Hello from the widget",
			clientMessageId,
		});

	it("broadcasts and enqueues a website_widget proactive draft when aiMode is draft", async () => {
		const { admin, db } = createFakeAdmin({
			website_widget_channels: [
				{
					id: "wwc-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					settings: { aiMode: "draft" },
				},
			],
			gb_agent_workspace_settings: [
				{
					workspace_id: "ws-1",
					enabled: true,
					proactive_draft_delay_seconds: 0,
				},
			],
		});
		const session = await seedSession(admin);
		const message = await appendMessage(admin, session);

		expect(message).not.toBeNull();
		expect(broadcastEvent).toHaveBeenCalledWith(
			"ws-1",
			"message_received",
			expect.objectContaining({
				messageId: message?.id,
				direction: "inbound",
				body: "Hello from the widget",
			}),
		);
		expect(broadcastEvent).toHaveBeenCalledWith(
			"ws-1",
			"conversation_updated",
			expect.objectContaining({
				webhookEventId: `website_widget:${message?.id}`,
			}),
		);
		const jobs = db.outbox_jobs.filter(
			(row) => row.job_type === "connector.proactive_draft",
		);
		expect(jobs).toHaveLength(1);
		expect(jobs[0]?.dedupe_key).toBe(
			`gb-agent-proactive:${message?.conversationId}:${message?.id}`,
		);
		expect(jobs[0]?.payload).toMatchObject({
			conversationId: message?.conversationId,
			inboundMessageId: message?.id,
			triggerReason: "website_widget",
		});
	});

	it("enqueues for aiMode auto_send too", async () => {
		const { admin, db } = createFakeAdmin({
			website_widget_channels: [
				{
					id: "wwc-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					settings: { aiMode: "auto_send" },
				},
			],
			gb_agent_workspace_settings: [{ workspace_id: "ws-1", enabled: true }],
		});
		const session = await seedSession(admin);
		await appendMessage(admin, session);
		expect(
			db.outbox_jobs.filter(
				(row) => row.job_type === "connector.proactive_draft",
			),
		).toHaveLength(1);
	});

	it("enforces the minimum widget debounce delay even when workspace delay is 0", async () => {
		const { admin, db } = createFakeAdmin({
			website_widget_channels: [
				{
					id: "wwc-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					settings: { aiMode: "draft" },
				},
			],
			gb_agent_workspace_settings: [
				{
					workspace_id: "ws-1",
					enabled: true,
					proactive_draft_delay_seconds: 0,
				},
			],
		});
		const session = await seedSession(admin);
		const before = Date.now();
		await appendMessage(admin, session);
		const job = db.outbox_jobs.find(
			(row) => row.job_type === "connector.proactive_draft",
		);
		expect(job).toBeDefined();
		const scheduledAt = new Date(String(job?.scheduled_at)).getTime();
		// Cost-amplification guard: >= 5s debounce for public widget traffic.
		expect(scheduledAt - before).toBeGreaterThanOrEqual(5_000 - 50);
	});

	it("does not enqueue when aiMode is off or absent", async () => {
		const { admin, db } = createFakeAdmin({
			website_widget_channels: [
				{
					id: "wwc-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					settings: {},
				},
			],
			gb_agent_workspace_settings: [{ workspace_id: "ws-1", enabled: true }],
		});
		const session = await seedSession(admin);
		const message = await appendMessage(admin, session);
		expect(message).not.toBeNull();
		expect(db.outbox_jobs).toHaveLength(0);
		// Broadcast still fires — operators must see the message either way.
		expect(broadcastEvent).toHaveBeenCalledWith(
			"ws-1",
			"message_received",
			expect.anything(),
		);
	});

	it("does not enqueue when the workspace GB-Agent master switch is disabled", async () => {
		const { admin, db } = createFakeAdmin({
			website_widget_channels: [
				{
					id: "wwc-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					settings: { aiMode: "draft" },
				},
			],
			// No settings row at all -> defaults -> enabled false.
			gb_agent_workspace_settings: [],
		});
		const session = await seedSession(admin);
		await appendMessage(admin, session);
		expect(db.outbox_jobs).toHaveLength(0);
	});

	it("does not broadcast or enqueue for an idempotent duplicate message", async () => {
		const { admin, db } = createFakeAdmin({
			website_widget_channels: [
				{
					id: "wwc-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					settings: { aiMode: "draft" },
				},
			],
			gb_agent_workspace_settings: [{ workspace_id: "ws-1", enabled: true }],
		});
		const session = await seedSession(admin);
		const first = await appendMessage(admin, session, "same-cmid");
		vi.mocked(broadcastEvent).mockClear();
		const initialJobCount = db.outbox_jobs.length;

		const second = await appendMessage(admin, session, "same-cmid");
		expect(second?.id).toBe(first?.id);
		expect(broadcastEvent).not.toHaveBeenCalled();
		expect(db.outbox_jobs).toHaveLength(initialJobCount);
	});

	it("still returns the message when broadcast or enqueue fails", async () => {
		const { admin } = createFakeAdmin({
			gb_agent_workspace_settings: [{ workspace_id: "ws-1", enabled: true }],
		});
		const session = await seedSession(admin);
		vi.mocked(broadcastEvent).mockImplementation(() => {
			throw new Error("realtime down");
		});
		// Make the widget-channel settings read explode too.
		const originalFrom = (admin as { from: (t: string) => unknown }).from;
		(admin as { from: (t: string) => unknown }).from = (table: string) => {
			if (table === "website_widget_channels") {
				throw new Error("widget channel read failed");
			}
			return originalFrom(table);
		};

		const message = await appendMessage(admin, session);
		expect(message).not.toBeNull();
		expect(message?.text).toBe("Hello from the widget");
	});
});
