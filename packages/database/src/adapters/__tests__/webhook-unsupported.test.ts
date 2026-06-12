// BORD-414: tests for unsupported-message (Cloud API error 131051) parsing
// and persistence. WhatsApp delivers `type: "unsupported"` messages with an
// empty body and an `errors` array; we extract the first error's code +
// details into `payload.unsupported` so the inbox can render a descriptive
// placeholder instead of a blank bubble.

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
				return {
					eq: (col: unknown, val: unknown) => {
						state.filters.push([col as string, val]);
						const target = rows.find(match);
						if (target && state.pendingUpdate) {
							Object.assign(target, state.pendingUpdate);
						}
						return Promise.resolve({ error: null });
					},
				};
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
			errors: [
				{
					code: 131051,
					title: "Message type unknown",
					error_data: { details: "Message type is currently not supported." },
				},
			],
		});

		expect(info).toEqual({
			code: 131051,
			details: "Message type is currently not supported.",
		});
	});

	it("supports the legacy top-level details field and missing errors", () => {
		expect(
			extractUnsupportedMessageInfo("unsupported", {
				errors: [{ code: 131051, details: "Unsupported message type" }],
			}),
		).toEqual({ code: 131051, details: "Unsupported message type" });
		expect(extractUnsupportedMessageInfo("unsupported", {})).toEqual({
			code: undefined,
			details: undefined,
		});
		expect(extractUnsupportedMessageInfo("text", {})).toBeUndefined();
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
				code: 131051,
				details: "Message type is currently not supported.",
			},
		});

		expect(store.messages).toHaveLength(1);
		expect(store.messages[0]?.payload).toMatchObject({
			messageType: "unsupported",
			unsupported: {
				code: 131051,
				details: "Message type is currently not supported.",
			},
		});
	});
});
