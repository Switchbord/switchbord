// BORD-342: tests for inbound-media persistence on upsertInboundMessage.
//
// These tests exercise the SQL-facing DB adapter directly, with a tiny
// in-memory fake Supabase client covering the `messages` and `conversations`
// tables. They assert:
//   (1) happy path — media fields land in the inserted row;
//   (2) failure path — when the webhook processor passes no media block,
//       the message row still inserts successfully with media_* NULL.
//
// The actual download-and-upload pipeline (`resolveInboundMedia` inside
// webhook.ts) is best-effort: its unit tests live alongside downloadMetaMedia
// and uploadIncomingMedia; here we validate that the persistence contract
// gracefully handles both shapes.

import { describe, expect, it } from "vitest";
import { upsertInboundMessage } from "../messages";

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

describe("upsertInboundMessage — BORD-342 inbound media", () => {
	it("persists normalized quick reply metadata in the inbound payload", async () => {
		const { admin, store } = buildFake();

		await upsertInboundMessage(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			channelId: "ch-1",
			contactId: "contact-1",
			providerMessageId: "wamid.BUTTON",
			body: "Non ancora",
			profileName: "Ada",
			timestamp: new Date().toISOString(),
			raw: {
				type: "button",
				button: {
					payload: "futura_not_booked",
					text: "Non ancora",
				},
			},
			type: "button",
			buttonId: "futura_not_booked",
			buttonTitle: "Non ancora",
			replyKind: "template_button",
		});

		expect(store.messages).toHaveLength(1);
		expect(store.messages[0]?.payload).toMatchObject({
			messageType: "button",
			buttonId: "futura_not_booked",
			buttonTitle: "Non ancora",
			replyKind: "template_button",
		});
	});

	it("persists redacted Flow response metadata and no raw Flow response", async () => {
		const { admin, store } = buildFake();

		await upsertInboundMessage(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			channelId: "ch-1",
			contactId: "contact-1",
			providerMessageId: "wamid.FLOW",
			body: "Sent",
			profileName: "Ada",
			timestamp: new Date().toISOString(),
			raw: {
				type: "interactive",
				interactive: {
					type: "nfm_reply",
				},
				flowResponse: {
					phone: "+390000000000",
				},
			},
			type: "interactive",
			replyKind: "interactive_flow",
			flowResponseRedacted: {
				party: "2 adulti e 1 bimbo",
				phone: "[redacted]",
			},
		});

		expect(store.messages).toHaveLength(1);
		expect(store.messages[0]?.payload).toMatchObject({
			replyKind: "interactive_flow",
			flowResponseRedacted: {
				party: "2 adulti e 1 bimbo",
				phone: "[redacted]",
			},
		});
		expect(
			(store.messages[0]?.payload as Record<string, unknown>).flowResponse,
		).toBeUndefined();
	});

	it("persists media_* columns when media info is provided", async () => {
		const { admin, store } = buildFake();

		await upsertInboundMessage(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			channelId: "ch-1",
			contactId: "contact-1",
			providerMessageId: "wamid.ABC",
			body: "[image] Sunset selfie",
			profileName: "Ada",
			timestamp: new Date().toISOString(),
			raw: {
				type: "image",
				image: {
					id: "meta-media-1",
					mime_type: "image/jpeg",
					sha256: "deadbeef",
					caption: "Sunset selfie",
				},
			},
			type: "image",
			media: {
				mediaType: "image",
				mediaUrl:
					"https://storage.example/message-media/ws-1/2026-04-30/wamid.ABC-deadbeef.jpg",
				mediaS3Key: "message-media/ws-1/2026-04-30/wamid.ABC-deadbeef.jpg",
				mediaMimeType: "image/jpeg",
				mediaSha256: "deadbeef",
				mediaCaption: "Sunset selfie",
				mediaFilename: null,
				mediaSizeBytes: 12345,
			},
		});

		expect(store.messages).toHaveLength(1);
		const inserted = store.messages[0];
		expect(inserted?.media_type).toBe("image");
		expect(inserted?.media_url).toContain("wamid.ABC-deadbeef.jpg");
		expect(inserted?.media_s3_key).toBe(
			"message-media/ws-1/2026-04-30/wamid.ABC-deadbeef.jpg",
		);
		expect(inserted?.media_mime_type).toBe("image/jpeg");
		expect(inserted?.media_sha256).toBe("deadbeef");
		expect(inserted?.media_caption).toBe("Sunset selfie");
		expect(inserted?.media_size_bytes).toBe(12345);
		expect(inserted?.direction).toBe("inbound");
	});

	it("inserts the message with NULL media_* when no media info is provided (download failure path)", async () => {
		const { admin, store } = buildFake();

		await upsertInboundMessage(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			channelId: "ch-1",
			contactId: "contact-1",
			providerMessageId: "wamid.NOMEDIA",
			body: "hello",
			profileName: "Ada",
			timestamp: new Date().toISOString(),
			raw: { type: "text", text: { body: "hello" } },
			type: "text",
			// No media block at all — simulates non-media messages AND the
			// failure path where resolveInboundMedia returned null/undefined.
		});

		expect(store.messages).toHaveLength(1);
		const inserted = store.messages[0];
		expect(inserted?.body).toBe("hello");
		// media columns should not be present (or be undefined / null)
		expect(inserted?.media_type ?? null).toBeNull();
		expect(inserted?.media_url ?? null).toBeNull();
	});

	it("is idempotent on duplicate provider_message_id", async () => {
		const { admin, store } = buildFake({
			messages: [
				{
					id: "existing-1",
					workspace_id: "ws-1",
					provider_message_id: "wamid.DUP",
					body: "prior",
				},
			],
		});

		const result = await upsertInboundMessage(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			channelId: "ch-1",
			contactId: "contact-1",
			providerMessageId: "wamid.DUP",
			body: "second attempt",
			timestamp: new Date().toISOString(),
			raw: {},
			type: "text",
		});

		expect(store.messages).toHaveLength(1);
		expect(result.id).toBe("existing-1");
	});
});
