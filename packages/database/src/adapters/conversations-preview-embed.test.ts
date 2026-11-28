import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createRequestScope,
	runInRequestScope,
	snapshotRequestScope,
} from "../request-scope";
import {
	createFakePostgrestBuilder,
	type FakePostgrestBuilderOptions,
} from "./__tests__/support/fake-postgrest-builder";
import {
	listConversationsFromSupabase,
	listConversationsKeyset,
	resetListPreviewEmbedFallbackWarningForTests,
} from "./conversations";
import { isInboxPreviewEmbedEnabled } from "./conversations-request-shape";

// INBOX_PREVIEW_EMBED: the conversation list's latest-message previews from
// one embedded read per 200 conversations instead of one messages read per
// conversation. Both paths run over the same fixture and must hydrate the
// same list. The in-memory PostgREST applies max_rows=1000 and models the
// embedded `messages` resource with its own filters, order and limit.
// Synthetic ids only.

type Row = Record<string, unknown>;

const WS = "ws-preview";
const OTHER_WS = "ws-preview-other";
const CHANNEL = "channel-preview";
const PAGE = 250; // DEFAULT_INBOX_PAGE_SIZE

const at = (seconds: number) =>
	new Date(Date.UTC(2026, 10, 20, 9, 0, 0) + seconds * 1000).toISOString();
const pad = (n: number) => String(n).padStart(4, "0");

const RELATIONS: FakePostgrestBuilderOptions["relations"] = {
	"conversations.messages": {
		table: "messages",
		foreignKey: "conversation_id",
	},
};

const seed = (
	conversationCount = PAGE,
	builder: FakePostgrestBuilderOptions = {},
) => {
	const conversations: Row[] = [];
	const contacts: Row[] = [];
	const messages: Row[] = [];
	const flowEvents: Row[] = [];
	for (let index = 0; index < conversationCount; index += 1) {
		const id = `conv-${pad(index)}`;
		contacts.push({
			id: `contact-${pad(index)}`,
			workspace_id: WS,
			phone_e164: `+1555010${pad(index)}`,
			name: `Contact ${index}`,
			created_at: at(0),
			updated_at: at(0),
		});
		conversations.push({
			id,
			workspace_id: WS,
			channel_id: CHANNEL,
			contact_id: `contact-${pad(index)}`,
			subject: "",
			queue: "general",
			status: "open",
			assignee_user_id: null,
			unread_count: index % 7,
			tags: [],
			service_window_state: "open",
			service_window_closes_at: null,
			last_message_at: at(100_000 - index),
			archived_at: null,
			metadata: {},
			created_at: at(0),
		});
		// Every 10th conversation has no message yet.
		const messageCount = index % 10 === 9 ? 0 : 1 + (index % 3);
		for (let n = 0; n < messageCount; n += 1) {
			const messageId = `msg-${pad(index)}-${n}`;
			const isFlowReply = index % 5 === 0 && n === messageCount - 1;
			const isTemplate = index % 4 === 1 && n === messageCount - 1;
			messages.push({
				id: messageId,
				workspace_id: WS,
				conversation_id: id,
				channel_id: CHANNEL,
				contact_id: `contact-${pad(index)}`,
				direction: isTemplate || n % 2 === 1 ? "outbound" : "inbound",
				status: "delivered",
				send_mode: isTemplate ? "template" : "freeform",
				author_label: isTemplate ? "Operator" : "Customer",
				body: isFlowReply ? "Sent" : `message ${index}/${n}`,
				created_at: at(index * 10 + n),
				updated_at: at(index * 10 + n),
				provider_message_id: `wamid.preview-${messageId}`,
				template_name: isTemplate ? "welcome" : null,
				error_code: null,
				client_message_id: null,
				payload: isFlowReply ? { replyKind: "interactive_flow" } : {},
				media_type: index % 6 === 2 ? "image" : null,
				media_url: null,
				media_s3_key: index % 6 === 2 ? `media/${messageId}.jpg` : null,
				media_mime_type: index % 6 === 2 ? "image/jpeg" : null,
			});
			if (isFlowReply) {
				flowEvents.push({
					workspace_id: WS,
					event_type: "flow.completed",
					message_id: messageId,
					response_redacted: { party: `2 adults ${index}` },
					created_at: at(index * 10 + n),
				});
			}
		}
	}
	// A row of another workspace that names one of ours: newer than any of
	// conv-0000's own messages, never a preview.
	messages.push({
		id: "msg-intruder",
		workspace_id: OTHER_WS,
		conversation_id: "conv-0000",
		channel_id: CHANNEL,
		contact_id: "contact-0000",
		direction: "inbound",
		status: "delivered",
		send_mode: "freeform",
		author_label: "Intruder",
		body: "other workspace",
		created_at: at(900_000),
		updated_at: at(900_000),
		payload: {},
	});
	return createFakePostgrestBuilder(
		{
			channels: [
				{
					id: CHANNEL,
					workspace_id: WS,
					provider: "meta_whatsapp_cloud",
					display_name: "Main line",
				},
			],
			contacts,
			conversations,
			messages,
			whatsapp_flow_events: flowEvents,
			templates: [
				{
					id: "template-welcome",
					workspace_id: WS,
					name: "welcome",
					locale: "en",
					status: "approved",
					category: "utility",
					components: [{ type: "BODY", text: "Hello" }],
					variables: [],
					updated_at: at(0),
				},
			],
		},
		{ relations: RELATIONS, ...builder },
	);
};

const measure = async <T>(run: () => Promise<T>) => {
	const scope = createRequestScope("preview-embed-test");
	const result = await runInRequestScope(scope, run);
	const { supabaseCalls, supabaseWaves } = snapshotRequestScope(scope);
	return { result, calls: supabaseCalls, waves: supabaseWaves };
};

type Fake = ReturnType<typeof seed>;
const previewReads = (fake: Fake) =>
	fake.calls.filter(
		(call) =>
			(call.table === "messages" &&
				call.select.startsWith("id, workspace_id, conversation_id")) ||
			(call.table === "conversations" && call.select.includes("messages!")),
	);

const listBothWays = async (
	run: (fake: Fake) => Promise<unknown>,
	conversationCount = PAGE,
) => {
	vi.stubEnv("INBOX_PREVIEW_EMBED", "");
	const perConversationFake = seed(conversationCount, { latencyMs: 2 });
	const perConversation = await measure(() => run(perConversationFake));
	vi.stubEnv("INBOX_PREVIEW_EMBED", "1");
	const embeddedFake = seed(conversationCount, { latencyMs: 2 });
	const embedded = await measure(() => run(embeddedFake));
	return { perConversation, perConversationFake, embedded, embeddedFake };
};

beforeEach(() => {
	resetListPreviewEmbedFallbackWarningForTests();
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("INBOX_PREVIEW_EMBED", () => {
	it("is off unless set to 1/true/on", () => {
		expect(isInboxPreviewEmbedEnabled(undefined)).toBe(false);
		expect(isInboxPreviewEmbedEnabled("")).toBe(false);
		expect(isInboxPreviewEmbedEnabled("0")).toBe(false);
		expect(isInboxPreviewEmbedEnabled("yes please")).toBe(false);
		expect(isInboxPreviewEmbedEnabled("1")).toBe(true);
		expect(isInboxPreviewEmbedEnabled(" TRUE ")).toBe(true);
		expect(isInboxPreviewEmbedEnabled("on")).toBe(true);
	});

	it("hydrates the same 250-row list as the per-conversation reads", async () => {
		const { perConversation, embedded } = await listBothWays((fake) =>
			listConversationsFromSupabase(fake.admin, PAGE, 0, WS),
		);

		expect(perConversation.result).toHaveLength(PAGE);
		expect(embedded.result).toEqual(perConversation.result);
		// The fixture exercises what the preview mapping depends on.
		const byId = new Map(
			(
				embedded.result as Array<{
					id: string;
					messages: Array<{
						id: string;
						body: string;
						meta?: { flowResponseRedacted?: unknown };
					}>;
				}>
			).map((conversation) => [conversation.id, conversation]),
		);
		expect(byId.get("conv-0000")?.messages.map((m) => m.id)).toEqual([
			"msg-0000-0",
		]);
		expect(byId.get("conv-0002")?.messages.map((m) => m.id)).toEqual([
			"msg-0002-2",
		]);
		expect(byId.get("conv-0009")?.messages).toEqual([]);
		expect(
			byId.get("conv-0005")?.messages[0]?.meta?.flowResponseRedacted,
		).toEqual({ party: "2 adults 5" });
	});

	it("hydrates the same keyset page", async () => {
		const { perConversation, embedded } = await listBothWays((fake) =>
			listConversationsKeyset(fake.admin, WS, { limit: 60 }),
		);

		expect(embedded.result).toEqual(perConversation.result);
	});

	it("replaces 250 preview reads in 13 waves with 2 embedded reads in 1", async () => {
		const { perConversation, perConversationFake, embedded, embeddedFake } =
			await listBothWays((fake) =>
				listConversationsFromSupabase(fake.admin, PAGE, 0, WS),
			);

		expect(previewReads(perConversationFake)).toHaveLength(PAGE);
		const embedReads = previewReads(embeddedFake);
		expect(embedReads).toHaveLength(2);
		for (const call of embedReads) {
			expect(call).toMatchObject({
				table: "conversations",
				referencedLimits: { messages: 1 },
				orders: ["messages.created_at desc"],
			});
			expect(call.filters).toEqual(
				expect.arrayContaining([
					`workspace_id eq ${WS}`,
					`messages.workspace_id eq ${WS}`,
				]),
			);
		}
		expect(embedReads.map((call) => call.filters)).toEqual([
			expect.arrayContaining(["id in 200"]),
			expect.arrayContaining(["id in 50"]),
		]);
		// No per-conversation messages read is left on the embedded path.
		expect(
			embeddedFake.calls.some(
				(call) =>
					call.table === "messages" &&
					call.filters.some((filter) =>
						filter.startsWith("conversation_id eq"),
					),
			),
		).toBe(false);
		// 265 → 17 calls for the whole list.
		expect(perConversation.calls - embedded.calls).toBe(PAGE - 2);
		// The 13 sequential preview batches of 20 (+ the list read and the
		// flow lookup after them) become one wave next to the other stages.
		expect(perConversation.waves).toBeGreaterThanOrEqual(15);
		expect(embedded.waves).toBeLessThanOrEqual(4);
	});

	it("falls back to the per-conversation reads when the embedded read fails", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		vi.stubEnv("INBOX_PREVIEW_EMBED", "");
		const expected = await listConversationsFromSupabase(
			seed(40).admin,
			40,
			0,
			WS,
		);
		vi.stubEnv("INBOX_PREVIEW_EMBED", "1");
		const fake = seed(40);
		const failingEmbed = {
			from(table: string) {
				const query = fake.admin.from(table);
				const select = query.select.bind(query);
				query.select = (columns: string, options?: unknown) => {
					if (!columns.includes("messages!")) return select(columns, options);
					const failed = {
						eq: () => failed,
						in: () => failed,
						order: () => failed,
						limit: () => failed,
						// biome-ignore lint/suspicious/noThenProperty: a failing PostgREST builder stand-in is awaitable.
						then: (resolve: (value: unknown) => unknown) =>
							Promise.resolve({
								data: null,
								error: {
									code: "PGRST200",
									message:
										"Could not find a relationship between 'conversations' and 'messages' in the schema cache",
								},
							}).then(resolve),
					};
					return failed;
				};
				return query;
			},
		};

		const conversations = await listConversationsFromSupabase(
			failingEmbed as never,
			40,
			0,
			WS,
		);

		expect(conversations).toEqual(expected);
		expect(previewReads(fake)).toHaveLength(40);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[0]).toContain("PGRST200");
	});

	it("falls back when the backend returns rows without the embedded messages", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		vi.stubEnv("INBOX_PREVIEW_EMBED", "");
		const expected = await listConversationsFromSupabase(
			seed(30).admin,
			30,
			0,
			WS,
		);
		vi.stubEnv("INBOX_PREVIEW_EMBED", "1");
		// No relation declared: the fake answers `messages: null`.
		const fake = seed(30, { relations: {} });

		expect(await listConversationsFromSupabase(fake.admin, 30, 0, WS)).toEqual(
			expected,
		);
	});

	it("chunks at 200 conversations and still matches the per-conversation reads", async () => {
		const { perConversation, embedded, embeddedFake } = await listBothWays(
			(fake) => listConversationsFromSupabase(fake.admin, 450, 0, WS),
			450,
		);

		expect(embedded.result).toEqual(perConversation.result);
		expect(
			previewReads(embeddedFake).map((call) =>
				call.filters.find((filter) => filter.startsWith("id in")),
			),
		).toEqual(["id in 200", "id in 200", "id in 50"]);
	});
});
