import { describe, expect, it } from "vitest";
import {
	DEFAULT_RESPONSE_AGENT_SETTINGS,
	normalizeResponseAgentSettings,
	responseAgentSettingsFromAgent,
	withResponseAgentSettings,
} from "./response-agent-activation";

describe("response agent activation settings", () => {
	it("defaults to off, internal, and draft-only", () => {
		expect(normalizeResponseAgentSettings(undefined)).toEqual(
			DEFAULT_RESPONSE_AGENT_SETTINGS,
		);
	});

	it("normalizes external gb-agent endpoint configuration", () => {
		expect(
			normalizeResponseAgentSettings({
				runtimeKind: "external_gb_agent",
				endpointUrl: " https://gb-customer-agent.example ",
				healthPath: "api/readyz",
				mode: "campaign_replies",
			}),
		).toMatchObject({
			runtimeKind: "external_gb_agent",
			endpointUrl: "https://gb-customer-agent.example",
			healthPath: "/api/readyz",
			mode: "campaign_replies",
			campaignResponderEnabled: true,
			draftOnly: true,
		});
	});

	it("reads settings from agent metadata and preserves unrelated metadata", () => {
		const payload = withResponseAgentSettings(
			{ name: "Support", metadata: { existing: true } },
			{
				...DEFAULT_RESPONSE_AGENT_SETTINGS,
				runtimeKind: "external_gb_agent",
				endpointUrl: "https://gb-customer-agent.example",
				mode: "after_hours",
				afterHoursEnabled: true,
			},
		);

		expect(payload.metadata.existing).toBe(true);
		expect(
			responseAgentSettingsFromAgent({ metadata: payload.metadata }),
		).toMatchObject({
			runtimeKind: "external_gb_agent",
			endpointUrl: "https://gb-customer-agent.example",
			mode: "after_hours",
			afterHoursEnabled: true,
			draftOnly: true,
		});
	});
});
