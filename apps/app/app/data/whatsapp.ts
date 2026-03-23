import type {
	WhatsAppConversation,
	WhatsAppTemplate,
} from "@repo/design-system/components/ui/whatsapp-types";

export const conversations: WhatsAppConversation[] = [
	{
		id: "conv-1",
		contactName: "Amelia Serrano",
		phone: "+1 555-123-001",
		status: "open",
		unread: 3,
		lastMessage: "Please send the latest catalog link.",
		lastActivity: "just now",
		tags: ["VIP", "Cart"],
		messages: [
			{
				id: "msg-1",
				body: "Hi, can you send me the catalog?",
				direction: "inbound",
				status: "read",
				timestamp: "09:12",
			},
			{
				id: "msg-2",
				body: "Here is the link, please confirm the SKU.",
				direction: "outbound",
				status: "delivered",
				timestamp: "09:13",
			},
		],
	},
	{
		id: "conv-2",
		contactName: "Rey Carter",
		phone: "+1 555-123-002",
		status: "waiting",
		unread: 0,
		lastMessage: "Payment failed when I hit submit.",
		lastActivity: "5m ago",
		tags: ["Support"],
		messages: [
			{
				id: "msg-3",
				body: "I am still on the checkout screen.",
				direction: "inbound",
				status: "sent",
				timestamp: "09:05",
			},
			{
				id: "msg-4",
				body: "Trying another gateway now.",
				direction: "outbound",
				status: "sent",
				timestamp: "09:06",
			},
		],
	},
];

export const templates: WhatsAppTemplate[] = [
	{
		id: "tpl-1",
		name: "Reorder Prompt",
		language: "en-US",
		preview: "Hi {{1}}, we saved these items for you with 10% off.",
		components: ["header", "body", "button"],
		enabled: true,
	},
	{
		id: "tpl-2",
		name: "Delivery Update",
		language: "es-ES",
		preview: "Hola {{1}}, tu pedido sale hoy de nuestro almacén.",
		components: ["body"],
		enabled: true,
	},
];
