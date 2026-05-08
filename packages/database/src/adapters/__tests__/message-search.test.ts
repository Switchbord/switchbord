import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../../types";
import {
	isPhoneishQuery,
	searchConversations,
	searchConversationsByContact,
} from "../message-search";

// ─── In-memory fake admin client ────────────────────────────────────────────

type Row = Record<string, unknown>;
type Tables = {
	contacts: Row[];
	conversations: Row[];
	messages: Row[];
};

const ilikeMatch = (value: unknown, pattern: string): boolean => {
	if (value == null) return false;
	const str = String(value).toLowerCase();
	// Translate ILIKE pattern (with % wildcards) to a regex; treat backslash as literal escape.
	let regex = "^";
	for (let i = 0; i < pattern.length; i += 1) {
		const ch = pattern[i];
		if (ch === "\\" && i + 1 < pattern.length) {
			regex += pattern[i + 1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			i += 1;
		} else if (ch === "%") {
			regex += ".*";
		} else if (ch === "_") {
			regex += ".";
		} else {
			regex += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		}
	}
	regex += "$";
	return new RegExp(regex, "i").test(str);
};

interface QueryState {
	readonly table: keyof Tables;
	filters: Array<(row: Row) => boolean>;
	textSearch?: { column: string; query: string };
	orderBy?: { column: string; ascending: boolean };
	rangeStart?: number;
	rangeEnd?: number;
	limit?: number;
}

const createFakeAdmin = (seed: Partial<Tables>) => {
	const db: Tables = {
		contacts: [],
		conversations: [],
		messages: [],
		...seed,
	};

	const buildRows = (state: QueryState): Row[] => {
		let rows = db[state.table].slice();
		for (const f of state.filters) rows = rows.filter(f);
		if (state.textSearch) {
			const q = state.textSearch.query.toLowerCase();
			const tokens = q.split(/\s+/).filter(Boolean);
			rows = rows.filter((row) => {
				const body = String(row.body ?? "").toLowerCase();
				return tokens.every((tok) => body.includes(tok));
			});
		}
		if (state.orderBy) {
			const { column, ascending } = state.orderBy;
			rows.sort((a, b) => {
				const av = a[column];
				const bv = b[column];
				if (av === bv) return 0;
				if (av == null) return ascending ? -1 : 1;
				if (bv == null) return ascending ? 1 : -1;
				return (av < bv ? -1 : 1) * (ascending ? 1 : -1);
			});
		}
		if (state.rangeStart != null && state.rangeEnd != null) {
			rows = rows.slice(state.rangeStart, state.rangeEnd + 1);
		}
		if (state.limit != null) rows = rows.slice(0, state.limit);
		return rows;
	};

	class Query
		implements PromiseLike<{ data: Row[]; error: null; count: number }>
	{
		state: QueryState;
		constructor(table: keyof Tables) {
			this.state = { table, filters: [] };
		}
		select(_clause = "*", opts?: { count?: string }) {
			void opts;
			return this;
		}
		eq(column: string, value: unknown) {
			this.state.filters.push((row) => row[column] === value);
			return this;
		}
		in(column: string, values: unknown[]) {
			const set = new Set(values);
			this.state.filters.push((row) => set.has(row[column]));
			return this;
		}
		ilike(column: string, pattern: string) {
			this.state.filters.push((row) => ilikeMatch(row[column], pattern));
			return this;
		}
		is(column: string, value: unknown) {
			this.state.filters.push((row) =>
				value === null ? row[column] == null : row[column] === value,
			);
			return this;
		}
		gte(column: string, value: unknown) {
			this.state.filters.push(
				(row) => (row[column] as string) >= (value as string),
			);
			return this;
		}
		lte(column: string, value: unknown) {
			this.state.filters.push(
				(row) => (row[column] as string) <= (value as string),
			);
			return this;
		}
		textSearch(column: string, query: string, _opts?: unknown) {
			this.state.textSearch = { column, query };
			return this;
		}
		order(column: string, opts: { ascending?: boolean } = {}) {
			this.state.orderBy = { column, ascending: opts.ascending ?? true };
			return this;
		}
		limit(n: number) {
			this.state.limit = n;
			return this;
		}
		range(start: number, end: number) {
			this.state.rangeStart = start;
			this.state.rangeEnd = end;
			return this;
		}
		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then<TResult1, TResult2 = never>(
			onfulfilled?:
				| ((value: {
						data: Row[];
						error: null;
						count: number;
				  }) => TResult1 | PromiseLike<TResult1>)
				| null,
			onrejected?:
				| ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
				| null,
		): PromiseLike<TResult1 | TResult2> {
			const all = db[this.state.table].slice();
			let filtered = all;
			for (const f of this.state.filters) filtered = filtered.filter(f);
			if (this.state.textSearch) {
				const q = this.state.textSearch.query.toLowerCase();
				const tokens = q.split(/\s+/).filter(Boolean);
				filtered = filtered.filter((row) => {
					const body = String(row.body ?? "").toLowerCase();
					return tokens.every((tok) => body.includes(tok));
				});
			}
			const count = filtered.length;
			const rows = buildRows(this.state);
			const result = { data: rows, error: null as null, count };
			return Promise.resolve(result).then(onfulfilled, onrejected);
		}
	}

	const admin = {
		from(table: keyof Tables) {
			return new Query(table);
		},
	} as unknown as SupabaseClient<Database>;

	return { admin, db };
};

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("isPhoneishQuery", () => {
	it("treats formatted international numbers as phoneish", () => {
		expect(isPhoneishQuery("+1 (555) 123-4567")).toBe(true);
		expect(isPhoneishQuery("5551234567")).toBe(true);
		expect(isPhoneishQuery("+44 20 7946 0958")).toBe(true);
	});

	it("rejects names and short tokens", () => {
		expect(isPhoneishQuery("alice")).toBe(false);
		expect(isPhoneishQuery("alice 4")).toBe(false);
		expect(isPhoneishQuery("123")).toBe(false); // too few digits
		expect(isPhoneishQuery("")).toBe(false);
	});
});

describe("searchConversationsByContact", () => {
	it("routes phoneish queries to phone_e164 path", async () => {
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-1",
					workspace_id: "ws-1",
					name: "Alice Anderson",
					phone_e164: "+15551234567",
				},
				{
					id: "c-2",
					workspace_id: "ws-1",
					name: "Bob",
					phone_e164: "+15559999999",
				},
			],
			conversations: [
				{
					id: "conv-1",
					workspace_id: "ws-1",
					contact_id: "c-1",
					last_message_at: "2026-05-01T00:00:00Z",
					archived_at: null,
				},
			],
		});

		const { results, total } = await searchConversationsByContact(
			admin,
			"ws-1",
			"+1 (555) 123-4567",
		);

		expect(total).toBe(1);
		expect(results[0].conversationId).toBe("conv-1");
		expect(results[0].topMatch).toBe("+15551234567");
		expect(results[0].contactName).toBe("Alice Anderson");
	});

	it("matches by saved contact name", async () => {
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-1",
					workspace_id: "ws-1",
					name: "Alice Anderson",
					phone_e164: "+155****4567",
					email: "alice@example.com",
				},
				{
					id: "c-2",
					workspace_id: "ws-1",
					name: "Bob",
					phone_e164: "+155****9999",
					email: "bob@example.com",
				},
			],
			conversations: [
				{
					id: "conv-1",
					workspace_id: "ws-1",
					contact_id: "c-1",
					last_message_at: "2026-05-01T00:00:00Z",
					archived_at: null,
				},
				{
					id: "conv-bob",
					workspace_id: "ws-1",
					contact_id: "c-2",
					last_message_at: "2026-05-01T00:00:00Z",
					archived_at: null,
				},
			],
		});

		const { results } = await searchConversationsByContact(
			admin,
			"ws-1",
			"alice",
		);

		expect(results).toHaveLength(1);
		expect(results[0].conversationId).toBe("conv-1");
		expect(results[0].topMatch).toBe("Alice Anderson");
	});

	it("matches by contact email address", async () => {
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-1",
					workspace_id: "ws-1",
					name: "Alice Anderson",
					phone_e164: "+155****4567",
					email: "alice@example.com",
				},
				{
					id: "c-2",
					workspace_id: "ws-1",
					name: "Bob",
					phone_e164: "+155****9999",
					email: "bob@example.com",
				},
			],
			conversations: [
				{
					id: "conv-1",
					workspace_id: "ws-1",
					contact_id: "c-1",
					last_message_at: "2026-05-01T00:00:00Z",
					archived_at: null,
				},
				{
					id: "conv-bob",
					workspace_id: "ws-1",
					contact_id: "c-2",
					last_message_at: "2026-05-01T00:00:00Z",
					archived_at: null,
				},
			],
		});

		const { results, total } = await searchConversationsByContact(
			admin,
			"ws-1",
			"alice@example.com",
		);

		expect(total).toBe(1);
		expect(results).toHaveLength(1);
		expect(results[0].conversationId).toBe("conv-1");
		expect(results[0].topMatch).toBe("alice@example.com");
		expect(results[0].contactName).toBe("Alice Anderson");
	});

	it("keeps topMatch on name when an @ query matched name but not email", async () => {
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-1",
					workspace_id: "ws-1",
					name: "Alice @ HQ",
					phone_e164: "+155****4567",
					email: "alice@example.com",
				},
			],
			conversations: [
				{
					id: "conv-1",
					workspace_id: "ws-1",
					contact_id: "c-1",
					last_message_at: "2026-05-01T00:00:00Z",
					archived_at: null,
				},
			],
		});

		const { results } = await searchConversationsByContact(
			admin,
			"ws-1",
			"alice @ hq",
		);

		expect(results).toHaveLength(1);
		expect(results[0].conversationId).toBe("conv-1");
		expect(results[0].topMatch).toBe("Alice @ HQ");
	});

	it("prefers email matching over phoneish detection for digit-heavy emails", async () => {
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-1",
					workspace_id: "ws-1",
					name: "Alice",
					phone_e164: "+155****4567",
					email: "123456@a.co",
				},
			],
			conversations: [
				{
					id: "conv-1",
					workspace_id: "ws-1",
					contact_id: "c-1",
					last_message_at: "2026-05-01T00:00:00Z",
					archived_at: null,
				},
			],
		});

		const { results } = await searchConversationsByContact(
			admin,
			"ws-1",
			"123456@a.co",
		);

		expect(results).toHaveLength(1);
		expect(results[0].conversationId).toBe("conv-1");
		expect(results[0].topMatch).toBe("123456@a.co");
	});

	it("excludes archived conversations", async () => {
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-1",
					workspace_id: "ws-1",
					name: "Alice",
					phone_e164: "+15551234567",
				},
			],
			conversations: [
				{
					id: "conv-archived",
					workspace_id: "ws-1",
					contact_id: "c-1",
					last_message_at: "2026-05-01T00:00:00Z",
					archived_at: "2026-05-01T01:00:00Z",
				},
			],
		});

		const { results } = await searchConversationsByContact(
			admin,
			"ws-1",
			"alice",
		);
		expect(results).toEqual([]);
	});

	it("scopes by workspace_id (does not bleed across workspaces)", async () => {
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-1",
					workspace_id: "ws-OTHER",
					name: "Alice",
					phone_e164: "+15551234567",
				},
			],
			conversations: [
				{
					id: "conv-1",
					workspace_id: "ws-OTHER",
					contact_id: "c-1",
					last_message_at: "2026-05-01T00:00:00Z",
					archived_at: null,
				},
			],
		});

		const { results } = await searchConversationsByContact(
			admin,
			"ws-1",
			"alice",
		);
		expect(results).toEqual([]);
	});
});

describe("searchConversations (unioned)", () => {
	it("dedupes a conversation that matches BOTH a message body and a contact name", async () => {
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-1",
					workspace_id: "ws-1",
					name: "Alice",
					phone_e164: "+15551234567",
				},
			],
			conversations: [
				{
					id: "conv-1",
					workspace_id: "ws-1",
					contact_id: "c-1",
					last_message_at: "2026-05-01T00:00:00Z",
					archived_at: null,
				},
			],
			messages: [
				{
					id: "m-1",
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					body: "alice came by",
					direction: "inbound",
					created_at: "2026-05-01T00:00:00Z",
				},
			],
		});

		const { results, total } = await searchConversations(
			admin,
			"ws-1",
			"alice",
		);

		expect(total).toBe(1);
		expect(results).toHaveLength(1);
		expect(results[0].conversationId).toBe("conv-1");
		// message-body match (1) + contact match (+1)
		expect(results[0].matchCount).toBeGreaterThanOrEqual(2);
		// topMatch comes from the message body branch
		expect(results[0].topMatch).toBe("alice came by");
	});

	it("returns the contact-only match when message body has no hit", async () => {
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-1",
					workspace_id: "ws-1",
					name: "Alice Anderson",
					phone_e164: "+15551234567",
				},
			],
			conversations: [
				{
					id: "conv-1",
					workspace_id: "ws-1",
					contact_id: "c-1",
					last_message_at: "2026-05-01T00:00:00Z",
					archived_at: null,
				},
			],
			messages: [
				{
					id: "m-1",
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					body: "hello world",
					direction: "inbound",
					created_at: "2026-05-01T00:00:00Z",
				},
			],
		});

		const { results, total } = await searchConversations(
			admin,
			"ws-1",
			"alice",
		);
		expect(total).toBe(1);
		expect(results[0].conversationId).toBe("conv-1");
		expect(results[0].matchCount).toBe(1);
	});

	it("returns empty when nothing matches", async () => {
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-1",
					workspace_id: "ws-1",
					name: "Bob",
					phone_e164: "+15559999999",
				},
			],
			conversations: [
				{
					id: "conv-1",
					workspace_id: "ws-1",
					contact_id: "c-1",
					last_message_at: "2026-05-01T00:00:00Z",
					archived_at: null,
				},
			],
			messages: [
				{
					id: "m-1",
					workspace_id: "ws-1",
					conversation_id: "conv-1",
					body: "hello world",
					direction: "inbound",
					created_at: "2026-05-01T00:00:00Z",
				},
			],
		});

		const { results, total } = await searchConversations(
			admin,
			"ws-1",
			"nothing-matches-this-query",
		);
		expect(results).toEqual([]);
		expect(total).toBe(0);
	});
});
