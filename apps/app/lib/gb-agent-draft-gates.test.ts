import { describe, expect, it } from "vitest";
import { resolveGbAgentDraftGateMode } from "./gb-agent-draft-gates";

describe("resolveGbAgentDraftGateMode", () => {
	it("recognizes normalized GB-Agent connector metadata", () => {
		expect(
			resolveGbAgentDraftGateMode({
				route: "draft_reply",
				metadata: { connector: { id: "gb-customer-agent" } },
			}),
		).toBe("draft_reply");
	});

	it("recognizes raw connectorResponse-only GB-Agent metadata", () => {
		expect(
			resolveGbAgentDraftGateMode({
				route: "draft_reply",
				metadata: {
					connectorResponse: { connectorId: "gb-customer-agent" },
				},
			}),
		).toBe("draft_reply");
	});

	it("maps human_review from either route or metadata status to preview mode", () => {
		expect(
			resolveGbAgentDraftGateMode({
				route: "human_review",
				metadata: { connector: { id: "gb-customer-agent" } },
			}),
		).toBe("human_review_preview");
		expect(
			resolveGbAgentDraftGateMode({
				route: "draft_reply",
				metadata: {
					status: "human_review",
					connectorResponse: { connectorId: "gb-customer-agent" },
				},
			}),
		).toBe("human_review_preview");
	});

	it("returns null for non-GB connectors", () => {
		expect(
			resolveGbAgentDraftGateMode({
				route: "draft_reply",
				metadata: { connectorResponse: { connectorId: "other-agent" } },
			}),
		).toBeNull();
	});
});
