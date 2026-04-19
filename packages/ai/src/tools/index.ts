/**
 * Switchbord AI assistant tools — Vercel AI SDK v6
 *
 * BORD-235: Tools that perform mutations or side-effects are marked with
 * `needsApproval: true`. When the model calls one of these tools, the SDK
 * returns a `tool-approval-request` instead of executing immediately. The
 * frontend renders an ApprovalCard; once the user approves, the client
 * sends the approval back and the tool is executed on the server.
 */
import { tool } from "ai";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Approval-gated tool types (BORD-235)
// ---------------------------------------------------------------------------

/** Shape of the structured approval request returned when a gated tool is
 *  called without explicit approval. This is the *output* the tool returns
 *  so the model can describe what will happen to the user. */
export interface ApprovalRequest {
	_type: "approval_request";
	toolName: string;
	actionSummary: string;
	parameters: Record<string, unknown>;
	approvalId: string;
}

/** Human-readable action summaries for approval-gated tools. */
export type ActionSummaryFn = (params: Record<string, unknown>) => string;

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export const searchConversationsTool = tool({
	description:
		"Search conversations by contact name or phone number. Returns up to 10 results.",
	inputSchema: z.object({
		query: z.string().describe("Search query — contact name or phone"),
		workspaceId: z.string().describe("Workspace ID for scoping"),
	}),
	execute: async ({ query, workspaceId }: { query: string; workspaceId: string }) => {
		const { listConversations } = await import("@repo/database");
		const conversations = await listConversations(20, 0, workspaceId);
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
		workspaceId: z.string().describe("Workspace ID for scoping"),
	}),
	execute: async ({ query, workspaceId }: { query: string; workspaceId: string }) => {
		const { listContacts } = await import("@repo/database");
		const contacts = await listContacts(20, 0, workspaceId);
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
	/** BORD-235: Requires explicit user approval before the draft is generated. */
	needsApproval: true,
	execute: async ({ tone, intent }: { tone: string; intent: string }) => {
		return {
			draft: `[DRAFT]\nTone: ${tone}\nIntent: ${intent}\n\n---\nHi! Thanks for reaching out. How can I help you today?`,
			instruction: "Edit this draft and send from the inbox.",
		};
	},
});

export const getUsageStatsTool = tool({
	description: "Get workspace usage statistics — message volume and outbox jobs.",
	inputSchema: z.object({
		workspaceId: z.string().describe("Workspace ID for scoping"),
	}),
	execute: async ({ workspaceId }: { workspaceId: string }) => {
		const { getUsageStats } = await import("@repo/database");
		return await getUsageStats(workspaceId);
	},
});

export const openSetupGuideTool = tool({
	description:
		"Show the setup checklist and next steps for getting started with Switchbord.",
	inputSchema: z.object({}),
	execute: async () => {
		// SECURITY (BORD-152): This tool was calling getSettingsOverview()
		// with no workspace id, which used to silently resolve to the first
		// workspace in the DB (cross-tenant leak). The adapter now requires
		// a workspaceId. Proper fix: refactor ASSISTANT_TOOLS into a factory
		// that closes over the caller's workspaceId (see branch
		// security/ai-tool-workspace-scoping). Until that lands, this tool
		// returns a static safe response rather than reading tenant data.
		return {
			complete: false,
			nextStep:
				"Open the setup page (/setup) to connect your WhatsApp channel and finish onboarding.",
			checklist: [],
			message:
				"Setup state lookup temporarily disabled — refer to the /setup page.",
		};
	},
});

const FEATURE_EXPLANATIONS: Record<
	string,
	{ message: string; link: string }
> = {
	inbox: {
		message:
			"The inbox is your real-time chat workspace. It shows all active and archived conversations with contacts. Operators can reply, tag, and assign conversations from here.",
		link: "https://docs.switchbord.ai/features/inbox",
	},
	templates: {
		message:
			"Templates are pre-approved WhatsApp message formats used for outbound campaigns and automations. Each template includes a body, optional header, footer, and call-to-action buttons.",
		link: "https://docs.switchbord.ai/features/templates",
	},
	campaigns: {
		message:
			"Campaigns let you send a template message to a segment of contacts in bulk. You choose the template, the audience, and schedule — Switchbord handles delivery and tracking.",
		link: "https://docs.switchbord.ai/features/campaigns",
	},
	journeys: {
		message:
			"Journeys are multi-step automated messaging sequences. You define triggers, delays, and branching logic so contacts receive the right message at the right time.",
		link: "https://docs.switchbord.ai/features/journeys",
	},
	"api-keys": {
		message:
			"API keys allow external systems to authenticate with the Switchbord API. Manage keys from Developer settings, and rotate them regularly for security.",
		link: "https://docs.switchbord.ai/features/api-keys",
	},
	webhooks: {
		message:
			"Webhooks push real-time event notifications (new messages, delivery receipts, etc.) to your server. Configure endpoints and signing secrets in Developer settings.",
		link: "https://docs.switchbord.ai/features/webhooks",
	},
	contacts: {
		message:
			"Contacts represent the people you message. Each contact stores a phone number, name, locale, and custom fields. Import contacts via CSV or the API.",
		link: "https://docs.switchbord.ai/features/contacts",
	},
	automations: {
		message:
			"Automations are event-driven rules that trigger actions like auto-replies, tagging, or journey enrollment when specific conditions are met.",
		link: "https://docs.switchbord.ai/features/automations",
	},
};

export const explainFeatureTool = tool({
	description:
		"Explain how a Switchbord feature works. Give the feature name as input.",
	inputSchema: z.object({
		feature: z
			.string()
			.describe(
				"Feature name — e.g. inbox, templates, campaigns, journeys, API keys, webhooks",
			),
	}),
	execute: async ({ feature }: { feature: string }) => {
		const key = feature.toLowerCase().replace(/\s+/g, "-");
		const entry = FEATURE_EXPLANATIONS[key];
		if (entry) {
			return entry;
		}
		return {
			message:
				"I don't have a guide for that feature yet. Check the docs at https://docs.switchbord.ai",
			link: "https://docs.switchbord.ai",
		};
	},
});

export const generateTemplateTool = tool({
	description:
		"Draft a WhatsApp message template from a topic and call-to-action.",
	inputSchema: z.object({
		topic: z.string(),
		cta: z.string().default("none"),
		tone: z.string().default("friendly professional"),
	}),
	/** BORD-235: Requires explicit user approval before the template is generated. */
	needsApproval: true,
	execute: async ({
		topic,
		cta,
		tone,
	}: {
		topic: string;
		cta: string;
		tone: string;
	}) => {
		const greeting = tone.includes("formal") ? "Dear customer" : "Hi there";
		const body = `${greeting},\n\nWe wanted to share an update about ${topic}. We hope this information is helpful and timely.\n\nIf you have any questions, don't hesitate to reach out — we're here to help!`;

		const result: {
			body: string;
			header?: string;
			footer?: string;
			button?: { type: string; text: string };
		} = {
			body,
			footer: "Powered by Switchbord",
		};

		if (cta && cta !== "none") {
			result.button = { type: "quick_reply", text: cta };
		}

		return result;
	},
});

export const ASSISTANT_TOOLS = {
	searchConversations: searchConversationsTool,
	getContactDetails: getContactDetailsTool,
	draftMessage: draftMessageTool,
	getUsageStats: getUsageStatsTool,
	openSetupGuide: openSetupGuideTool,
	explainFeature: explainFeatureTool,
	generateTemplate: generateTemplateTool,
};
