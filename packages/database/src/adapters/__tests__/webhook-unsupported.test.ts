// BORD-414: tests for unsupported-message (Cloud API error 131051) parsing
// and persistence. WhatsApp delivers `type: "unsupported"` messages with an
// empty body, an `errors` array, and the original subtype under
// `unsupported.type`; preserve all of it in `payload.unsupported` so the inbox
// can identify what the customer sent instead of rendering a blank bubble.

import { describe, expect, it } from "vitest";
import { upsertInboundMessage } from "../messages";
import { extractUnsupportedMessageInfo } from "../webhook";

type Row = Record<string, unknown>;

interface Store {
	messages: Row[];
	conversations: Row[];
}

const buildFake = (seed: Partial<Store> = {}) => {
	const store: Store = {
		messages: seed.messages ?? [],
		conversations: seed.conversations ?? [
			{ id: "conv-1", service_window_state: "open" },
		],
	};

	const fromTable = (table: keyof Store) => {
		const rows = store[table];
		const state = {
			filters: [] as Array<[string, unknown]>,
			pendingInsert: null as Row | null,
			pendingUpdate: null as Row | null,
		};
		const match = (row: Row) =>
			state.filters.every(([col, val]) => row[col] === val);

		const api: Record<string, (...args: unknown[]) => unknown> = {
			select: () => api,
			eq: (col: unknown, val: unknown) => {
				state.filters.push([col as string, val]);
				return api;
			},
			maybeSingle: async () => {
				const m = rows.filter(match);
				return { data: m[0] ?? null, error: null };
			},
			single: async () => {
				if (state.pendingInsert) {
					const newRow = {
						id: `row-${rows.length + 1}`,
						...state.pendingInsert,
					};
					rows.push(newRow);
					return { data: newRow, error: null };
				}
				const m = rows.filter(match);
				if (!m[0]) return { data: null, error: { message: "no rows" } };
				return { data: m[0], error: null };
			},
			insert: (patch: unknown) => {
				state.pendingInsert = patch as Row;
				return api;
			},
			update: (patch: unknown) => {
				state.pendingUpdate = patch as Row;
				const filter = {
					eq: (col: unknown, val: unknown) => {
						state.filters.push([col as string, val]);
						return filter;
					},
					// biome-ignore lint/suspicious/noThenProperty: Supabase query builders are intentionally awaitable test doubles.
					then: (resolve: (value: { error: null }) => unknown) => {
						const target = rows.find(match);
						if (target && state.pendingUpdate) {
							Object.assign(target, state.pendingUpdate);
						}
						return Promise.resolve(resolve({ error: null }));
					},
				};
				return filter;
			},
		};
		return api;
	};

	// biome-ignore lint/suspicious/noExplicitAny: test-only fake shape
	const admin: any = {
		from: (table: string) => fromTable(table as keyof Store),
	};

	return { admin, store };
};

describe("extractUnsupportedMessageInfo — BORD-414", () => {
	it("extracts code + details from a Cloud API unsupported payload", () => {
		const info = extractUnsupportedMessageInfo("unsupported", {
			type: "unsupported",
			unsupported: { type: "video_note" },
			errors: [
				{
					code: 131051,
					title: "Message type unknown",
					error_data: { details: "Message type is currently not supported." },
				},
			],
		});

		expect(info).toEqual({
			type: "video_note",
			code: 131051,
			details: "Message type is currently not supported.",
		});
	});

	it("supports the legacy top-level details field and missing errors", () => {
		expect(
			extractUnsupportedMessageInfo("unsupported", {
				errors: [{ code: 131051, details: "Unsupported message type" }],
			}),
		).toEqual({
			type: undefined,
			code: 131051,
			details: "Unsupported message type",
		});
		expect(extractUnsupportedMessageInfo("unsupported", {})).toEqual({
			type: undefined,
			code: undefined,
			details: undefined,
		});
		expect(extractUnsupportedMessageInfo("text", {})).toBeUndefined();
	});

	it("drops malformed provider subtypes before operator-facing persistence", () => {
		expect(
			extractUnsupportedMessageInfo("unsupported", {
				unsupported: { type: " VIDEO NOTE\n<script>" },
			}),
		).toEqual({ type: undefined, code: undefined, details: undefined });
	});
});

describe("upsertInboundMessage — BORD-414 unsupported messages", () => {
	it("persists unsupported error info into the message payload", async () => {
		const { admin, store } = buildFake();

		await upsertInboundMessage(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			channelId: "ch-1",
			contactId: "contact-1",
			providerMessageId: "wamid.UNSUPPORTED",
			body: "",
			profileName: "Ada",
			timestamp: new Date().toISOString(),
			raw: {
				type: "unsupported",
				unsupported: { type: "video_note" },
				errors: [
					{
						code: 131051,
						title: "Message type unknown",
						error_data: {
							details: "Message type is currently not supported.",
						},
					},
				],
			},
			type: "unsupported",
			unsupported: {
				type: "video_note",
				code: 131051,
				details: "Message type is currently not supported.",
			},
		});

		expect(store.messages).toHaveLength(1);
		expect(store.messages[0]?.payload).toMatchObject({
			messageType: "unsupported",
			unsupported: {
				type: "video_note",
				code: 131051,
				details: "Message type is currently not supported.",
			},
		});
	});

	it("backfills the subtype when a retry finds a legacy message row", async () => {
		const { admin, store } = buildFake({
			messages: [
				{
					id: "legacy-message",
					workspace_id: "ws-1",
					provider_message_id: "wamid.UNSUPPORTED",
					payload: {
						messageType: "unsupported",
						unsupported: {
							code: 131051,
							details: "Message type is currently not supported.",
						},
					},
				},
			],
		});

		await upsertInboundMessage(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			channelId: "ch-1",
			contactId: "contact-1",
			providerMessageId: "wamid.UNSUPPORTED",
			body: "[unsupported] Message type is currently not supported.",
			timestamp: "2026-07-28T15:00:53.000Z",
			raw: { type: "unsupported", unsupported: { type: "video_note" } },
			type: "unsupported",
			unsupported: {
				type: "video_note",
				code: 131051,
				details: "Message type is currently not supported.",
			},
		});

		expect(store.messages[0]?.payload).toMatchObject({
			unsupported: {
				type: "video_note",
				code: 131051,
				details: "Message type is currently not supported.",
			},
		});
	});
});
