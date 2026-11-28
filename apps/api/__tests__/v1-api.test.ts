import { randomUUID } from "node:crypto";
import type {
	ApiKey,
	Contact,
	Conversation,
	Message,
	Template,
} from "@repo/domain";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { GET as getContactById } from "../app/api/v1/contacts/[contactId]/route";
import { GET as getContacts } from "../app/api/v1/contacts/route";
import { GET as getConversationById } from "../app/api/v1/conversations/[conversationId]/route";
import { GET as getConversations } from "../app/api/v1/conversations/route";
import {
	GET as getMessages,
	POST as postMessage,
} from "../app/api/v1/messages/route";
import { POST as postTemplateSend } from "../app/api/v1/template-sends/route";
import { GET as getTemplates } from "../app/api/v1/templates/route";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const nowIso = () => new Date().toISOString();

const makeRequest = (url: string, opts: RequestInit = {}): Request =>
	new Request(url, opts);

const bearerRequest = (
	url: string,
	token: string,
	opts: RequestInit = {},
): Request =>
	new Request(url, {
		...opts,
		headers: {
			...(opts.headers as Record<string, string>),
			authorization: `Bearer ${token}`,
		},
	});

// ---------------------------------------------------------------------------
// Mock fixture factories (cast via unknown to satisfy strict readonly types)
// ---------------------------------------------------------------------------

const mockContact = (overrides: Record<string, unknown> = {}): Contact =>
	({
		id: randomUUID(),
		externalReferenceId: "ext-1",
		name: "Test Contact",
		phoneNumber: "+15550001234",
		email: "test@example.com",
		locale: "en-US",
		subscriberStatus: "subscribed",
		totalOrders: 0,
		lifetimeValue: 0,
		notes: [],
		tags: [],
		...overrides,
	}) as unknown as Contact;

const mockMessage = (overrides: Record<string, unknown> = {}): Message =>
	({
		id: randomUUID(),
		direction: "outbound",
		deliveryStatus: "sent",
		sendMode: "freeform",
		authorLabel: "Agent",
		body: "Hello world",
		createdAt: nowIso(),
		...overrides,
	}) as unknown as Message;

const mockConversation = (
	overrides: Record<string, unknown> = {},
): Conversation =>
	({
		id: randomUUID(),
		contact: mockContact(),
		subject: "Support chat",
		assignmentStatus: "unassigned",
		status: "open",
		queue: "default",
		unreadCount: 0,
		lastMessageAt: nowIso(),
		serviceWindowClosesAt: nowIso(),
		serviceWindowState: "open",
		tags: [],
		notes: [],
		quickActions: [],
		messages: [mockMessage()],
		...overrides,
	}) as unknown as Conversation;

const mockTemplate = (overrides: Record<string, unknown> = {}): Template =>
	({
		id: randomUUID(),
		name: "hello_world",
		category: "UTILITY",
		locale: "en_US",
		status: "approved",
		variables: [],
		preview: "Hello world!",
		lastSyncedAt: nowIso(),
		...overrides,
	}) as unknown as Template;

const DATA_READ_KEY: ApiKey = {
	id: "key-read-1",
	keyPrefix: "brd_",
	workspaceId: "ws-test",
	name: "Test Read Key",
	scope: "data_read",
	createdBy: "user-1",
	createdAt: nowIso(),
};

const DATA_WRITE_KEY: ApiKey = {
	...DATA_READ_KEY,
	id: "key-write-1",
	scope: "data_write",
	name: "Test Write Key",
};

const MANAGEMENT_KEY: ApiKey = {
	...DATA_READ_KEY,
	id: "key-mgmt-1",
	scope: "management",
	name: "Test Management Key",
};

// ---------------------------------------------------------------------------
// Per-test mock overrides — import the mocked db module
// ---------------------------------------------------------------------------

const db = await import("@repo/database");

// ---------------------------------------------------------------------------
// Tests — GET /api/v1/contacts
// ---------------------------------------------------------------------------

describe("GET /api/v1/contacts", () => {
	beforeEach(() => {
		vi.mocked(db.listContacts).mockResolvedValue([
			mockContact(),
			mockContact(),
		]);
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_READ_KEY);
	});

	test("returns 401 when no authorization header", async () => {
		const res = await getContacts(
			makeRequest("http://localhost/api/v1/contacts"),
		);
		expect(res.status).toBe(401);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("missing_authorization");
	});

	test("returns 403 when key has wrong scope (management)", async () => {
		vi.mocked(db.validateApiKey).mockResolvedValue(MANAGEMENT_KEY);
		const res = await getContacts(
			bearerRequest("http://localhost/api/v1/contacts", "mgmt-token"),
		);
		expect(res.status).toBe(403);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("invalid_or_insufficient_key");
	});

	test("returns 403 when validateApiKey returns null", async () => {
		vi.mocked(db.validateApiKey).mockResolvedValue(null);
		const res = await getContacts(
			bearerRequest("http://localhost/api/v1/contacts", "bad-token"),
		);
		expect(res.status).toBe(403);
	});

	test("returns 200 with data and pagination for valid key", async () => {
		const res = await getContacts(
			bearerRequest(
				"http://localhost/api/v1/contacts?limit=10&offset=0",
				"good-token",
			),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			data: unknown[];
			pagination: { limit: number; offset: number };
		};
		expect(Array.isArray(body.data)).toBe(true);
		expect(body.data).toHaveLength(2);
		expect(body.pagination.limit).toBe(10);
		expect(body.pagination.offset).toBe(0);
	});

	test("clamps limit to 200 max", async () => {
		const res = await getContacts(
			bearerRequest(
				"http://localhost/api/v1/contacts?limit=9999",
				"good-token",
			),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { pagination: { limit: number } };
		expect(body.pagination.limit).toBe(200);
	});
});

// ---------------------------------------------------------------------------
// Tests — GET /api/v1/contacts/[contactId]
// ---------------------------------------------------------------------------

describe("GET /api/v1/contacts/[contactId]", () => {
	const contact = mockContact({ id: "contact-abc" });

	beforeEach(() => {
		vi.mocked(db.listContacts).mockResolvedValue([contact]);
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_READ_KEY);
	});

	test("returns 401 with no auth", async () => {
		const res = await getContactById(
			makeRequest("http://localhost/api/v1/contacts/contact-abc"),
			{ params: Promise.resolve({ contactId: "contact-abc" }) },
		);
		expect(res.status).toBe(401);
	});

	test("returns 404 when contact not found", async () => {
		vi.mocked(db.listContacts).mockResolvedValue([]);
		const res = await getContactById(
			bearerRequest("http://localhost/api/v1/contacts/missing", "good-token"),
			{ params: Promise.resolve({ contactId: "missing" }) },
		);
		expect(res.status).toBe(404);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("contact_not_found");
	});

	test("returns 200 with contact data when found", async () => {
		const res = await getContactById(
			bearerRequest(
				"http://localhost/api/v1/contacts/contact-abc",
				"good-token",
			),
			{ params: Promise.resolve({ contactId: "contact-abc" }) },
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { data: { id: string } };
		expect(body.data.id).toBe("contact-abc");
	});
});

// ---------------------------------------------------------------------------
// Tests — GET /api/v1/conversations
// ---------------------------------------------------------------------------

describe("GET /api/v1/conversations", () => {
	beforeEach(() => {
		vi.mocked(db.listConversations).mockResolvedValue([
			mockConversation(),
			mockConversation(),
		]);
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_READ_KEY);
	});

	test("returns 401 with no auth", async () => {
		const res = await getConversations(
			makeRequest("http://localhost/api/v1/conversations"),
		);
		expect(res.status).toBe(401);
	});

	test("returns 403 for data_write key on GET", async () => {
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_WRITE_KEY);
		const res = await getConversations(
			bearerRequest("http://localhost/api/v1/conversations", "write-token"),
		);
		expect(res.status).toBe(403);
	});

	test("returns 200 with data and pagination", async () => {
		const res = await getConversations(
			bearerRequest(
				"http://localhost/api/v1/conversations?limit=5&offset=10",
				"good-token",
			),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			data: unknown[];
			pagination: { limit: number; offset: number };
		};
		expect(Array.isArray(body.data)).toBe(true);
		expect(body.pagination.limit).toBe(5);
		expect(body.pagination.offset).toBe(10);
	});
});

// ---------------------------------------------------------------------------
// Tests — GET /api/v1/conversations/[conversationId]
// ---------------------------------------------------------------------------

describe("GET /api/v1/conversations/[conversationId]", () => {
	const conversation = mockConversation({ id: "conv-xyz" });

	beforeEach(() => {
		vi.mocked(db.getConversationById).mockResolvedValue(conversation);
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_READ_KEY);
	});

	test("returns 401 with no auth", async () => {
		const res = await getConversationById(
			makeRequest("http://localhost/api/v1/conversations/conv-xyz"),
			{ params: Promise.resolve({ conversationId: "conv-xyz" }) },
		);
		expect(res.status).toBe(401);
	});

	test("returns 404 when conversation not found", async () => {
		vi.mocked(db.getConversationById).mockResolvedValue(null);
		const res = await getConversationById(
			bearerRequest(
				"http://localhost/api/v1/conversations/missing",
				"good-token",
			),
			{ params: Promise.resolve({ conversationId: "missing" }) },
		);
		expect(res.status).toBe(404);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("conversation_not_found");
	});

	test("returns 200 with conversation data", async () => {
		const res = await getConversationById(
			bearerRequest(
				"http://localhost/api/v1/conversations/conv-xyz",
				"good-token",
			),
			{ params: Promise.resolve({ conversationId: "conv-xyz" }) },
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { data: { id: string } };
		expect(body.data.id).toBe("conv-xyz");
	});
});

// ---------------------------------------------------------------------------
// Tests — GET /api/v1/messages
// ---------------------------------------------------------------------------

// The real adapter (listConversationMessagesByOffsetFromSupabase) runs against
// a small PostgREST stand-in that, like the hosted API, returns at most
// max_rows (supabase/config.toml) rows per read. Synthetic ids only.
const MAX_ROWS = 1000;
const MSG_WS = DATA_READ_KEY.workspaceId;
const MSG_CONV = "conv-msg-1";

type FakeRow = Record<string, unknown>;
type FakeCall = {
	readonly table: string;
	readonly columns: string;
	readonly head: boolean;
	readonly count?: string;
	readonly filters: ReadonlyArray<readonly [string, unknown]>;
	readonly orders: ReadonlyArray<readonly [string, boolean]>;
	readonly range?: readonly [number, number];
};

const createThreadFake = (tables: Record<string, FakeRow[]>) => {
	const calls: FakeCall[] = [];
	const from = (table: string) => {
		const filters: Array<readonly [string, unknown]> = [];
		const orders: Array<readonly [string, boolean]> = [];
		let columns = "*";
		let count: string | undefined;
		let head = false;
		let range: readonly [number, number] | undefined;
		const run = () => {
			calls.push({ table, columns, head, count, filters, orders, range });
			const matching = (tables[table] ?? []).filter((row) =>
				filters.every(([column, value]) => row[column] === value),
			);
			let rows = [...matching].sort((left, right) => {
				for (const [column, ascending] of orders) {
					const a = String(left[column]);
					const b = String(right[column]);
					if (a !== b) return (a < b ? -1 : 1) * (ascending ? 1 : -1);
				}
				return 0;
			});
			if (range) rows = rows.slice(range[0], range[1] + 1);
			rows = rows.slice(0, MAX_ROWS);
			return {
				data: head ? null : rows,
				error: null,
				count: count ? matching.length : null,
			};
		};
		const query = {
			select: (
				selected: string,
				options?: { count?: string; head?: boolean },
			) => {
				columns = selected;
				count = options?.count;
				head = options?.head === true;
				return query;
			},
			eq: (column: string, value: unknown) => {
				filters.push([column, value]);
				return query;
			},
			order: (column: string, options?: { ascending?: boolean }) => {
				orders.push([column, options?.ascending ?? true]);
				return query;
			},
			range: (fromIndex: number, toIndex: number) => {
				range = [fromIndex, toIndex];
				return query;
			},
			maybeSingle: async () => {
				const result = run();
				return { data: result.data?.[0] ?? null, error: null };
			},
			// biome-ignore lint/suspicious/noThenProperty: awaitable like the PostgREST builder.
			then: (
				resolve: (value: ReturnType<typeof run>) => unknown,
				reject?: (reason: unknown) => unknown,
			) => Promise.resolve().then(run).then(resolve, reject),
		};
		return query;
	};
	return { admin: { from } as never, calls };
};

// Every three messages share a created_at, so pages rely on the id tiebreak.
const threadRows = (
	count: number,
	workspaceId = MSG_WS,
	conversationId = MSG_CONV,
) =>
	Array.from({ length: count }, (_, index) => ({
		id: `msg-${String(index).padStart(5, "0")}`,
		workspace_id: workspaceId,
		conversation_id: conversationId,
		channel_id: "channel-1",
		contact_id: "contact-1",
		direction: index % 2 === 0 ? "inbound" : "outbound",
		status: "delivered",
		send_mode: "freeform",
		author_label: index % 2 === 0 ? "Customer" : "Agent",
		body: `message ${index}`,
		created_at: new Date(
			Date.UTC(2026, 10, 1) + Math.floor(index / 3) * 1000,
		).toISOString(),
		updated_at: "2026-11-02T00:00:00.000Z",
		provider_message_id: `wamid.synthetic-${index}`,
		template_name: null,
		error_code: null,
		client_message_id: null,
		payload: {},
	}));

const conversationsAdapter = await vi.importActual<
	typeof import("@repo/database/src/adapters/conversations")
>("@repo/database/src/adapters/conversations");

describe("GET /api/v1/messages", () => {
	let fake: ReturnType<typeof createThreadFake>;
	const seedThread = (messages: FakeRow[]) => {
		fake = createThreadFake({
			conversations: [
				{ id: MSG_CONV, workspace_id: MSG_WS },
				{ id: "conv-other-ws", workspace_id: "ws-other" },
			],
			messages,
		});
	};
	const list = (query: string) =>
		getMessages(
			bearerRequest(`http://localhost/api/v1/messages?${query}`, "good-token"),
		);
	type Body = {
		data: Array<{ id: string; body: string; createdAt: string }>;
		pagination: { limit: number; offset: number; total: number };
	};

	beforeEach(() => {
		seedThread(threadRows(3));
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_READ_KEY);
		vi.mocked(db.listConversationMessagesByOffset).mockImplementation(
			(conversationId, workspaceId, options) =>
				conversationsAdapter.listConversationMessagesByOffsetFromSupabase(
					fake.admin,
					{ conversationId, workspaceId, ...options },
				),
		);
	});

	test("returns 401 with no auth", async () => {
		const res = await getMessages(
			makeRequest("http://localhost/api/v1/messages?conversationId=conv-msg-1"),
		);
		expect(res.status).toBe(401);
	});

	test("returns 400 when conversationId is missing", async () => {
		const res = await getMessages(
			bearerRequest("http://localhost/api/v1/messages", "good-token"),
		);
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("conversationId_required");
	});

	test("returns 404 when conversation not found", async () => {
		const res = await list("conversationId=bad-id");
		expect(res.status).toBe(404);
		expect(await res.json()).toEqual({ error: "conversation_not_found" });
	});

	test("returns 404 for another workspace's conversation, without reading its messages", async () => {
		seedThread(threadRows(3, "ws-other", "conv-other-ws"));
		const res = await list("conversationId=conv-other-ws");
		expect(res.status).toBe(404);
		expect(fake.calls.map((call) => call.table)).toEqual(["conversations"]);
	});

	test("returns 200 with messages and pagination", async () => {
		const res = await list("conversationId=conv-msg-1&limit=2&offset=0");
		expect(res.status).toBe(200);
		const body = (await res.json()) as Body;
		expect(body.data).toHaveLength(2);
		expect(body.pagination.total).toBe(3);
		expect(body.pagination.limit).toBe(2);
		expect(body.pagination.offset).toBe(0);
	});

	test("maps rows exactly like the conversation thread (mapMessageRow)", async () => {
		const res = await list("conversationId=conv-msg-1&limit=3");
		const body = (await res.json()) as Body;
		expect(body.data).toEqual(
			JSON.parse(
				JSON.stringify(
					threadRows(3).map((row) =>
						conversationsAdapter.mapMessageRow(row as never),
					),
				),
			),
		);
	});

	describe("a conversation with more than 1000 messages", () => {
		const allIds = threadRows(1500).map((row) => row.id);

		beforeEach(() => {
			seedThread(threadRows(1500));
		});

		test("total is the exact message count, not the 1000-row read cap", async () => {
			const res = await list("conversationId=conv-msg-1");
			const body = (await res.json()) as Body;
			expect(body.pagination).toEqual({ limit: 50, offset: 0, total: 1500 });
			expect(body.data.map((message) => message.id)).toEqual(
				allIds.slice(0, 50),
			);
		});

		test("messages past the 1000th are reachable, oldest first", async () => {
			const res = await list("conversationId=conv-msg-1&limit=100&offset=1450");
			const body = (await res.json()) as Body;
			expect(body.pagination).toEqual({
				limit: 100,
				offset: 1450,
				total: 1500,
			});
			expect(body.data).toHaveLength(50);
			expect(body.data[0]).toMatchObject({
				id: "msg-01450",
				body: "message 1450",
			});
			expect(body.data.at(-1)).toMatchObject({ id: "msg-01499" });
		});

		test("pages of 200 walk the whole thread with no gap or duplicate", async () => {
			const ids: string[] = [];
			for (let offset = 0; offset < 1500; offset += 200) {
				const res = await list(
					`conversationId=conv-msg-1&limit=200&offset=${offset}`,
				);
				const body = (await res.json()) as Body;
				expect(body.pagination.total).toBe(1500);
				ids.push(...body.data.map((message) => message.id));
			}
			expect(ids).toEqual(allIds);
		});

		test("an offset past the end returns no messages and the same total", async () => {
			const res = await list("conversationId=conv-msg-1&limit=50&offset=2000");
			expect(res.status).toBe(200);
			const body = (await res.json()) as Body;
			expect(body.data).toEqual([]);
			expect(body.pagination.total).toBe(1500);
		});

		test("reads one page and a head count, never the whole thread", async () => {
			await list("conversationId=conv-msg-1&limit=100&offset=1200");
			expect(fake.calls).toEqual([
				expect.objectContaining({ table: "conversations", columns: "id" }),
				expect.objectContaining({
					table: "messages",
					head: false,
					orders: [
						["created_at", true],
						["id", true],
					],
					range: [1200, 1299],
				}),
				expect.objectContaining({
					table: "messages",
					columns: "id",
					head: true,
					count: "exact",
					filters: [
						["workspace_id", MSG_WS],
						["conversation_id", MSG_CONV],
					],
				}),
			]);
		});
	});
});

// ---------------------------------------------------------------------------
// Tests — POST /api/v1/messages
// ---------------------------------------------------------------------------

describe("POST /api/v1/messages", () => {
	const sentMessage = mockMessage({ id: "msg-new-1" });

	beforeEach(() => {
		vi.mocked(db.appendOutboundMessage).mockResolvedValue(sentMessage);
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_WRITE_KEY);
	});

	test("returns 401 with no auth", async () => {
		const res = await postMessage(
			makeRequest("http://localhost/api/v1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ conversationId: "conv-1", text: "hi" }),
			}),
		);
		expect(res.status).toBe(401);
	});

	test("returns 403 for data_read key on POST", async () => {
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_READ_KEY);
		const res = await postMessage(
			bearerRequest("http://localhost/api/v1/messages", "read-token", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ conversationId: "conv-1", text: "hi" }),
			}),
		);
		expect(res.status).toBe(403);
	});

	test("returns 400 for invalid request body (missing conversationId)", async () => {
		const res = await postMessage(
			bearerRequest("http://localhost/api/v1/messages", "write-token", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ text: "no conversationId here" }),
			}),
		);
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("invalid_request");
	});

	test("returns 400 when neither text nor templateName is provided", async () => {
		const res = await postMessage(
			bearerRequest("http://localhost/api/v1/messages", "write-token", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ conversationId: "conv-1" }),
			}),
		);
		expect(res.status).toBe(400);
		const body = (await res.json()) as { error: string };
		expect(body.error).toBe("text_or_templateName_required");
	});

	test("returns 404 when conversation not found", async () => {
		vi.mocked(db.appendOutboundMessage).mockResolvedValue(null);
		const res = await postMessage(
			bearerRequest("http://localhost/api/v1/messages", "write-token", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					conversationId: "bad-conv",
					text: "hello",
				}),
			}),
		);
		expect(res.status).toBe(404);
	});

	test("returns 201 with message data on success", async () => {
		const res = await postMessage(
			bearerRequest("http://localhost/api/v1/messages", "write-token", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					conversationId: "conv-1",
					text: "Hello!",
				}),
			}),
		);
		expect(res.status).toBe(201);
		const body = (await res.json()) as { data: { id: string } };
		expect(body.data.id).toBe("msg-new-1");
	});

	test("sends via template when templateName provided", async () => {
		const res = await postMessage(
			bearerRequest("http://localhost/api/v1/messages", "write-token", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					conversationId: "conv-1",
					templateName: "hello_world",
					sendMode: "template",
				}),
			}),
		);
		expect(res.status).toBe(201);
		expect(db.appendOutboundMessage).toHaveBeenCalledWith(
			"conv-1",
			expect.objectContaining({
				templateName: "hello_world",
				sendMode: "template",
			}),
			"ws-test",
		);
	});
});

// ---------------------------------------------------------------------------
// Tests — POST /api/v1/template-sends
// ---------------------------------------------------------------------------

describe("POST /api/v1/template-sends", () => {
	beforeEach(() => {
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_WRITE_KEY);
		vi.mocked(db.sendTransactionalTemplate).mockResolvedValue({
			contactId: "contact-template-send",
			conversationId: "conversation-template-send",
			messageId: "message-template-send",
			clientMessageId: "idempotency-1",
			status: "queued",
			reused: false,
			idempotent: true,
		});
	});

	test("returns 401 with no auth", async () => {
		const res = await postTemplateSend(
			makeRequest("http://localhost/api/v1/template-sends", {
				method: "POST",
				body: JSON.stringify({}),
			}),
		);
		expect(res.status).toBe(401);
	});

	test("returns 403 for non-data_write key", async () => {
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_READ_KEY);
		const res = await postTemplateSend(
			bearerRequest("http://localhost/api/v1/template-sends", "read-token", {
				method: "POST",
				body: JSON.stringify({}),
			}),
		);
		expect(res.status).toBe(403);
	});

	test("validates payload before enqueue", async () => {
		const res = await postTemplateSend(
			bearerRequest("http://localhost/api/v1/template-sends", "write-token", {
				method: "POST",
				body: JSON.stringify({
					templateName: "invoice_ready",
					recipient: { phoneE164: "+15551234567" },
					variables: {
						header: {
							document: {
								link: "http://cdn.example.com/invoice.pdf",
								filename: "invoice.pdf",
							},
						},
					},
				}),
			}),
		);

		expect(res.status).toBe(400);
		expect(db.sendTransactionalTemplate).not.toHaveBeenCalled();
	});

	test("queues a utility transactional template send with header idempotency key", async () => {
		const res = await postTemplateSend(
			bearerRequest("http://localhost/api/v1/template-sends", "write-token", {
				method: "POST",
				headers: { "idempotency-key": "idempotency-1" },
				body: JSON.stringify({
					templateName: "invoice_ready",
					templateLocale: "en_US",
					recipient: {
						phoneE164: "+15551234567",
						externalId: "customer-1",
					},
					variables: {
						body: ["Ada", "INV-123"],
						buttons: { url: [{ index: 0, suffix: "pay/INV-123" }] },
						header: {
							document: {
								link: "https://cdn.example.com/invoice.pdf",
								filename: "invoice.pdf",
							},
						},
					},
				}),
			}),
		);

		expect(res.status).toBe(201);
		expect(db.sendTransactionalTemplate).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-test",
				templateName: "invoice_ready",
				templateLocale: "en_US",
				idempotencyKey: "idempotency-1",
				apiKeyId: "key-write-1",
			}),
		);
	});

	test("returns 200 when idempotent send reuses an existing message", async () => {
		vi.mocked(db.sendTransactionalTemplate).mockResolvedValue({
			contactId: "contact-template-send",
			conversationId: "conversation-template-send",
			messageId: "message-template-send",
			clientMessageId: "idempotency-1",
			status: "queued",
			reused: true,
			idempotent: true,
		});
		const res = await postTemplateSend(
			bearerRequest("http://localhost/api/v1/template-sends", "write-token", {
				method: "POST",
				body: JSON.stringify({
					templateName: "invoice_ready",
					recipient: { phoneE164: "+15551234567" },
					idempotencyKey: "idempotency-1",
				}),
			}),
		);
		expect(res.status).toBe(200);
	});
});

// ---------------------------------------------------------------------------
// Tests — GET /api/v1/templates
// ---------------------------------------------------------------------------

describe("GET /api/v1/templates", () => {
	beforeEach(() => {
		vi.mocked(db.listTemplates).mockResolvedValue([
			mockTemplate(),
			mockTemplate({ name: "promo_one" }),
		]);
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_READ_KEY);
	});

	test("returns 401 with no auth", async () => {
		const res = await getTemplates(
			makeRequest("http://localhost/api/v1/templates"),
		);
		expect(res.status).toBe(401);
	});

	test("returns 403 for data_write key", async () => {
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_WRITE_KEY);
		const res = await getTemplates(
			bearerRequest("http://localhost/api/v1/templates", "write-token"),
		);
		expect(res.status).toBe(403);
	});

	test("returns 200 with data and pagination for valid key", async () => {
		const res = await getTemplates(
			bearerRequest(
				"http://localhost/api/v1/templates?limit=20&offset=0",
				"good-token",
			),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			data: unknown[];
			pagination: { limit: number; offset: number };
		};
		expect(Array.isArray(body.data)).toBe(true);
		expect(body.data).toHaveLength(2);
		expect(body.pagination.limit).toBe(20);
		expect(body.pagination.offset).toBe(0);
	});
});
