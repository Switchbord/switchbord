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

describe("GET /api/v1/messages", () => {
	const conversation = mockConversation({
		id: "conv-msg-1",
		messages: [mockMessage(), mockMessage(), mockMessage()],
	});

	beforeEach(() => {
		vi.mocked(db.getConversationById).mockResolvedValue(conversation);
		vi.mocked(db.validateApiKey).mockResolvedValue(DATA_READ_KEY);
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
		vi.mocked(db.getConversationById).mockResolvedValue(null);
		const res = await getMessages(
			bearerRequest(
				"http://localhost/api/v1/messages?conversationId=bad-id",
				"good-token",
			),
		);
		expect(res.status).toBe(404);
	});

	test("returns 200 with messages and pagination", async () => {
		const res = await getMessages(
			bearerRequest(
				"http://localhost/api/v1/messages?conversationId=conv-msg-1&limit=2&offset=0",
				"good-token",
			),
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			data: unknown[];
			pagination: { limit: number; offset: number; total: number };
		};
		expect(body.data).toHaveLength(2);
		expect(body.pagination.total).toBe(3);
		expect(body.pagination.limit).toBe(2);
		expect(body.pagination.offset).toBe(0);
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
