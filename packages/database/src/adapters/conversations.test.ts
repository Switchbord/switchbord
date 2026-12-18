import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../types";
import {
	listConversationMessagesFromSupabase,
	mapMessageRow,
} from "./conversations";

type FakeRow = Record<string, unknown>;
type FakeDb = {
	channels: FakeRow[];
	conversations: FakeRow[];
	messages: FakeRow[];
	whatsapp_flow_events: FakeRow[];
};

const makeRow = (overrides: Record<string, unknown> = {}) =>
	({
		id: "message-1",
		direction: "inbound",
		status: "delivered",
		send_mode: "freeform",
		author_label: "Customer",
		body: "[image] Storefront",
		created_at: "2026-04-26T12:00:00Z",
		provider_message_id: "wamid.image",
		template_name: null,
		error_code: null,
		payload: {},
		...overrides,
	}) as never;

const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		channels: [],
		conversations: [],
		messages: [],
		whatsapp_flow_events: [],
		...seed,
	};
	const calls: Array<{
		readonly table: keyof FakeDb;
		readonly selection: string;
		readonly filters: readonly {
			readonly column: string;
			readonly value: unknown;
		}[];
	}> = [];

	class Query {
		private filters: Array<{
			readonly column: string;
			readonly value: unknown;
		}> = [];
		private orderBy: Array<{
			readonly column: string;
			readonly ascending: boolean;
		}> = [];
		private limitCount: number | null = null;
		private selection = "*";

		constructor(private readonly table: keyof FakeDb) {}

		select(clause = "*") {
			this.selection = clause;
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push({ column, value });
			return this;
		}

		or(expression: string) {
			const match = expression.match(
				/^(created_at|updated_at)\.([lg]t)\.([^,]+),and\((created_at|updated_at)\.eq\.([^,]+),id\.([lg]t)\.([^)]*)\)$/,
			);
			if (!match) {
				throw new Error(`unsupported or expression: ${expression}`);
			}
			const [
				,
				timeColumn,
				createdOp,
				createdAt,
				equalColumn,
				equalCreatedAt,
				idOp,
				id,
			] = match;
			if (createdAt !== equalCreatedAt || timeColumn !== equalColumn) {
				throw new Error(`mismatched cursor expression: ${expression}`);
			}
			this.filters.push({
				column: "__cursor",
				value: { timeColumn, createdAt, createdOp, id, idOp },
			});
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			this.filters.push({ column: `__in:${column}`, value: [...values] });
			return this;
		}

		order(column: string, options: { ascending?: boolean } = {}) {
			this.orderBy.push({ column, ascending: options.ascending ?? true });
			return this;
		}

		limit(count: number) {
			this.limitCount = count;
			return this;
		}

		maybeSingle() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: FakeRow[]; error: null }) => unknown) {
			calls.push({
				table: this.table,
				selection: this.selection,
				filters: [...this.filters],
			});
			return Promise.resolve({ data: this.rows(), error: null }).then(resolve);
		}

		private rows() {
			let rows = db[this.table].filter((row) =>
				this.filters.every((filter) => {
					if (filter.column.startsWith("__in:")) {
						const column = filter.column.slice("__in:".length);
						return (filter.value as readonly unknown[]).includes(row[column]);
					}
					if (filter.column === "__cursor") {
						const cursor = filter.value as {
							readonly timeColumn: "created_at" | "updated_at";
							readonly createdAt: string;
							readonly createdOp: "gt" | "lt";
							readonly id: string;
							readonly idOp: "gt" | "lt";
						};
						const createdAt = String(row[cursor.timeColumn] ?? "");
						const id = String(row.id ?? "");
						const createdMatches =
							cursor.createdOp === "gt"
								? createdAt > cursor.createdAt
								: createdAt < cursor.createdAt;
						const idMatches =
							cursor.idOp === "gt" ? id > cursor.id : id < cursor.id;
						return (
							createdMatches || (createdAt === cursor.createdAt && idMatches)
						);
					}
					return row[filter.column] === filter.value;
				}),
			);
			for (const { column, ascending } of [...this.orderBy].reverse()) {
				rows = [...rows].sort((left, right) => {
					const leftValue = String(left[column] ?? "");
					const rightValue = String(right[column] ?? "");
					return ascending
						? leftValue.localeCompare(rightValue)
						: rightValue.localeCompare(leftValue);
				});
			}
			if (this.limitCount !== null) {
				rows = rows.slice(0, this.limitCount);
			}
			if (this.selection === "*") return rows;
			const selectedColumns = this.selection
				.split(",")
				.map((column) => column.trim())
				.filter(Boolean);
			return rows.map((row) =>
				Object.fromEntries(
					selectedColumns.map((column) => [column, row[column]]),
				),
			);
		}
	}

	return {
		admin: {
			from(table: keyof FakeDb) {
				if (!(table in db)) {
					throw new Error(`missing fake table: ${String(table)}`);
				}
				return new Query(table);
			},
		} as unknown as SupabaseClient<Database>,
		calls,
		db,
	};
};

const createMessageRow = (overrides: Record<string, unknown> = {}) =>
	makeRow({
		workspace_id: "ws-1",
		conversation_id: "conv-1",
		channel_id: "channel-1",
		contact_id: "contact-1",
		payload: {},
		...overrides,
	});

describe("mapMessageRow", () => {
	it("exposes interactive button/list reply metadata for inbox rendering", () => {
		const message = mapMessageRow(
			makeRow({
				body: "Family package",
				payload: {
					messageType: "interactive",
					replyKind: "interactive_list",
					buttonId: "pkg_family",
					buttonTitle: "Family package",
					buttonDescription: "2 adults + children, seaside resorts",
				},
			}),
		);

		expect(message.meta).toMatchObject({
			replyKind: "interactive_list",
			interactiveReplyId: "pkg_family",
			interactiveReplyTitle: "Family package",
			interactiveReplyDescription: "2 adults + children, seaside resorts",
		});
	});

	it("marks outbound draft-derived messages as AI generated for persistent robot attribution", () => {
		const message = mapMessageRow(
			makeRow({
				direction: "outbound",
				author_label: "GB Agent",
				payload: { sourceDraftId: "draft-1" },
			}),
		);

		expect(message.meta).toMatchObject({
			sourceDraftId: "draft-1",
			aiGenerated: true,
		});
	});

	it("exposes redacted WhatsApp Flow response metadata for temporary inbox rendering", () => {
		const message = mapMessageRow(
			makeRow({
				body: "Sent",
				payload: {
					messageType: "interactive",
					replyKind: "interactive_flow",
					flowResponseRedacted: {
						party: "2 adulti e 1 bimbo di 7 anni",
						dates: "12-19 luglio",
						destinations: "Puglia o Basilicata",
						preferences: "All inclusive, budget 1000 euro",
					},
				},
			}),
		);

		expect(message.meta).toMatchObject({
			replyKind: "interactive_flow",
			flowResponseRedacted: {
				party: "2 adulti e 1 bimbo di 7 anni",
				dates: "12-19 luglio",
				destinations: "Puglia o Basilicata",
				preferences: "All inclusive, budget 1000 euro",
			},
		});
		expect(message.meta?.flowResponse).toBeUndefined();
	});

	it("removes Flow transport fields and re-redacts copied legacy metadata", () => {
		const message = mapMessageRow(
			makeRow({
				body: "Sent",
				payload: {
					replyKind: "interactive_flow",
					flowResponseRedacted: {
						party: "2 adulti e 1 bimbo di 7 anni",
						flow_token: "secret-flow-token",
						screen: "FORM",
						phone: "+390000000000",
						nested: {
							email: "customer@example.com",
							screen_id: "screen-id",
						},
					},
				},
			}),
		);

		expect(message.meta?.flowResponseRedacted).toEqual({
			party: "2 adulti e 1 bimbo di 7 anni",
			phone: "[redacted]",
			nested: {
				email: "[redacted]",
			},
		});
		expect(JSON.stringify(message.meta?.flowResponseRedacted)).not.toContain(
			"secret-flow-token",
		);
	});

	it("derives outbound image attachment media from queued payload media fields", () => {
		const message = mapMessageRow(
			makeRow({
				direction: "outbound",
				send_mode: "media",
				body: "Capital = Speed",
				payload: {
					mediaUrl: "https://cdn.example.com/workspace-attachments/photo.jpeg",
					mediaType: "image",
					mediaCaption: "Capital = Speed",
					mediaFilename: "photo.jpeg",
				},
			}),
		);

		expect(message.media).toEqual({
			type: "image",
			url: "https://cdn.example.com/workspace-attachments/photo.jpeg",
			s3Key: undefined,
			mimeType: undefined,
			sha256: undefined,
			caption: "Capital = Speed",
			filename: "photo.jpeg",
			sizeBytes: undefined,
		});
	});

	it("derives outbound template image header media from templateComponents", () => {
		const message = mapMessageRow(
			makeRow({
				direction: "outbound",
				send_mode: "template",
				template_name: "futura_v10_inspiration_photos_b",
				body: "Ciao Maria",
				payload: {
					templateComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: {
										link: "https://cdn.example.com/workspace-attachments/Futura1.jpeg",
									},
								},
							],
						},
					],
				},
			}),
		);

		expect(message.media).toEqual({
			type: "image",
			url: "https://cdn.example.com/workspace-attachments/Futura1.jpeg",
			s3Key: undefined,
			mimeType: undefined,
			sha256: undefined,
			caption: undefined,
			filename: undefined,
			sizeBytes: undefined,
		});
	});

	it("derives outbound template image header media from campaign-captured headerImageUrl when Meta send used image id", () => {
		const message = mapMessageRow(
			makeRow({
				direction: "outbound",
				send_mode: "template",
				template_name: "gbv_repeat_resort_switch5_c_v1",
				body: "Ciao Maria, codice SWITCH5",
				payload: {
					metaMediaId: "1006022618587390",
					headerImageUrl:
						"https://cdn.example.com/workspace-attachments/switch5.png",
					templateComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: { id: "1006022618587390" },
								},
							],
						},
					],
				},
			}),
		);

		expect(message.media).toMatchObject({
			type: "image",
			url: "https://cdn.example.com/workspace-attachments/switch5.png",
			caption: undefined,
		});
		expect(message.meta?.templateHeaderMediaId).toBe("1006022618587390");
	});

	it("proxies outbound template image headers when only a Meta media id was persisted and exposes template buttons", () => {
		const message = mapMessageRow(
			makeRow({
				id: "5840a5f1-bc36-43fa-b271-1fe70d0ec6dc",
				direction: "outbound",
				send_mode: "template",
				template_name: "gbv_quote_recovery_options_b_img_v1",
				body: "Ciao Tonino",
				payload: {
					templateLocale: "it",
					imageMediaId: "1497907428317696",
					templateComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: { id: "1497907428317696" },
								},
							],
						},
					],
				},
			}),
			undefined,
			[
				{
					name: "gbv_quote_recovery_options_b_img_v1",
					locale: "it",
					components: [
						{
							type: "BUTTONS",
							buttons: [
								{ type: "QUICK_REPLY", text: "Sì, mandami opzioni" },
								{ type: "QUICK_REPLY", text: "Ho già fatto" },
								{ type: "QUICK_REPLY", text: "Non quest'anno" },
							],
						},
					],
				},
			],
		);

		expect(message.media).toMatchObject({
			type: "image",
			url: "/api/inbox/messages/5840a5f1-bc36-43fa-b271-1fe70d0ec6dc/template-header-image",
			caption: undefined,
		});
		expect(message.meta?.templateHeaderMediaId).toBe("1497907428317696");
		expect(message.meta?.templateButtons).toEqual([
			{ type: "QUICK_REPLY", text: "Sì, mandami opzioni" },
			{ type: "QUICK_REPLY", text: "Ho già fatto" },
			{ type: "QUICK_REPLY", text: "Non quest'anno" },
		]);
	});

	it("prefers durable media_* columns over the template-header proxy when already written back to the object store", () => {
		const message = mapMessageRow(
			makeRow({
				id: "5840a5f1-bc36-43fa-b271-1fe70d0ec6dc",
				direction: "outbound",
				send_mode: "template",
				template_name: "gbv_quote_recovery_options_b_img_v1",
				body: "Ciao Tonino",
				payload: {
					imageMediaId: "1497907428317696",
				},
				media_type: "image",
				media_url:
					"https://cdn.example.com/message-media/ws-1/2026-07-22/header.jpg",
				media_s3_key: "message-media/ws-1/2026-07-22/header.jpg",
				media_mime_type: "image/jpeg",
			}),
		);

		expect(message.media).toMatchObject({
			type: "image",
			url: "https://cdn.example.com/message-media/ws-1/2026-07-22/header.jpg",
			s3Key: "message-media/ws-1/2026-07-22/header.jpg",
			mimeType: "image/jpeg",
		});
	});

	it("does not derive renderable media from headerImageUrl on non-template messages", () => {
		const message = mapMessageRow(
			makeRow({
				direction: "outbound",
				send_mode: "freeform",
				body: "Plain text",
				payload: {
					headerImageUrl:
						"https://cdn.example.com/workspace-attachments/switch5.png",
				},
			}),
		);

		expect(message.media).toBeUndefined();
	});

	it("maps inbound media columns into renderable message media", () => {
		const message = mapMessageRow(
			makeRow({
				media_type: "image",
				media_url: "https://cdn.example.com/message-media/ws/photo.jpg",
				media_s3_key: "message-media/ws/photo.jpg",
				media_mime_type: "image/jpeg",
				media_sha256: "abc123",
				media_caption: "Storefront",
				media_filename: null,
				media_size_bytes: 123_456,
			}),
		);

		expect(message.media).toEqual({
			type: "image",
			url: "https://cdn.example.com/message-media/ws/photo.jpg",
			s3Key: "message-media/ws/photo.jpg",
			mimeType: "image/jpeg",
			sha256: "abc123",
			caption: "Storefront",
			filename: undefined,
			sizeBytes: 123_456,
		});
	});

	it("derives image media from raw Meta payload when media columns are missing", () => {
		const message = mapMessageRow(
			makeRow({
				body: "[image - no caption]",
				payload: {
					messageType: "image",
					image: {
						id: "meta-media-1",
						mime_type: "image/png",
						sha256: "payload-sha",
						caption: "Fallback caption",
					},
				},
			}),
		);

		expect(message.media).toEqual({
			type: "image",
			url: undefined,
			s3Key: undefined,
			mimeType: "image/png",
			sha256: "payload-sha",
			caption: "Fallback caption",
			filename: undefined,
			sizeBytes: undefined,
		});
	});
});

describe("listConversationMessagesFromSupabase", () => {
	const seed = () =>
		createFakeAdmin({
			channels: [{ id: "channel-1", workspace_id: "ws-1" }],
			conversations: [
				{ id: "conv-1", workspace_id: "ws-1" },
				{ id: "conv-1", workspace_id: "ws-2" },
			],
			messages: [
				createMessageRow({
					id: "msg-flow",
					created_at: "2026-04-28T09:59:00.000Z",
					body: "Sent",
					payload: { replyKind: "interactive_flow" },
				}),
				createMessageRow({
					id: "msg-legacy-flow",
					created_at: "2026-04-28T09:59:30.000Z",
					body: "Sent",
					payload: {},
				}),
				createMessageRow({
					id: "msg-1",
					created_at: "2026-04-28T10:00:00.000Z",
					body: "one",
				}),
				createMessageRow({
					id: "msg-2",
					created_at: "2026-04-28T10:00:00.000Z",
					body: "two",
				}),
				createMessageRow({
					id: "msg-3",
					created_at: "2026-04-28T10:01:00.000Z",
					body: "three",
				}),
				createMessageRow({
					id: "msg-4",
					created_at: "2026-04-28T10:02:00.000Z",
					body: "four",
				}),
				createMessageRow({
					id: "msg-cross",
					workspace_id: "ws-2",
					created_at: "2026-04-28T10:03:00.000Z",
					body: "cross workspace",
				}),
			],
			whatsapp_flow_events: [
				{
					workspace_id: "ws-1",
					event_type: "flow.completed",
					message_id: "msg-flow",
					response_redacted: {
						party: "2 adulti e 1 bimbo",
						period: "prima settimana di luglio",
						phone: "[redacted]",
					},
				},
				{
					workspace_id: "ws-2",
					event_type: "flow.completed",
					message_id: "msg-flow",
					response_redacted: { party: "cross workspace" },
				},
				{
					workspace_id: "ws-1",
					event_type: "flow.completed",
					message_id: "msg-legacy-flow",
					response_redacted: {
						party: "legacy 2 adulti",
						period: "legacy luglio",
					},
				},
			],
		});

	it("returns the latest page in ascending render order with a stable watermark", async () => {
		const { admin } = seed();

		const page = await listConversationMessagesFromSupabase(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			limit: 3,
		});

		expect(page?.messages.map((message) => message.id)).toEqual([
			"msg-2",
			"msg-3",
			"msg-4",
		]);
		expect(page?.pageInfo).toEqual({
			hasMoreBefore: true,
			hasMoreAfter: false,
			latestWatermark: {
				createdAt: "2026-04-28T10:02:00.000Z",
				id: "msg-4",
			},
			latestUpdatedWatermark: {
				id: "msg-4",
				updatedAt: "2026-04-28T10:02:00.000Z",
			},
		});
	});

	it("returns after-watermark deltas using created_at and id tie-breakers", async () => {
		const { admin } = seed();

		const page = await listConversationMessagesFromSupabase(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			limit: 10,
			after: {
				createdAt: "2026-04-28T10:00:00.000Z",
				id: "msg-1",
			},
		});

		expect(page?.messages.map((message) => message.id)).toEqual([
			"msg-2",
			"msg-3",
			"msg-4",
		]);
		expect(page?.pageInfo.hasMoreBefore).toBe(false);
		expect(page?.pageInfo.hasMoreAfter).toBe(false);
	});

	it("flags a full after-watermark page so the client does not stop at a hole", async () => {
		const { admin } = seed();

		const page = await listConversationMessagesFromSupabase(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			limit: 2,
			after: {
				createdAt: "2026-04-28T10:00:00.000Z",
				id: "msg-1",
			},
		});

		expect(page?.messages.map((message) => message.id)).toEqual([
			"msg-2",
			"msg-3",
		]);
		expect(page?.pageInfo.hasMoreAfter).toBe(true);
		expect(page?.pageInfo.hasMoreBefore).toBe(false);
	});

	it("flags a full updatedAfter page", async () => {
		const { admin } = createFakeAdmin({
			channels: [{ id: "channel-1", workspace_id: "ws-1" }],
			conversations: [{ id: "conv-1", workspace_id: "ws-1" }],
			messages: ["a", "b", "c"].map((suffix, index) =>
				createMessageRow({
					id: `msg-${suffix}`,
					created_at: "2026-04-28T10:00:00.000Z",
					updated_at: `2026-04-28T11:0${index}:00.000Z`,
				}),
			),
		});

		const page = await listConversationMessagesFromSupabase(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			limit: 2,
			updatedAfter: {
				updatedAt: "2026-04-28T10:30:00.000Z",
				id: "msg-0",
			},
		});

		expect(page?.messages.map((message) => message.id)).toEqual([
			"msg-a",
			"msg-b",
		]);
		expect(page?.pageInfo.hasMoreAfter).toBe(true);
		expect(page?.pageInfo.hasMoreBefore).toBe(false);
	});

	it("returns older history before a cursor in ascending render order", async () => {
		const { admin } = seed();

		const page = await listConversationMessagesFromSupabase(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			limit: 2,
			before: {
				createdAt: "2026-04-28T10:01:00.000Z",
				id: "msg-3",
			},
		});

		expect(page?.messages.map((message) => message.id)).toEqual([
			"msg-1",
			"msg-2",
		]);
		expect(page?.pageInfo.hasMoreBefore).toBe(true);
	});

	it("hydrates missing Flow response metadata from canonical flow events", async () => {
		const { admin } = seed();

		const page = await listConversationMessagesFromSupabase(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			limit: 10,
		});

		const flowMessage = page?.messages.find(
			(message) => message.id === "msg-flow",
		);
		expect(flowMessage?.meta?.flowResponseRedacted).toEqual({
			party: "2 adulti e 1 bimbo",
			period: "prima settimana di luglio",
			phone: "[redacted]",
		});
		expect(
			JSON.stringify(flowMessage?.meta?.flowResponseRedacted),
		).not.toContain("cross workspace");
	});

	it("hydrates legacy Flow responses from flow events when message payload lacks replyKind", async () => {
		const { admin } = seed();

		const page = await listConversationMessagesFromSupabase(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			limit: 10,
		});

		const legacyFlow = page.messages.find(
			(message) => message.id === "msg-legacy-flow",
		);
		expect(legacyFlow?.meta).toMatchObject({
			replyKind: "interactive_flow",
			flowResponseRedacted: {
				party: "legacy 2 adulti",
				period: "legacy luglio",
			},
		});
	});

	it("requires both workspace_id and conversation_id filters on message reads", async () => {
		const { admin, calls } = seed();

		await listConversationMessagesFromSupabase(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			limit: 2,
		});

		const messageCalls = calls.filter((call) => call.table === "messages");
		expect(messageCalls.length).toBeGreaterThan(0);
		for (const call of messageCalls) {
			expect(call.filters).toEqual(
				expect.arrayContaining([
					{ column: "workspace_id", value: "ws-1" },
					{ column: "conversation_id", value: "conv-1" },
				]),
			);
		}
	});

	it("uses the explicit thread projection without transcript or search_vector", async () => {
		const { admin, calls } = seed();

		const page = await listConversationMessagesFromSupabase(admin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			limit: 10,
		});

		const messageRead = calls.find((call) => call.table === "messages");
		expect(messageRead?.selection).not.toBe("*");
		expect(messageRead?.selection).toContain("payload");
		expect(messageRead?.selection).toContain("media_type");
		expect(messageRead?.selection).not.toContain("transcript");
		expect(messageRead?.selection).not.toContain("search_vector");
		// The fake applies the projection, so this also proves required Flow and
		// media rendering fields survive the real PostgREST column selection.
		expect(
			page?.messages.find((message) => message.id === "msg-flow")?.meta
				?.flowResponseRedacted,
		).toEqual({
			party: "2 adulti e 1 bimbo",
			period: "prima settimana di luglio",
			phone: "[redacted]",
		});
	});

	it("returns null when the workspace-scoped conversation is missing, reading only within the caller's workspace", async () => {
		const { admin, calls } = seed();

		const page = await listConversationMessagesFromSupabase(admin, {
			workspaceId: "ws-missing",
			conversationId: "conv-1",
			limit: 2,
		});

		expect(page).toBeNull();
		// The messages read runs alongside the existence check and is scoped to
		// the caller's workspace, so another workspace's thread (conv-1 exists
		// in ws-1 and ws-2) is never read. Nothing runs after it.
		const messageCalls = calls.filter((call) => call.table === "messages");
		expect(messageCalls).toHaveLength(1);
		expect(messageCalls[0]?.filters).toEqual(
			expect.arrayContaining([
				{ column: "workspace_id", value: "ws-missing" },
				{ column: "conversation_id", value: "conv-1" },
			]),
		);
		expect(calls.some((call) => call.table === "whatsapp_flow_events")).toBe(
			false,
		);
	});

	it("starts the messages read together with the existence check (one wave, not two)", async () => {
		const { admin, calls } = seed();
		let releaseCheck: () => void = () => undefined;
		const checkGate = new Promise<void>((resolve) => {
			releaseCheck = resolve;
		});
		const gatedAdmin = {
			from(table: keyof FakeDb) {
				const query = admin.from(table as never) as unknown as {
					maybeSingle: () => Promise<unknown>;
				};
				if (table === "conversations") {
					const maybeSingle = query.maybeSingle.bind(query);
					query.maybeSingle = () => checkGate.then(maybeSingle);
				}
				return query;
			},
		} as unknown as SupabaseClient<Database>;

		const pending = listConversationMessagesFromSupabase(gatedAdmin, {
			workspaceId: "ws-1",
			conversationId: "conv-1",
			limit: 2,
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		// The existence check has not answered yet, the messages read has run.
		expect(calls.some((call) => call.table === "messages")).toBe(true);
		releaseCheck();

		const page = await pending;
		expect(page?.messages.map((message) => message.id)).toEqual([
			"msg-3",
			"msg-4",
		]);
	});
});
