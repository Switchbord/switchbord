import { describe, expect, it } from "vitest";
import type { AgentRow } from "@/app/agents/page";
import { agentToFormState } from "./agent-form-state";

const baseAgent: AgentRow = {
	id: "agent-1",
	name: "Support agent",
	description: null,
	system_prompt: "Help customers",
	model: "gpt-4o",
	temperature: 0.2,
	max_tokens: 2048,
	is_active: true,
	implementer_enabled: false,
	enabled_tools: [],
	mcp_servers: [],
	metadata: null,
	created_at: "2026-04-29T00:00:00.000Z",
	updated_at: "2026-04-29T00:00:00.000Z",
};

describe("agentToFormState", () => {
	it("normalizes nullable agent fields for the client form", () => {
		expect(agentToFormState(baseAgent)).toEqual({
			name: "Support agent",
			description: "",
			system_prompt: "Help customers",
			model: "gpt-4o",
			temperature: 0.2,
			max_tokens: 2048,
			is_active: true,
			implementer_enabled: false,
			enabled_tools: [],
			mcp_servers: [],
			metadata: {},
			response_agent: {
				runtimeKind: "internal",
				endpointUrl: "",
				healthPath: "/api/healthz",
				mode: "off",
				campaignResponderEnabled: false,
				afterHoursEnabled: false,
				draftOnly: true,
			},
		});
	});
});
