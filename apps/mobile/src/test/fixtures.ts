import type { Conversation, WorkspaceContext } from "@repo/domain";

export const runtimeWorkspaceFixture: WorkspaceContext = {
	id: "workspace-from-runtime",
	locale: "en-US",
	name: "Runtime Workspace",
	slug: "runtime-workspace",
	timezone: "UTC",
};

export const runtimeConversationFixture: Conversation = {
	id: "conversation-from-runtime",
	contact: {
		id: "contact-from-runtime",
		externalReferenceId: "external-contact",
		name: "Operator Contact",
		phoneNumber: "+15550101010",
		locale: "en-US",
		subscriberStatus: "subscribed",
		totalOrders: 0,
		lifetimeValue: 0,
		notes: [],
		tags: [],
	},
	channel: {
		id: "channel-from-runtime",
		provider: "meta_whatsapp_cloud",
		displayName: "WhatsApp",
	},
	subject: "Runtime conversation",
	assignmentStatus: "unassigned",
	status: "open",
	queue: "support",
	unreadCount: 1,
	lastMessageAt: "2026-01-01T00:00:00.000Z",
	serviceWindowClosesAt: "2026-01-02T00:00:00.000Z",
	serviceWindowState: "open",
	tags: [],
	notes: [],
	quickActions: [],
	messages: [
		{
			id: "message-from-runtime",
			direction: "inbound",
			deliveryStatus: "read",
			authorLabel: "Operator Contact",
			body: "Hello from Supabase-backed runtime data.",
			createdAt: "2026-01-01T00:00:00.000Z",
		},
	],
};
