import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const getConversationByIdMock = vi.hoisted(() => vi.fn());
const listConversationEnvelopesByIdsMock = vi.hoisted(() => vi.fn());
const listConversationsMock = vi.hoisted(() => vi.fn());
const listConversationsByLabelsMock = vi.hoisted(() => vi.fn());
const listConversationsFilteredMock = vi.hoisted(() => vi.fn());
const listConversationsKeysetMock = vi.hoisted(() => vi.fn());
const markConversationReadMock = vi.hoisted(() => vi.fn());
const startConversationForContactMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@repo/database", () => ({
	getConversationById: getConversationByIdMock,
	listConversationEnvelopesByIds: listConversationEnvelopesByIdsMock,
	listConversations: listConversationsMock,
	listConversationsByLabels: listConversationsByLabelsMock,
	listConversationsFiltered: listConversationsFilteredMock,
	listConversationsKeyset: listConversationsKeysetMock,
	markConversationRead: markConversationReadMock,
	startConversationForContact: startConversationForContactMock,
}));

const activeAccess = {
	status: "active",
	workspace: { id: "ws-1" },
};
const originalGbTravioWorkspaceIds =
	process.env.GB_TRAVIO_CLIENT_CONTEXT_WORKSPACE_IDS;

const conversation = {
	id: "conv-1",
	contact: { id: "contact-1", name: "Ava Chen", phoneNumber: "+155****4567" },
	messages: [],
};

const clientContext = {
	campaignId: "campaign-1",
	campaignRecipientId: "recipient-1",
	contactId: "contact-1",
	provider: "travio",
	practices: [
		{
			travioPraticaId: "1066600",
			travioUrl: "https://new.travio.it/pratiche/detail/1066600",
		},
	],
	source: "identity_resolution",
	snapshotAt: "2026-05-16T09:00:00.000Z",
};

describe("/api/inbox/conversations", () => {
	afterEach(() => {
		if (originalGbTravioWorkspaceIds === undefined) {
			delete process.env.GB_TRAVIO_CLIENT_CONTEXT_WORKSPACE_IDS;
		} else {
			process.env.GB_TRAVIO_CLIENT_CONTEXT_WORKSPACE_IDS =
				originalGbTravioWorkspaceIds;
		}
	});

	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		getConversationByIdMock.mockReset();
		listConversationEnvelopesByIdsMock.mockReset();
		listConversationsMock.mockReset();
		listConversationsByLabelsMock.mockReset();
		listConversationsFilteredMock.mockReset();
		listConversationsKeysetMock.mockReset();
		listConversationsKeysetMock.mockResolvedValue({
			conversations: [],
			nextCursor: null,
		});
		markConversationReadMock.mockReset();
		startConversationForContactMock.mockReset();
		process.env.GB_TRAVIO_CLIENT_CONTEXT_WORKSPACE_IDS = "ws-1";
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue(activeAccess);
	});

	it("starts an inbox conversation for a selected contact", async () => {
		startConversationForContactMock.mockResolvedValue({
			mode: "created",
			conversation,
		});
		const { POST } = await import("./route");

		const response = await POST(
			new Request("http://localhost/api/inbox/conversations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ contactId: "contact-1" }),
			}),
		);

		expect(response.status).toBe(201);
		expect(resolveAccessMock).toHaveBeenCalledWith(
			expect.objectContaining({
				request: expect.any(Request),
				userId: "user-1",
			}),
		);
		expect(startConversationForContactMock).toHaveBeenCalledWith(
			"ws-1",
			"contact-1",
			undefined,
		);
		await expect(response.json()).resolves.toEqual({
			mode: "created",
			conversation,
		});
	});

	it("passes an explicit channel id when starting a conversation", async () => {
		startConversationForContactMock.mockResolvedValue({
			mode: "created",
			conversation,
		});
		const { POST } = await import("./route");

		const response = await POST(
			new Request("http://localhost/api/inbox/conversations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					contactId: "contact-1",
					channelId: "channel-2",
				}),
			}),
		);

		expect(response.status).toBe(201);
		expect(startConversationForContactMock).toHaveBeenCalledWith(
			"ws-1",
			"contact-1",
			"channel-2",
		);
	});

	it("returns 200 when a conversation already exists for the contact", async () => {
		startConversationForContactMock.mockResolvedValue({
			mode: "existing",
			conversation,
		});
		const { POST } = await import("./route");

		const response = await POST(
			new Request("http://localhost/api/inbox/conversations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ contactId: "contact-1" }),
			}),
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({ mode: "existing" });
	});

	it("passes label filters to the keyset conversation list", async () => {
		listConversationsKeysetMock.mockResolvedValue({
			conversations: [{ ...conversation, id: "labeled-conv" }],
			nextCursor: null,
		});
		const { GET } = await import("./route");

		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations?labelId=label-1&label=Follow%20up&limit=25",
			),
		);

		expect(response.status).toBe(200);
		expect(listConversationsByLabelsMock).not.toHaveBeenCalled();
		expect(listConversationsKeysetMock).toHaveBeenCalledWith("ws-1", {
			limit: 25,
			cursor: null,
			labelIds: ["label-1"],
			labelNames: ["Follow up"],
			includeArchived: false,
			archivedOnly: false,
		});
		await expect(response.json()).resolves.toMatchObject({
			conversations: [{ id: "labeled-conv" }],
			nextCursor: null,
		});
	});

	it("passes assignee filters to the keyset conversation list", async () => {
		listConversationsKeysetMock.mockResolvedValue({
			conversations: [{ ...conversation, id: "assigned-conv" }],
			nextCursor: null,
		});
		const { GET } = await import("./route");

		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations?assigneeId=operator-1&assigneeIds=operator-2,operator-3&limit=30",
			),
		);

		expect(response.status).toBe(200);
		expect(listConversationsFilteredMock).not.toHaveBeenCalled();
		expect(listConversationsKeysetMock).toHaveBeenCalledWith("ws-1", {
			limit: 30,
			cursor: null,
			assigneeIds: ["operator-1", "operator-2", "operator-3"],
			includeArchived: false,
			archivedOnly: false,
		});
		await expect(response.json()).resolves.toMatchObject({
			conversations: [{ id: "assigned-conv" }],
			nextCursor: null,
		});
	});

	it("passes a keyset cursor through to the conversation list and returns nextCursor", async () => {
		listConversationsKeysetMock.mockResolvedValue({
			conversations: [{ ...conversation, id: "paged-conv" }],
			nextCursor: { lastMessageAt: "2026-05-30T10:00:00Z", id: "paged-conv" },
		});
		const { GET } = await import("./route");

		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations?cursorLastMessageAt=2026-05-31T09:00:00Z&cursorId=conv-9&limit=40",
			),
		);

		expect(response.status).toBe(200);
		expect(listConversationsKeysetMock).toHaveBeenCalledWith("ws-1", {
			limit: 40,
			cursor: { lastMessageAt: "2026-05-31T09:00:00Z", id: "conv-9" },
			includeArchived: false,
			archivedOnly: false,
		});
		await expect(response.json()).resolves.toMatchObject({
			conversations: [{ id: "paged-conv" }],
			nextCursor: { lastMessageAt: "2026-05-30T10:00:00Z", id: "paged-conv" },
		});
	});

	it("pages the unsorted tier when the cursor carries cursorTier=unsorted", async () => {
		listConversationsKeysetMock.mockResolvedValue({
			conversations: [{ ...conversation, id: "campaign-only-conv" }],
			nextCursor: {
				lastMessageAt: "2026-05-30T10:00:00Z",
				id: "campaign-only-conv",
				tier: "unsorted",
			},
		});
		const { GET } = await import("./route");

		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations?cursorLastMessageAt=9999-12-31T23:59:59.999Z&cursorId=ffffffff-ffff-ffff-ffff-ffffffffffff&cursorTier=unsorted&limit=40",
			),
		);

		expect(response.status).toBe(200);
		expect(listConversationsKeysetMock).toHaveBeenCalledWith("ws-1", {
			limit: 40,
			cursor: {
				lastMessageAt: "9999-12-31T23:59:59.999Z",
				id: "ffffffff-ffff-ffff-ffff-ffffffffffff",
				tier: "unsorted",
			},
			includeArchived: false,
			archivedOnly: false,
		});
		await expect(response.json()).resolves.toMatchObject({
			nextCursor: { id: "campaign-only-conv", tier: "unsorted" },
		});
	});

	it("passes a main-tier cursor through with its order tag", async () => {
		listConversationsKeysetMock.mockResolvedValue({
			conversations: [],
			nextCursor: null,
		});
		const { GET } = await import("./route");

		await GET(
			new Request(
				"http://localhost/api/inbox/conversations?cursorLastMessageAt=2026-05-31T09:00:00Z&cursorId=conv-9&cursorTier=main",
			),
		);

		expect(listConversationsKeysetMock).toHaveBeenCalledWith(
			"ws-1",
			expect.objectContaining({
				cursor: {
					lastMessageAt: "2026-05-31T09:00:00Z",
					id: "conv-9",
					tier: "main",
				},
			}),
		);
	});

	it("ignores an unknown cursorTier and pages the main order", async () => {
		listConversationsKeysetMock.mockResolvedValue({
			conversations: [],
			nextCursor: null,
		});
		const { GET } = await import("./route");

		await GET(
			new Request(
				"http://localhost/api/inbox/conversations?cursorLastMessageAt=2026-05-31T09:00:00Z&cursorId=conv-9&cursorTier=other",
			),
		);

		expect(listConversationsKeysetMock).toHaveBeenCalledWith(
			"ws-1",
			expect.objectContaining({
				cursor: { lastMessageAt: "2026-05-31T09:00:00Z", id: "conv-9" },
			}),
		);
	});

	it("combines label and assignee filters in the keyset conversation list", async () => {
		listConversationsKeysetMock.mockResolvedValue({
			conversations: [{ ...conversation, id: "filtered-conv" }],
			nextCursor: null,
		});
		const { GET } = await import("./route");

		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations?labelId=label-1&assigneeId=operator-1",
			),
		);

		expect(response.status).toBe(200);
		expect(listConversationsByLabelsMock).not.toHaveBeenCalled();
		expect(listConversationsKeysetMock).toHaveBeenCalledWith("ws-1", {
			limit: 50,
			cursor: null,
			labelIds: ["label-1"],
			labelNames: [],
			assigneeIds: ["operator-1"],
			includeArchived: false,
			archivedOnly: false,
		});
	});

	it("loads requested conversation ids directly so search results outside the first page can open", async () => {
		listConversationsMock.mockResolvedValue([
			{ ...conversation, id: "recent" },
		]);
		getConversationByIdMock.mockResolvedValue({
			...conversation,
			id: "older-search-hit",
			unreadCount: 0,
			clientContext,
		});
		const { GET } = await import("./route");

		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations?ids=older-search-hit&limit=1",
			),
		);

		expect(response.status).toBe(200);
		expect(listConversationsMock).not.toHaveBeenCalled();
		expect(getConversationByIdMock).toHaveBeenCalledWith(
			"older-search-hit",
			"ws-1",
		);
		await expect(response.json()).resolves.toMatchObject({
			conversations: [{ id: "older-search-hit", clientContext }],
		});
	});

	it("strips sensitive client context from envelope-only refreshes", async () => {
		listConversationEnvelopesByIdsMock.mockResolvedValue([
			{
				...conversation,
				id: "older-search-hit",
				unreadCount: 0,
				clientContext,
				contactContextRows: [{ key: "vip", value: "yes" }],
				messages: [{ id: "preview-1" }, { id: "preview-2" }],
			},
		]);
		const { GET } = await import("./route");

		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations?ids=older-search-hit&envelopeOnly=1",
			),
		);

		expect(response.status).toBe(200);
		const payload = (await response.json()) as {
			conversations: Array<{ clientContext?: unknown; messages: unknown[] }>;
		};
		expect(payload.conversations).toHaveLength(1);
		expect(payload.conversations[0]).not.toHaveProperty("clientContext");
		expect(payload.conversations[0]).not.toHaveProperty("contactContextRows");
		expect(payload.conversations[0]?.messages).toEqual([{ id: "preview-2" }]);
	});

	it("serves envelope refreshes from one batch read, in the shape the client merges by id", async () => {
		const envelope = (id: string, unreadCount: number) => ({
			id,
			contact: {
				id: `contact-${id}`,
				name: "Synthetic Contact",
				phoneNumber: "+155****0000",
				avatarUrl: null,
			},
			channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
			status: "open",
			unreadCount,
			lastMessageAt: "2026-11-20T09:00:00.000Z",
			assignees: [],
			tags: [],
			activeFlags: [],
			robotPausedUntil: null,
			serviceWindowState: "open",
			messages: [{ id: `${id}-latest`, body: "latest" }],
		});
		listConversationEnvelopesByIdsMock.mockResolvedValue([
			envelope("conv-1", 0),
			envelope("conv-2", 4),
		]);
		const { GET } = await import("./route");

		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations?ids=conv-1,conv-2&markReadId=conv-1&envelopeOnly=1",
			),
		);

		expect(response.status).toBe(200);
		expect(listConversationEnvelopesByIdsMock).toHaveBeenCalledTimes(1);
		expect(listConversationEnvelopesByIdsMock).toHaveBeenCalledWith(
			"ws-1",
			["conv-1", "conv-2"],
			{ markReadId: "conv-1" },
		);
		expect(getConversationByIdMock).not.toHaveBeenCalled();
		expect(markConversationReadMock).not.toHaveBeenCalled();
		await expect(response.json()).resolves.toEqual({
			conversations: [envelope("conv-1", 0), envelope("conv-2", 4)],
		});
	});

	it("keeps the per-id detail hydration for ids without envelopeOnly", async () => {
		getConversationByIdMock.mockResolvedValue({
			...conversation,
			id: "conv-2",
			unreadCount: 1,
		});
		const { GET } = await import("./route");

		const response = await GET(
			new Request("http://localhost/api/inbox/conversations?ids=conv-2"),
		);

		expect(response.status).toBe(200);
		expect(listConversationEnvelopesByIdsMock).not.toHaveBeenCalled();
		expect(getConversationByIdMock).toHaveBeenCalledWith("conv-2", "ws-1");
	});

	it("loads filtered selected conversations by id so refreshes are not capped to the first page", async () => {
		getConversationByIdMock.mockResolvedValue({
			...conversation,
			id: "conv-67",
			unreadCount: 0,
			messages: Array.from({ length: 67 }, (_, index) => ({
				id: `msg-${index + 1}`,
			})),
		});
		const { GET } = await import("./route");

		const response = await GET(
			new Request("http://localhost/api/inbox/conversations?ids=conv-67"),
		);

		expect(response.status).toBe(200);
		expect(listConversationsMock).not.toHaveBeenCalled();
		expect(getConversationByIdMock).toHaveBeenCalledWith("conv-67", "ws-1");
		await expect(response.json()).resolves.toMatchObject({
			conversations: [
				{ id: "conv-67", messages: expect.arrayContaining([{ id: "msg-67" }]) },
			],
		});
	});

	it("marks filtered selected conversations read when requested", async () => {
		getConversationByIdMock.mockResolvedValue({
			...conversation,
			id: "conv-1",
			unreadCount: 5,
		});
		markConversationReadMock.mockResolvedValue({
			...conversation,
			id: "conv-1",
			unreadCount: 0,
		});
		const { GET } = await import("./route");

		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations?ids=conv-1&markReadId=conv-1",
			),
		);

		expect(response.status).toBe(200);
		expect(getConversationByIdMock).not.toHaveBeenCalled();
		expect(markConversationReadMock).toHaveBeenCalledWith("conv-1", "ws-1");
		await expect(response.json()).resolves.toMatchObject({
			conversations: [{ id: "conv-1", unreadCount: 0 }],
		});
	});

	it("only marks the explicit selected conversation read", async () => {
		getConversationByIdMock
			.mockResolvedValueOnce({ ...conversation, id: "conv-2", unreadCount: 4 })
			.mockResolvedValueOnce({ ...conversation, id: "conv-3", unreadCount: 0 });
		markConversationReadMock.mockResolvedValue({
			...conversation,
			id: "conv-1",
			unreadCount: 0,
		});
		const { GET } = await import("./route");

		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations?ids=conv-1,conv-2,conv-3&markReadId=conv-1",
			),
		);

		expect(response.status).toBe(200);
		expect(listConversationsMock).not.toHaveBeenCalled();
		expect(markConversationReadMock).toHaveBeenCalledTimes(1);
		expect(markConversationReadMock).toHaveBeenCalledWith("conv-1", "ws-1");
		expect(getConversationByIdMock).toHaveBeenCalledWith("conv-2", "ws-1");
		expect(getConversationByIdMock).toHaveBeenCalledWith("conv-3", "ws-1");
		await expect(response.json()).resolves.toMatchObject({
			conversations: [
				{ id: "conv-1", unreadCount: 0 },
				{ id: "conv-2", unreadCount: 4 },
				{ id: "conv-3", unreadCount: 0 },
			],
		});
	});

	it("omits stale filtered conversations when mark-read cannot find the row", async () => {
		getConversationByIdMock.mockResolvedValue({
			...conversation,
			id: "conv-1",
			unreadCount: 5,
		});
		markConversationReadMock.mockResolvedValue(null);
		const { GET } = await import("./route");

		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations?ids=conv-1&markReadId=conv-1",
			),
		);

		expect(response.status).toBe(200);
		expect(getConversationByIdMock).not.toHaveBeenCalled();
		expect(markConversationReadMock).toHaveBeenCalledWith("conv-1", "ws-1");
		await expect(response.json()).resolves.toEqual({ conversations: [] });
	});

	it("rejects missing contact ids", async () => {
		const { POST } = await import("./route");

		const response = await POST(
			new Request("http://localhost/api/inbox/conversations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({}),
			}),
		);

		expect(response.status).toBe(400);
		expect(startConversationForContactMock).not.toHaveBeenCalled();
	});

	it("does not allow starting conversations without workspace access", async () => {
		resolveAccessMock.mockResolvedValue({ status: "pending_access" });
		const { POST } = await import("./route");

		const response = await POST(
			new Request("http://localhost/api/inbox/conversations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ contactId: "contact-1" }),
			}),
		);

		expect(response.status).toBe(403);
		expect(startConversationForContactMock).not.toHaveBeenCalled();
	});
});
