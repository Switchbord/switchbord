import { beforeEach, describe, expect, it, vi } from "vitest";

const buildAssistantToolsMock = vi.hoisted(() => vi.fn());
const generateTextMock = vi.hoisted(() => vi.fn());

vi.mock("../tools", () => ({
	buildAssistantTools: buildAssistantToolsMock,
}));

vi.mock("ai", () => ({
	generateText: generateTextMock,
	stepCountIs: (count: number) => ({ type: "step-count", count }),
}));

vi.mock("../providers", () => ({
	resolveModel: vi.fn(() => ({ provider: "mock-model" })),
}));

import { executeAgent } from "./executor";
import type { AgentConfig } from "./types";

const baseAgent = (overrides: Partial<AgentConfig> = {}): AgentConfig => ({
	id: "agent-1",
	name: "Responder",
	provider: "openrouter",
	model: "test-model",
	systemPrompt: "Be helpful.",
	temperature: 0,
	maxTokens: 256,
	tools: [],
	mcpServers: [],
	useCase: "customer_response",
	isActive: true,
	sendMode: "draft_only",
	...overrides,
});

describe("executeAgent responder tool boundary", () => {
	beforeEach(() => {
		buildAssistantToolsMock.mockReset();
		buildAssistantToolsMock.mockResolvedValue({
			searchConversations: { description: "search" },
			getContactDetails: { description: "contact" },
		});
		generateTextMock.mockReset();
		generateTextMock.mockResolvedValue({
			text: "Draft reply",
			usage: { inputTokens: 1, outputTokens: 1 },
			finishReason: "stop",
		});
	});

	it("does not build or expose Margaret tools for customer-response agents", async () => {
		await executeAgent({
			agent: baseAgent({
				tools: [
					{
						type: "function",
						name: "Search conversations",
						description: "Search workspace conversations",
						handler: "searchConversations",
					},
				],
			}),
			workspaceId: "workspace-1",
			conversationId: "conversation-1",
			messages: [
				{
					id: "message-1",
					role: "user",
					content: "Hello",
					createdAt: "2026-01-01T00:00:00.000Z",
				},
			],
			apiKey: "test-api-key",
		});

		expect(buildAssistantToolsMock).not.toHaveBeenCalled();
		expect(generateTextMock).toHaveBeenCalledWith(
			expect.objectContaining({ tools: {} }),
		);
	});

	it("adds casual Italian WhatsApp tone guidance to customer-response prompts", async () => {
		await executeAgent({
			agent: baseAgent({
				systemPrompt: "Rispondi per un tour operator italiano.",
			}),
			workspaceId: "workspace-1",
			conversationId: "conversation-1",
			messages: [
				{
					id: "message-1",
					role: "user",
					content: "Vorrei due idee per agosto",
					createdAt: "2026-01-01T00:00:00.000Z",
				},
			],
			apiKey: "test-api-key",
		});

		const callArgs = generateTextMock.mock.calls.at(-1)?.[0] as {
			system?: string;
		};
		expect(callArgs.system).toContain("Italian WhatsApp tone");
		expect(callArgs.system).toContain("warm, casual, concise, and natural");
		expect(callArgs.system).toContain("Prefer \"tu\"");
		expect(callArgs.system).toContain("Gentile cliente");
	});
});
