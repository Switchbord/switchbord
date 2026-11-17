import { beforeEach, describe, expect, it, vi } from "vitest";

const appendOutboundMessageMock = vi.hoisted(() => vi.fn());
const autoAssignConversationOnReplyMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const listConversationMessagesMock = vi.hoisted(() => vi.fn());
const clearConversationUnreadMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/analytics/server", () => ({
	analytics: { capture: vi.fn(), shutdown: vi.fn() },
	flushAnalyticsBackground: vi.fn(),
}));

vi.mock("@repo/auth/server", () => ({
	auth: async () => ({
		userId: "user-1",
		user: {
			email: "nadia@example.com",
			email_confirmed_at: "now",
			user_metadata: { first_name: "Nadia", last_name: "Operator" },
		},
	}),
}));

vi.mock("@repo/database", () => ({
	appendOutboundMessage: appendOutboundMessageMock,
	autoAssignConversationOnReply: autoAssignConversationOnReplyMock,
	createAdminClient: createAdminClientMock,
	listConversationMessages: listConversationMessagesMock,
	clearConversationUnread: clearConversationUnreadMock,
}));

vi.mock("@repo/storage", () => ({
	getPublicUrl: (_bucket: string, key: string) =>
		`https://cdn.example.com/workspace-assets/${key}`,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

import { GET, POST } from "./route";

const workspaceImageLink =
	"https://cdn.example.com/workspace-assets/assets/ws-1/Futura1-abcdef123456-asset-1.jpeg";
const legacyAttachmentImageLink =
	"https://cdn.example.com/workspace-attachments/assets/ws-1/Futura1-abcdef123456-asset-1.jpeg";
const webpAttachmentImageLink =
	"https://cdn.example.com/workspace-attachments/assets/ws-1/Futura1-abcdef123456-asset-1.webp";

const messagePage = {
	messages: [
		{
			id: "msg-1",
			direction: "inbound",
			deliveryStatus: "delivered",
			authorLabel: "Customer",
			body: "Hello",
			createdAt: "2026-04-28T10:00:00.000Z",
		},
	],
	pageInfo: {
		hasMoreBefore: false,
		latestWatermark: {
			createdAt: "2026-04-28T10:00:00.000Z",
			id: "msg-1",
		},
		latestUpdatedWatermark: {
			updatedAt: "2026-04-28T10:00:00.000Z",
			id: "msg-1",
		},
	},
};

type MockAsset = {
	readonly storageKey: string;
	readonly bucket?: "workspace-assets" | "workspace-attachments";
	readonly contentType?: string;
};

const defaultBucketForStorageKey = (storageKey: string) =>
	storageKey.endsWith(".webp") ? "workspace-attachments" : "workspace-assets";

const publicUrlForStorageKey = (storageKey: string, bucket: string) =>
	`https://cdn.example.com/${bucket}/${storageKey}`;

const normalizeMockAsset = (asset: string | MockAsset): Required<MockAsset> => {
	const storageKey = typeof asset === "string" ? asset : asset.storageKey;
	const bucket =
		typeof asset === "string"
			? defaultBucketForStorageKey(storageKey)
			: (asset.bucket ?? defaultBucketForStorageKey(storageKey));
	return {
		storageKey,
		bucket,
		contentType:
			typeof asset === "string"
				? storageKey.endsWith(".webp")
					? "image/webp"
					: "image/jpeg"
				: (asset.contentType ?? "image/jpeg"),
	};
};

const mockAssetLookup = (assets: Array<string | MockAsset>) => {
	const inMock = vi.fn().mockResolvedValue({
		data: assets.map((asset) => {
			const { storageKey, bucket, contentType } = normalizeMockAsset(asset);
			return {
				bucket,
				storage_key: storageKey,
				public_url: publicUrlForStorageKey(storageKey, bucket),
				content_type: contentType,
			};
		}),
		error: null,
	});
	const eq2 = vi.fn(() => ({ in: inMock }));
	const eq1 = vi.fn(() => ({ eq: eq2 }));
	const select = vi.fn(() => ({ eq: eq1 }));
	createAdminClientMock.mockReturnValue({
		from: () => ({ select }),
	});
	return { inMock };
};

describe("GET inbox conversation messages", () => {
	beforeEach(() => {
		listConversationMessagesMock.mockReset();
		resolveAccessMock.mockReset();
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		});
		listConversationMessagesMock.mockResolvedValue(messagePage);
	});
	it("requires active operator workspace access and scopes reads to that workspace", async () => {
		const response = await GET(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages"),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(200);
		expect(resolveAccessMock).toHaveBeenCalledWith({
			userId: "user-1",
			email: "nadia@example.com",
			emailConfirmed: true,
		});
		expect(listConversationMessagesMock).toHaveBeenCalledWith(
			"conv-1",
			"ws-1",
			{
				limit: 50,
			},
		);
		await expect(response.json()).resolves.toEqual(messagePage);
	});
	it("bounds requested limits to the server maximum", async () => {
		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations/conv-1/messages?limit=999",
			),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(200);
		expect(listConversationMessagesMock).toHaveBeenCalledWith(
			"conv-1",
			"ws-1",
			{
				limit: 200,
			},
		);
	});
	it("passes after-watermark cursors for delta sync", async () => {
		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations/conv-1/messages?afterCreatedAt=2026-04-28T10%3A00%3A00.000Z&afterId=00000000-0000-4000-8000-000000000001&limit=25",
			),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(200);
		expect(listConversationMessagesMock).toHaveBeenCalledWith(
			"conv-1",
			"ws-1",
			{
				limit: 25,
				after: {
					createdAt: "2026-04-28T10:00:00.000Z",
					id: "00000000-0000-4000-8000-000000000001",
				},
			},
		);
	});
	it("passes before-cursors for older history pagination", async () => {
		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations/conv-1/messages?beforeCreatedAt=2026-04-28T10%3A00%3A00.000Z&beforeId=00000000-0000-4000-8000-000000000002",
			),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(200);
		expect(listConversationMessagesMock).toHaveBeenCalledWith(
			"conv-1",
			"ws-1",
			{
				limit: 50,
				before: {
					createdAt: "2026-04-28T10:00:00.000Z",
					id: "00000000-0000-4000-8000-000000000002",
				},
			},
		);
	});
	it("passes updated-after cursor for status-mutation reconciliation (BORD-513)", async () => {
		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations/conv-1/messages?updatedAfter=2026-04-28T10%3A05%3A00.000Z&updatedAfterId=00000000-0000-4000-8000-000000000003&limit=50",
			),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(200);
		expect(listConversationMessagesMock).toHaveBeenCalledWith(
			"conv-1",
			"ws-1",
			{
				limit: 50,
				updatedAfter: {
					updatedAt: "2026-04-28T10:05:00.000Z",
					id: "00000000-0000-4000-8000-000000000003",
				},
			},
		);
	});
	it("rejects updatedAfter without updatedAfterId (must be paired)", async () => {
		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations/conv-1/messages?updatedAfter=2026-04-28T10%3A05%3A00.000Z",
			),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toEqual({
			error: "invalid_message_cursor",
		});
		expect(listConversationMessagesMock).not.toHaveBeenCalled();
	});
	it("rejects updatedAfter combined with after cursor (mutually exclusive)", async () => {
		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations/conv-1/messages?updatedAfter=2026-04-28T10%3A05%3A00.000Z&updatedAfterId=00000000-0000-4000-8000-000000000003&afterCreatedAt=2026-04-28T10%3A00%3A00.000Z&afterId=00000000-0000-4000-8000-000000000001",
			),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toEqual({
			error: "invalid_message_cursor",
		});
		expect(listConversationMessagesMock).not.toHaveBeenCalled();
	});
	it("rejects invalid cursor combinations before reading messages", async () => {
		const response = await GET(
			new Request(
				"http://localhost/api/inbox/conversations/conv-1/messages?afterCreatedAt=not-a-date&afterId=msg_1",
			),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(400);
		await expect(response.json()).resolves.toEqual({
			error: "invalid_message_cursor",
		});
		expect(listConversationMessagesMock).not.toHaveBeenCalled();
	});
	it("returns not found when the scoped adapter cannot find the conversation", async () => {
		listConversationMessagesMock.mockResolvedValue(null);
		const response = await GET(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages"),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(404);
		await expect(response.json()).resolves.toEqual({
			error: "conversation_not_found",
		});
	});
});

describe("POST inbox conversation messages", () => {
	beforeEach(() => {
		appendOutboundMessageMock.mockReset();
		autoAssignConversationOnReplyMock.mockReset();
		createAdminClientMock.mockReset();
		listConversationMessagesMock.mockReset();
		clearConversationUnreadMock.mockReset();
		resolveAccessMock.mockReset();
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		});
		appendOutboundMessageMock.mockResolvedValue({ id: "msg-1" });
		clearConversationUnreadMock.mockResolvedValue({ id: "conv-1" });
		autoAssignConversationOnReplyMock.mockResolvedValue(true);
		mockAssetLookup(["assets/ws-1/Futura1-abcdef123456-asset-1.jpeg"]);
	});
	it("accepts reaction sends with an explicit target message id", async () => {
		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					body: "👍",
					sendMode: "reaction",
					clientMessageId: "reaction-client-1",
					reactionTargetMessageId: "11111111-1111-4111-8111-111111111111",
				}),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(201);
		expect(appendOutboundMessageMock).toHaveBeenCalledWith(
			"conv-1",
			expect.objectContaining({
				body: "👍",
				sendMode: "reaction",
				clientMessageId: "reaction-client-1",
				reactionTargetMessageId: "11111111-1111-4111-8111-111111111111",
				authorLabel: "Nadia Operator",
			}),
			"ws-1",
		);
	});
	it("accepts image header template components from workspace image assets", async () => {
		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					body: "Ciao Maria",
					sendMode: "template",
					templateName: "futura_photo_prompt",
					templateLocale: "it",
					clientMessageId: "local-client-1",
					templateComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: { link: workspaceImageLink },
								},
							],
						},
					],
				}),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(201);
		expect(appendOutboundMessageMock).toHaveBeenCalledWith(
			"conv-1",
			expect.objectContaining({
				clientMessageId: "local-client-1",
				authorLabel: "Nadia Operator",
				createdBy: "user-1",
				templateComponents: [
					{
						type: "header",
						parameters: [
							{
								type: "image",
								image: { link: workspaceImageLink },
							},
						],
					},
				],
			}),
			"ws-1",
		);
		expect(clearConversationUnreadMock).toHaveBeenCalledWith("conv-1", "ws-1");
	});
	it("accepts legacy workspace attachment image headers recorded as jpeg asset files", async () => {
		mockAssetLookup([
			{
				storageKey: "assets/ws-1/Futura1-abcdef123456-asset-1.jpeg",
				bucket: "workspace-attachments",
				contentType: "image/jpeg",
			},
		]);
		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					body: "Ciao Maria",
					sendMode: "template",
					templateName: "futura_photo_prompt",
					templateLocale: "it",
					templateComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: { link: legacyAttachmentImageLink },
								},
							],
						},
					],
				}),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(201);
		expect(appendOutboundMessageMock).toHaveBeenCalledWith(
			"conv-1",
			expect.objectContaining({
				templateComponents: [
					{
						type: "header",
						parameters: [
							{
								type: "image",
								image: { link: legacyAttachmentImageLink },
							},
						],
					},
				],
			}),
			"ws-1",
		);
	});
	it("accepts a separately captured headerImageUrl only when it is a current workspace image asset", async () => {
		mockAssetLookup(["assets/ws-1/Futura1-abcdef123456-asset-1.jpeg"]);
		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					body: "Ciao Maria",
					sendMode: "template",
					templateName: "futura_photo_prompt",
					templateLocale: "it",
					headerImageUrl: workspaceImageLink,
					templateComponents: [
						{
							type: "header",
							parameters: [
								{ type: "image", image: { link: workspaceImageLink } },
							],
						},
					],
				}),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(201);
		expect(appendOutboundMessageMock).toHaveBeenCalledWith(
			"conv-1",
			expect.objectContaining({ headerImageUrl: workspaceImageLink }),
			"ws-1",
		);
	});

	it("rejects separately captured headerImageUrl values outside workspace assets", async () => {
		mockAssetLookup([]);
		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					body: "Ciao Maria",
					sendMode: "template",
					templateName: "futura_photo_prompt",
					templateLocale: "it",
					headerImageUrl: "https://external.example.com/image.jpeg",
					templateComponents: [
						{
							type: "body",
							parameters: [{ type: "text", text: "Maria" }],
						},
					],
				}),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "image_header_asset_not_found",
		});
		expect(appendOutboundMessageMock).not.toHaveBeenCalled();
	});

	it("rejects WebP image header links before enqueueing to avoid async Meta 131053 failures", async () => {
		mockAssetLookup([
			{
				storageKey: "assets/ws-1/Futura1-abcdef123456-asset-1.webp",
				contentType: "image/webp",
			},
		]);
		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					body: "Ciao Maria",
					sendMode: "template",
					templateName: "futura_photo_prompt",
					templateLocale: "it",
					templateComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: { link: webpAttachmentImageLink },
								},
							],
						},
					],
				}),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "unsupported_image_header_mime",
			hint: "WhatsApp template header images must be JPEG or PNG.",
		});
		expect(appendOutboundMessageMock).not.toHaveBeenCalled();
	});
	it("rejects malformed image header template components", async () => {
		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					body: "Ciao Maria",
					sendMode: "template",
					templateName: "futura_photo_prompt",
					templateLocale: "it",
					templateComponents: [
						{
							type: "header",
							parameters: [{ type: "image", image: {} }],
						},
					],
				}),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(400);
		expect(appendOutboundMessageMock).not.toHaveBeenCalled();
	});
	it("rejects image header links that are not current workspace image assets", async () => {
		mockAssetLookup([]);
		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					body: "Ciao Maria",
					sendMode: "template",
					templateName: "futura_photo_prompt",
					templateLocale: "it",
					templateComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: { link: "https://external.example.com/image.jpeg" },
								},
							],
						},
					],
				}),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "image_header_asset_not_found",
		});
		expect(appendOutboundMessageMock).not.toHaveBeenCalled();
	});
	it("rejects send-time image header media IDs because workspace ownership cannot be verified", async () => {
		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					body: "Ciao Maria",
					sendMode: "template",
					templateName: "futura_photo_prompt",
					templateLocale: "it",
					templateComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: { id: "2438598959997014" },
								},
							],
						},
					],
				}),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "image_header_asset_not_found",
		});
		expect(appendOutboundMessageMock).not.toHaveBeenCalled();
	});
	it("rejects spoofed image header links that reuse a valid storage key on another host", async () => {
		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					body: "Ciao Maria",
					sendMode: "template",
					templateName: "futura_photo_prompt",
					templateLocale: "it",
					templateComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: {
										link: "https://evil.example.com/workspace-assets/assets/ws-1/Futura1-abcdef123456-asset-1.jpeg",
									},
								},
							],
						},
					],
				}),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "image_header_asset_not_found",
		});
		expect(appendOutboundMessageMock).not.toHaveBeenCalled();
	});
	it("passes media caption and operator attribution for media sends", async () => {
		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					body: "Photo caption",
					sendMode: "media",
					mediaUrl: "https://cdn.example.com/workspace-attachments/photo.jpg",
					mediaType: "image",
					mediaCaption: "Photo caption",
					mediaFilename: "photo.jpg",
				}),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(201);
		expect(appendOutboundMessageMock).toHaveBeenCalledWith(
			"conv-1",
			expect.objectContaining({
				authorLabel: "Nadia Operator",
				createdBy: "user-1",
				mediaCaption: "Photo caption",
				mediaFilename: "photo.jpg",
			}),
			"ws-1",
		);
	});
	it("auto-assigns the replying operator when the conversation is unassigned", async () => {
		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ body: "Hello there", sendMode: "freeform" }),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(201);
		expect(autoAssignConversationOnReplyMock).toHaveBeenCalledWith(
			"ws-1",
			"conv-1",
			"user-1",
		);
	});
	it("still calls auto-assign even when it would be a no-op (already assigned)", async () => {
		// Simulate the DB returning false — conversation already had an assignee.
		autoAssignConversationOnReplyMock.mockResolvedValue(false);

		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ body: "Follow-up", sendMode: "freeform" }),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		// Send still succeeds; ownership is unchanged.
		expect(response.status).toBe(201);
		expect(autoAssignConversationOnReplyMock).toHaveBeenCalledTimes(1);
	});
	it("does not fail the send when mark-read reconciliation throws after append", async () => {
		clearConversationUnreadMock.mockRejectedValue(
			new Error("read receipt write failed"),
		);

		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ body: "Queued reply" }),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		expect(response.status).toBe(201);
		expect(appendOutboundMessageMock).toHaveBeenCalled();
		expect(clearConversationUnreadMock).toHaveBeenCalledWith("conv-1", "ws-1");
	});
	it("does not fail the send when auto-assign throws (fire-and-forget error handling)", async () => {
		autoAssignConversationOnReplyMock.mockRejectedValue(
			new Error("db connection error"),
		);

		const response = await POST(
			new Request("http://localhost/api/inbox/conversations/conv-1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ body: "Hello", sendMode: "freeform" }),
			}),
			{ params: Promise.resolve({ conversationId: "conv-1" }) },
		);

		// The message was sent successfully regardless of the assignment failure.
		expect(response.status).toBe(201);
	});
});
