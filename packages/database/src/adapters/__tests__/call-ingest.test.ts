/**
 * Tests for provider-agnostic inbound call ingestion.
 *
 * Harness notes (honest about what is and is not proven):
 * - Mirrors the hand-rolled fake Supabase client style used by
 *   inbound-webhooks.test.ts and upsert-inbound-contact-dup-waid.test.ts.
 * - Emulates (workspace_id, call_id) UNIQUE by returning a duplicate-key error
 *   on insert when a matching row already exists, then load-by-key. This is
 *   application-level ON CONFLICT simulation, NOT a real Postgres unique-index
 *   check. Concurrent races, transaction isolation, and partial-index
 *   semantics are NOT proven here.
 * - Contact (workspace_id, phone_e164) uniqueness is similarly simulated.
 * - Cross-workspace isolation is proven at the query-filter level (eq on
 *   workspace_id) against an in-memory table that holds multiple workspaces.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../types";
import { ingestInboundCall, resolveUsableCallerPhone } from "../call-ingest";

type Row = Record<string, unknown>;

type FakeDb = {
	contacts: Row[];
	call_events: Row[];
};

const now = "2026-07-26T10:00:00.000Z";

const createFakeDb = (overrides: Partial<FakeDb> = {}): FakeDb => ({
	contacts: [],
	call_events: [],
	...overrides,
});

const createFakeAdmin = (db: FakeDb) => {
	let nextContactId = 1;
	let nextCallEventId = 1;

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private pendingInsert: Row | null = null;
		private pendingUpdate: Row | null = null;
		private limitCount: number | null = null;
		private orderColumn: string | null = null;
		private orderAscending = true;

		constructor(private readonly table: keyof FakeDb) {}

		select(_columns = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		limit(count: number) {
			this.limitCount = count;
			return this;
		}

		order(column: string, options?: { ascending?: boolean }) {
			this.orderColumn = column;
			this.orderAscending = options?.ascending !== false;
			return this;
		}

		insert(row: Row | Row[]) {
			this.pendingInsert = Array.isArray(row) ? (row[0] ?? null) : row;
			return this;
		}

		update(row: Row) {
			this.pendingUpdate = row;
			return this;
		}

		maybeSingle() {
			if (this.pendingUpdate) {
				return Promise.resolve({
					data: this.updateRows()[0] ?? null,
					error: null,
				});
			}
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		single() {
			return this.executeSingle();
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then<TResult1 = { data: Row[]; error: null }, TResult2 = never>(
			onfulfilled?:
				| ((value: {
						data: Row[] | Row | null;
						error: { message: string; code?: string } | null;
				  }) => TResult1 | PromiseLike<TResult1>)
				| null,
			onrejected?:
				| ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
				| null,
		): Promise<TResult1 | TResult2> {
			return this.executeMany().then(onfulfilled, onrejected);
		}

		private executeSingle() {
			if (this.pendingInsert) {
				const duplicate = this.duplicateErrorForInsert(this.pendingInsert);
				if (duplicate) {
					return Promise.resolve({ data: null, error: duplicate });
				}
				const inserted = this.insertRow(this.pendingInsert);
				this.pendingInsert = null;
				return Promise.resolve({ data: inserted, error: null });
			}
			if (this.pendingUpdate) {
				const updated = this.updateRows()[0] ?? null;
				return Promise.resolve({ data: updated, error: null });
			}
			const rows = this.rows();
			if (rows.length !== 1) {
				return Promise.resolve({
					data: null,
					error: {
						message: "JSON object requested, multiple (or no) rows returned",
					},
				});
			}
			return Promise.resolve({ data: rows[0], error: null });
		}

		private executeMany() {
			if (this.pendingInsert) {
				const duplicate = this.duplicateErrorForInsert(this.pendingInsert);
				if (duplicate) {
					// Array-form insert quietly drops duplicates (outbox-style);
					// call-ingest always uses .single(), so this is unused.
					this.pendingInsert = null;
					return Promise.resolve({ data: [], error: null });
				}
				const inserted = this.insertRow(this.pendingInsert);
				this.pendingInsert = null;
				return Promise.resolve({ data: [inserted], error: null });
			}
			if (this.pendingUpdate) {
				return Promise.resolve({ data: this.updateRows(), error: null });
			}
			return Promise.resolve({ data: this.rows(), error: null });
		}

		/**
		 * Application-level unique-constraint simulation. Leaves a 'duplicate'
		 * marker in the error message so call-ingest's duplicate-detect string
		 * match (same as inbound-webhooks.insertCallEvent) fires.
		 *
		 * DOES NOT prove real Postgres ON CONFLICT / unique-index behavior.
		 */
		private duplicateErrorForInsert(row: Row) {
			if (
				this.table === "call_events" &&
				typeof row.workspace_id === "string" &&
				typeof row.call_id === "string" &&
				db.call_events.some(
					(existing) =>
						existing.workspace_id === row.workspace_id &&
						existing.call_id === row.call_id,
				)
			) {
				return {
					code: "23505",
					message:
						'duplicate key value violates unique constraint "call_events_workspace_call_id_unique"',
				};
			}
			if (
				this.table === "contacts" &&
				typeof row.workspace_id === "string" &&
				typeof row.phone_e164 === "string" &&
				db.contacts.some(
					(existing) =>
						existing.workspace_id === row.workspace_id &&
						existing.phone_e164 === row.phone_e164,
				)
			) {
				return {
					code: "23505",
					message:
						'duplicate key value violates unique constraint "contacts_workspace_id_phone_e164_key"',
				};
			}
			return null;
		}

		private insertRow(row: Row) {
			const id =
				this.table === "call_events"
					? `call-event-${nextCallEventId++}`
					: this.table === "contacts"
						? `contact-${nextContactId++}`
						: `row-${Math.random().toString(36).slice(2)}`;
			const inserted = {
				id,
				created_at: now,
				updated_at: now,
				...row,
			};
			db[this.table].push(inserted);
			return { ...inserted };
		}

		private updateRows() {
			const updated: Row[] = [];
			db[this.table] = db[this.table].map((row) => {
				if (!this.filters.every((filter) => filter(row))) return row;
				const next = { ...row, ...this.pendingUpdate };
				updated.push(next);
				return next;
			});
			this.pendingUpdate = null;
			return updated.map((row) => ({ ...row }));
		}

		private rows() {
			let rows = db[this.table]
				.filter((row) => this.filters.every((filter) => filter(row)))
				.map((row) => ({ ...row }));
			if (this.orderColumn) {
				rows = rows.sort((left, right) => {
					const leftValue = left[this.orderColumn as string];
					const rightValue = right[this.orderColumn as string];
					if (leftValue === rightValue) return 0;
					if (leftValue === undefined || leftValue === null) return 1;
					if (rightValue === undefined || rightValue === null) return -1;
					const comparison = String(leftValue).localeCompare(
						String(rightValue),
					);
					return this.orderAscending ? comparison : -comparison;
				});
			}
			if (this.limitCount !== null) {
				rows = rows.slice(0, this.limitCount);
			}
			return rows;
		}
	}

	return {
		from(table: keyof FakeDb) {
			return new Query(table);
		},
	} as unknown as SupabaseClient<Database>;
};

describe("resolveUsableCallerPhone", () => {
	it("normalizes a valid E.164 number", () => {
		expect(resolveUsableCallerPhone("+393491234567")).toBe("+393491234567");
	});

	it("normalizes a national-looking number with enough digits", () => {
		// libphonenumber may accept or the legacy path prepending +; either way
		// we require a leading + and ≥8 digits after normalization.
		const result = resolveUsableCallerPhone("393491234567");
		expect(result).toMatch(/^\+\d{8,15}$/);
	});

	it.each([
		null,
		undefined,
		"",
		"   ",
		"anonymous",
		"Anonymous",
		"private",
		"PRIVATE",
		"withheld",
		"unknown",
	])("rejects withheld/empty caller id %j", (value) => {
		expect(resolveUsableCallerPhone(value as string | null | undefined)).toBe(
			null,
		);
	});

	it("rejects unparseable short garbage without crashing", () => {
		expect(resolveUsableCallerPhone("abc")).toBe(null);
		expect(resolveUsableCallerPhone("123")).toBe(null);
		expect(resolveUsableCallerPhone("+++")).toBe(null);
		expect(resolveUsableCallerPhone("not-a-phone")).toBe(null);
	});
});

describe("ingestInboundCall", () => {
	const baseInput = {
		workspaceId: "ws-1",
		callId: "call-abc-1",
		callerPhone: "+393491234567",
		occurredAt: "2026-07-26T09:30:00.000Z",
		direction: "inbound" as const,
		agentName: "Desk Agent",
		voicemailTranscript: "Please call me back",
		rawPayload: { provider: "test", raw: true },
	};

	it("creates a new contact for an unknown phone and writes call_events", async () => {
		const db = createFakeDb();
		const admin = createFakeAdmin(db);

		const result = await ingestInboundCall(admin, baseInput);

		expect(result.contactCreated).toBe(true);
		expect(result.contactId).toBeTruthy();
		expect(result.callEventId).toBeTruthy();

		expect(db.contacts).toHaveLength(1);
		expect(db.contacts[0]).toMatchObject({
			workspace_id: "ws-1",
			phone_e164: "+393491234567",
			subscriber_status: "subscribed",
			last_inbound_at: baseInput.occurredAt,
			last_seen_at: baseInput.occurredAt,
		});

		expect(db.call_events).toHaveLength(1);
		expect(db.call_events[0]).toMatchObject({
			workspace_id: "ws-1",
			call_id: "call-abc-1",
			caller_phone: "+393491234567",
			contact_id: result.contactId,
			is_known_contact: false,
			agent_name: "Desk Agent",
			voicemail_transcript: "Please call me back",
			pathway_id: "inbound",
			recovery_status: "received",
		});
		expect(
			(db.call_events[0].raw_payload as Record<string, unknown>).direction,
		).toBe("inbound");
	});

	it("matches an existing contact in the same workspace and sets is_known_contact", async () => {
		const db = createFakeDb({
			contacts: [
				{
					id: "contact-existing",
					workspace_id: "ws-1",
					phone_e164: "+393491234567",
					name: "Already Known",
					created_at: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		const admin = createFakeAdmin(db);

		const result = await ingestInboundCall(admin, baseInput);

		expect(result.contactCreated).toBe(false);
		expect(result.contactId).toBe("contact-existing");
		expect(db.contacts).toHaveLength(1);
		expect(db.call_events).toHaveLength(1);
		expect(db.call_events[0]).toMatchObject({
			contact_id: "contact-existing",
			is_known_contact: true,
		});
	});

	it("is idempotent: second call with same (workspaceId, callId) does not double-insert or create a second contact", async () => {
		const db = createFakeDb();
		const admin = createFakeAdmin(db);

		const first = await ingestInboundCall(admin, baseInput);
		const second = await ingestInboundCall(admin, {
			...baseInput,
			// Different payload / agent must not fork rows
			agentName: "Other Agent",
			rawPayload: { provider: "retry" },
		});

		expect(second.callEventId).toBe(first.callEventId);
		expect(second.contactId).toBe(first.contactId);
		expect(second.contactCreated).toBe(false);
		expect(db.call_events).toHaveLength(1);
		expect(db.contacts).toHaveLength(1);
		// Original insert fields preserved (early-return path, no rewrite)
		expect(db.call_events[0].agent_name).toBe("Desk Agent");
	});

	it("does not create a junk contact for withheld / anonymous caller id", async () => {
		const db = createFakeDb();
		const admin = createFakeAdmin(db);

		const result = await ingestInboundCall(admin, {
			...baseInput,
			callId: "call-anon-1",
			callerPhone: "anonymous",
		});

		expect(result.contactId).toBeNull();
		expect(result.contactCreated).toBe(false);
		expect(db.contacts).toHaveLength(0);
		expect(db.call_events).toHaveLength(1);
		expect(db.call_events[0]).toMatchObject({
			call_id: "call-anon-1",
			contact_id: null,
			is_known_contact: false,
			caller_phone: "anonymous",
		});
	});

	it("does not create a junk contact for null/empty caller id", async () => {
		const db = createFakeDb();
		const admin = createFakeAdmin(db);

		const result = await ingestInboundCall(admin, {
			...baseInput,
			callId: "call-empty-1",
			callerPhone: null,
		});

		expect(result.contactId).toBeNull();
		expect(result.contactCreated).toBe(false);
		expect(db.contacts).toHaveLength(0);
		expect(db.call_events).toHaveLength(1);
		expect(db.call_events[0]).toMatchObject({
			contact_id: null,
			is_known_contact: false,
			caller_phone: "unknown",
		});
	});

	it("does not create a junk contact for unparseable phone and never crashes", async () => {
		const db = createFakeDb();
		const admin = createFakeAdmin(db);

		const result = await ingestInboundCall(admin, {
			...baseInput,
			callId: "call-garbage-1",
			callerPhone: "not-a-real-number",
		});

		expect(result.contactId).toBeNull();
		expect(result.contactCreated).toBe(false);
		expect(db.contacts).toHaveLength(0);
		expect(db.call_events).toHaveLength(1);
		expect(db.call_events[0]).toMatchObject({
			call_id: "call-garbage-1",
			contact_id: null,
			is_known_contact: false,
		});
	});

	it("does not match a contact that lives in a different workspace (workspace isolation)", async () => {
		const db = createFakeDb({
			contacts: [
				{
					id: "contact-other-ws",
					workspace_id: "ws-OTHER",
					phone_e164: "+393491234567",
					name: "Other Workspace Person",
					created_at: "2026-01-01T00:00:00.000Z",
				},
			],
		});
		const admin = createFakeAdmin(db);

		const result = await ingestInboundCall(admin, baseInput);

		// Same phone exists, but in ws-OTHER — must create a NEW contact in ws-1.
		expect(result.contactCreated).toBe(true);
		expect(result.contactId).not.toBe("contact-other-ws");
		expect(db.contacts).toHaveLength(2);
		const newContact = db.contacts.find((c) => c.id === result.contactId);
		expect(newContact).toMatchObject({
			workspace_id: "ws-1",
			phone_e164: "+393491234567",
		});
		expect(db.call_events[0]).toMatchObject({
			workspace_id: "ws-1",
			contact_id: result.contactId,
			is_known_contact: false,
		});
	});

	it("scopes call_events idempotency per workspace (same callId allowed in another workspace)", async () => {
		const db = createFakeDb();
		const admin = createFakeAdmin(db);

		const a = await ingestInboundCall(admin, {
			...baseInput,
			workspaceId: "ws-1",
			callId: "shared-call-id",
		});
		const b = await ingestInboundCall(admin, {
			...baseInput,
			workspaceId: "ws-2",
			callId: "shared-call-id",
		});

		expect(a.callEventId).not.toBe(b.callEventId);
		expect(db.call_events).toHaveLength(2);
		expect(db.contacts).toHaveLength(2);
		expect(db.call_events.map((r) => r.workspace_id).sort()).toEqual([
			"ws-1",
			"ws-2",
		]);
	});

	it("rejects missing callId / workspaceId / occurredAt", async () => {
		const db = createFakeDb();
		const admin = createFakeAdmin(db);

		await expect(
			ingestInboundCall(admin, { ...baseInput, callId: "  " }),
		).rejects.toThrow(/callId/i);
		await expect(
			ingestInboundCall(admin, { ...baseInput, workspaceId: "" }),
		).rejects.toThrow(/workspaceId/i);
		await expect(
			ingestInboundCall(admin, { ...baseInput, occurredAt: "not-a-date" }),
		).rejects.toThrow(/occurredAt/i);
	});
});
