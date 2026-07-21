import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveGbAgentInboxAccess } from "./gb-agent-inbox-access";

const getGbAgentAccessDecisionMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({
	getGbAgentAccessDecision: getGbAgentAccessDecisionMock,
}));

const configuredOverview = {
	developer: {
		integrations: [
			{
				id: "gb-customer-agent",
				enabled: true,
				status: "configured",
				endpointUrl: "https://gb-agent.example.com",
			},
		],
	},
};

const unconfiguredOverview = {
	developer: {
		integrations: [
			{
				id: "gb-customer-agent",
				enabled: false,
				status: "not_configured",
				endpointUrl: null,
			},
		],
	},
};

describe("resolveGbAgentInboxAccess", () => {
	beforeEach(() => {
		getGbAgentAccessDecisionMock.mockReset();
	});

	it("fails closed without any DB call when the connector is not configured", async () => {
		const result = await resolveGbAgentInboxAccess({
			workspaceId: "ws-1",
			userId: "user-1",
			settingsOverview: unconfiguredOverview,
		});
		expect(result).toEqual({ anyAllowed: false, humanReview: false });
		expect(getGbAgentAccessDecisionMock).not.toHaveBeenCalled();
	});

	it("anyAllowed is true when any mode is allowed", async () => {
		getGbAgentAccessDecisionMock
			.mockResolvedValueOnce({ allowed: false }) // draft_reply
			.mockResolvedValueOnce({ allowed: true }) // draft_with_me
			.mockResolvedValueOnce({ allowed: false }); // human_review_preview
		const result = await resolveGbAgentInboxAccess({
			workspaceId: "ws-1",
			userId: "user-1",
			settingsOverview: configuredOverview,
		});
		expect(result).toEqual({ anyAllowed: true, humanReview: false });
		expect(getGbAgentAccessDecisionMock).toHaveBeenCalledTimes(3);
	});

	it("surfaces humanReview only when the human_review_preview mode is allowed", async () => {
		getGbAgentAccessDecisionMock
			.mockResolvedValueOnce({ allowed: false })
			.mockResolvedValueOnce({ allowed: false })
			.mockResolvedValueOnce({ allowed: true });
		const result = await resolveGbAgentInboxAccess({
			workspaceId: "ws-1",
			userId: "user-1",
			settingsOverview: configuredOverview,
		});
		expect(result).toEqual({ anyAllowed: true, humanReview: true });
	});

	it("anyAllowed is false when no mode is allowed", async () => {
		getGbAgentAccessDecisionMock.mockResolvedValue({ allowed: false });
		const result = await resolveGbAgentInboxAccess({
			workspaceId: "ws-1",
			userId: "user-1",
			settingsOverview: configuredOverview,
		});
		expect(result).toEqual({ anyAllowed: false, humanReview: false });
	});

	it("fails closed when a decision rejects", async () => {
		getGbAgentAccessDecisionMock.mockRejectedValue(new Error("db down"));
		const result = await resolveGbAgentInboxAccess({
			workspaceId: "ws-1",
			userId: "user-1",
			settingsOverview: configuredOverview,
		});
		expect(result).toEqual({ anyAllowed: false, humanReview: false });
	});
});
