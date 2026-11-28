import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../../types";
import {
	isPhoneishQuery,
	searchConversations,
	searchConversationsByContact,
	searchConversationsCombined,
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
			// Model websearch OR ("a or b") vs plain AND ("a b"). The combined
			// search path ORs tokens; the single-purpose paths AND them.
			if (q.includes(" or ")) {
				const orTokens = q
					.split(/\s+or\s+/)
					.map((t) => t.trim())
					.filter(Boolean);
				rows = rows.filter((row) => {
					const body = String(row.body ?? "").toLowerCase();
					return orTokens.some((tok) => body.includes(tok));
				});
			} else {
				const tokens = q.split(/\s+/).filter(Boolean);
				rows = rows.filter((row) => {
					const body = String(row.body ?? "").toLowerCase();
					return tokens.every((tok) => body.includes(tok));
				});
			}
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
		or(expression: string) {
			// Parse Supabase PostgREST `or` syntax: comma-separated
			// "column.op.value" clauses, OR-combined. We only need the ilike op
			// here (the combined contact search uses name/email/phone ilike).
			const clauses = expression.split(",").map((clause) => clause.trim());
			const predicates = clauses.map((clause) => {
				const match = clause.match(/^([a-z_0-9]+)\.ilike\.(.*)$/i);
				if (!match) {
					return () => false;
				}
				const [, column, pattern] = match;
				return (row: Row) => ilikeMatch(row[column], pattern);
			});
			this.state.filters.push((row) => predicates.some((p) => p(row)));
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
				if (q.includes(" or ")) {
					const orTokens = q
						.split(/\s+or\s+/)
						.map((t) => t.trim())
						.filter(Boolean);
					filtered = filtered.filter((row) => {
						const body = String(row.body ?? "").toLowerCase();
						return orTokens.some((tok) => body.includes(tok));
					});
				} else {
					const tokens = q.split(/\s+/).filter(Boolean);
					filtered = filtered.filter((row) => {
						const body = String(row.body ?? "").toLowerCase();
						return tokens.every((tok) => body.includes(tok));
					});
				}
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

	it("accepts 3+ digit phone suffix searches but rejects non-phone text", () => {
		expect(isPhoneishQuery("alice")).toBe(false);
		expect(isPhoneishQuery("alice 4")).toBe(false);
		expect(isPhoneishQuery("12")).toBe(false);
		expect(isPhoneishQuery("123")).toBe(true);
		expect(isPhoneishQuery("088")).toBe(true);
		expect(isPhoneishQuery("")).toBe(false);
	});
});

describe("searchConversationsByContact", () => {
	it("routes phoneish queries to phone_e164 and wa_id suffix paths", async () => {
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-1",
					workspace_id: "ws-1",
					name: "Alice Anderson",
					phone_e164: "+155****4567",
					wa_id: "15551234567",
				},
				{
					id: "c-2",
					workspace_id: "ws-1",
					name: "Bob",
					phone_e164: "+155****9999",
					wa_id: "15559999999",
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
			"567",
		);

		expect(total).toBe(1);
		expect(results[0].conversationId).toBe("conv-1");
		expect(results[0].topMatch).toBe("+155****4567");
		expect(results[0].contactName).toBe("Alice Anderson");
		expect(results[0].matchedFields).toEqual(["phone"]);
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

	it("gives recent conversations a heavy ranking premium", async () => {
		const now = new Date().toISOString();
		const old = "2020-01-01T00:00:00.000Z";
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-old-exact",
					workspace_id: "ws-1",
					name: "Alice",
					phone_e164: "+155****1111",
				},
				{
					id: "c-recent-prefix",
					workspace_id: "ws-1",
					name: "Alice Recent",
					phone_e164: "+155****2222",
				},
			],
			conversations: [
				{
					id: "conv-old-exact",
					workspace_id: "ws-1",
					contact_id: "c-old-exact",
					last_message_at: old,
					archived_at: null,
				},
				{
					id: "conv-recent-prefix",
					workspace_id: "ws-1",
					contact_id: "c-recent-prefix",
					last_message_at: now,
					archived_at: null,
				},
			],
		});

		const { results } = await searchConversations(admin, "ws-1", "alice");

		expect(results[0].conversationId).toBe("conv-recent-prefix");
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

describe("searchConversationsCombined (contact token + message token)", () => {
	const seed = {
		contacts: [
			{
				id: "c-maria",
				workspace_id: "ws-1",
				name: "Maria",
				phone_e164: "+393331234567",
				email: "maria@example.com",
			},
			{
				id: "c-bob",
				workspace_id: "ws-1",
				name: "Bob",
				phone_e164: "+155****9999",
				email: "bob@example.com",
			},
		],
		conversations: [
			{
				id: "conv-maria",
				workspace_id: "ws-1",
				contact_id: "c-maria",
				last_message_at: "2026-05-31T00:00:00Z",
				archived_at: null,
			},
			{
				id: "conv-bob",
				workspace_id: "ws-1",
				contact_id: "c-bob",
				last_message_at: "2026-05-31T00:00:00Z",
				archived_at: null,
			},
		],
		messages: [
			{
				id: "m-maria",
				workspace_id: "ws-1",
				conversation_id: "conv-maria",
				body: "your invoice is ready for pickup",
				direction: "outbound",
				created_at: "2026-05-30T12:00:00Z",
			},
			{
				id: "m-bob",
				workspace_id: "ws-1",
				conversation_id: "conv-bob",
				body: "see you tomorrow",
				direction: "inbound",
				created_at: "2026-05-30T12:00:00Z",
			},
		],
	};

	it("finds a conversation where the CONTACT matches one token and a MESSAGE matches another", async () => {
		const { admin } = createFakeAdmin(seed);

		// "Maria" matches contact c-maria; "invoice" matches a message in her
		// conversation. Neither single-purpose path would find this:
		//  - contact ilike "%maria invoice%" → no contact
		//  - message plainto_tsquery("maria invoice") → no single message has both
		const { results } = await searchConversationsCombined(
			admin,
			"ws-1",
			"maria invoice",
		);

		expect(results).toHaveLength(1);
		expect(results[0].conversationId).toBe("conv-maria");
		expect(results[0].contactName).toBe("Maria");
		expect(results[0].topMatch).toBe("your invoice is ready for pickup");
	});

	it("surfaces the combined hit at the top of the unioned searchConversations result", async () => {
		const { admin } = createFakeAdmin(seed);
		const { results } = await searchConversations(
			admin,
			"ws-1",
			"maria invoice",
		);

		expect(results[0].conversationId).toBe("conv-maria");
		// Combined adds the strongest signal (+2), so it outranks single-signal hits.
		expect(results[0].matchCount).toBeGreaterThanOrEqual(2);
	});

	it("returns nothing for single-token queries (left to the single-purpose paths)", async () => {
		const { admin } = createFakeAdmin(seed);
		const { results, total } = await searchConversationsCombined(
			admin,
			"ws-1",
			"maria",
		);
		expect(results).toEqual([]);
		expect(total).toBe(0);
	});

	it("returns nothing when the contact token matches but no message matches another token", async () => {
		const { admin } = createFakeAdmin(seed);
		// "Maria" matches the contact, but no message contains "spaceship".
		const { results, total } = await searchConversationsCombined(
			admin,
			"ws-1",
			"maria spaceship",
		);
		expect(results).toEqual([]);
		expect(total).toBe(0);
	});

	it("treats websearch operator punctuation as separators, not operators", async () => {
		const { admin } = createFakeAdmin(seed);
		const { results, total } = await searchConversationsCombined(
			admin,
			"ws-1",
			"maria -spaceship",
		);
		expect(results).toEqual([]);
		expect(total).toBe(0);
	});

	it("tolerates PostgREST or-grammar punctuation in tokens without erroring", async () => {
		const { admin } = createFakeAdmin(seed);
		// A query with a comma / parens must not break the .or() expression.
		// "maria," sanitizes to "maria"; "invoice)" sanitizes to "invoice".
		const { results } = await searchConversationsCombined(
			admin,
			"ws-1",
			"maria, invoice)",
		);
		expect(results).toHaveLength(1);
		expect(results[0].conversationId).toBe("conv-maria");
	});

	it("does not bleed across workspaces", async () => {
		const { admin } = createFakeAdmin({
			contacts: [
				{
					id: "c-maria",
					workspace_id: "ws-OTHER",
					name: "Maria",
					phone_e164: "+393331234567",
					email: "maria@example.com",
				},
			],
			conversations: [
				{
					id: "conv-maria",
					workspace_id: "ws-OTHER",
					contact_id: "c-maria",
					last_message_at: "2026-05-31T00:00:00Z",
					archived_at: null,
				},
			],
			messages: [
				{
					id: "m-maria",
					workspace_id: "ws-OTHER",
					conversation_id: "conv-maria",
					body: "your invoice is ready",
					direction: "outbound",
					created_at: "2026-05-30T12:00:00Z",
				},
			],
		});
		const { results } = await searchConversationsCombined(
			admin,
			"ws-1",
			"maria invoice",
		);
		expect(results).toEqual([]);
	});
});
