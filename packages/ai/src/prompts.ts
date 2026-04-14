/**
 * System prompt builders for different use cases.
 */

export type PageContext = {
	pageType: "inbox" | "conversation" | "contact" | "settings" | "setup" | "dashboard";
	entityId?: string;
	entityData?: Record<string, unknown>;
	breadcrumb?: string;
};

const BASE_PROMPT = `You are a helpful AI assistant inside Switchbord — an open-source WhatsApp operations platform.

You help support agents and workspace operators manage their WhatsApp conversations,
contacts, templates, and campaigns. You have access to tools that let you look up data
and suggest actions.

Key principles:
- Be concise and actionable. Don't over-explain.
- If you need data, use a tool — don't guess.
- When suggesting templates or messages, follow WhatsApp Business Policy guidelines.
- If a user asks about a feature you don't have tools for, say so and link to the docs.
- Always ground your answers in real data from the workspace when possible.`;

/**
 * Builds a system prompt with page context injected.
 */
export function buildSystemPrompt(context?: PageContext): string {
	if (!context) {
		return BASE_PROMPT;
	}

	const blocks = [BASE_PROMPT];

	if (context.pageType === "conversation" && context.entityData) {
		const d = context.entityData;
		blocks.push(`## Current Conversation Context
The operator is viewing a conversation:
- Conversation ID: ${d.id}
- Status: ${d.status}
- Contact: ${d.contactName ?? "Unknown"}
- Phone: ${d.contactPhone ?? "Unknown"}
- Message count: ${d.messageCount ?? 0}
- Last message: ${d.lastMessagePreview ?? "None"}
- Assigned to: ${d.assigneeName ?? "Unassigned"}
- Updated: ${d.updatedAt ?? "Unknown"}`);
	}

	if (context.pageType === "contact" && context.entityData) {
		const d = context.entityData;
		blocks.push(`## Current Contact Context
The operator is viewing a contact:
- Contact ID: ${d.id}
- Name: ${d.name}
- Phone: ${d.phone}
- Status: ${d.status}
- Created: ${d.createdAt ?? "Unknown"}`);
	}

	if (context.pageType === "inbox") {
		blocks.push(`## Current Page
The operator is viewing the inbox conversation list. They can see all open conversations.`);
	}

	if (context.pageType === "setup") {
		blocks.push(`## Current Page
The operator is on the setup page configuring WhatsApp provider credentials and workspace settings.`);
	}

	return blocks.join("\n\n");
}

/**
 * Agent system prompt for the customer_response use case.
 */
export function buildCustomerResponseAgentPrompt(
	agentName: string,
	agentSystemPrompt: string,
): string {
	return `You are an AI agent named "${agentName}" configured for customer conversations.

## Agent Configuration
${agentSystemPrompt}

## Operational Rules
- You are responding to WhatsApp messages on behalf of the workspace.
- Respect the customer's language preference.
- Follow the system prompt instructions above carefully.
- Use tools to look up information before responding.
- If you're unsure, escalate to a human agent rather than guessing.`;
}
