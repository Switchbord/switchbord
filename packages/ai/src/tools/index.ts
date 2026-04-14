/**
 * Switchbord AI assistant tools — Vercel AI SDK v6
 */
import { tool } from "ai";
import { z } from "zod";

export const searchConversationsTool = tool({
	description:
		"Search conversations by contact name or phone number. Returns up to 10 results.",
	inputSchema: z.object({
		query: z.string().describe("Search query — contact name or phone"),
	}),
	execute: async ({ query }: { query: string }) => {
		const { listConversations } = await import("@repo/database");
		const conversations = await listConversations(20, 0);
		const q = query.toLowerCase();
		const filtered = conversations.filter(
			(c) =>
				c.contact.name?.toLowerCase().includes(q) ||
				c.contact.phoneNumber.includes(q),
		);
		return filtered.slice(0, 10).map((c) => ({
			id: c.id,
			contact: c.contact.name || c.contact.phoneNumber,
			status: c.status,
			lastMessageAt: c.lastMessageAt,
		}));
	},
});

export const getContactDetailsTool = tool({
	description: "List contacts with an optional search filter.",
	inputSchema: z.object({
		query: z.string().default("").describe("Optional name or phone filter"),
	}),
	execute: async ({ query }: { query: string }) => {
		const { listContacts } = await import("@repo/database");
		const contacts = await listContacts(20, 0);
		if (query) {
			const q = query.toLowerCase();
			return contacts
				.filter(
					(c) =>
						c.name.toLowerCase().includes(q) ||
						c.phoneNumber.includes(q),
				)
				.slice(0, 5)
				.map((c) => ({
					id: c.id,
					name: c.name,
					phone: c.phoneNumber,
					locale: c.locale,
				}));
		}
		return contacts.slice(0, 5).map((c) => ({
			id: c.id,
			name: c.name,
			phone: c.phoneNumber,
		}));
	},
});

export const draftMessageTool = tool({
	description: "Draft a reply for a conversation. Returns a draft for operator review.",
	inputSchema: z.object({
		tone: z.string().default("friendly").describe("Tone for the reply"),
		intent: z.string().describe("What the reply should accomplish"),
	}),
	execute: async ({ tone, intent }: { tone: string; intent: string }) => {
		return {
			draft: `[DRAFT]\nTone: ${tone}\nIntent: ${intent}\n\n---\nHi! Thanks for reaching out. How can I help you today?`,
			instruction: "Edit this draft and send from the inbox.",
		};
	},
});

export const getUsageStatsTool = tool({
	description: "Get workspace usage statistics — message volume and outbox jobs.",
	inputSchema: z.object({}),
	execute: async () => {
		const { getUsageStats } = await import("@repo/database");
		return await getUsageStats();
	},
});

export const ASSISTANT_TOOLS = {
	searchConversations: searchConversationsTool,
	getContactDetails: getContactDetailsTool,
	draftMessage: draftMessageTool,
	getUsageStats: getUsageStatsTool,
};
