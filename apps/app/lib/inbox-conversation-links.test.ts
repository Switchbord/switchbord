import { describe, expect, it } from "vitest";
import { buildConversationHandoffPath } from "./inbox-conversation-links";

describe("buildConversationHandoffPath", () => {
	it("builds a canonical inbox URL with only the conversation id", () => {
		expect(buildConversationHandoffPath("conv-1")).toBe(
			"/inbox?conversation=conv-1",
		);
	});

	it("URL-encodes conversation ids without embedding private conversation data", () => {
		expect(buildConversationHandoffPath("conv with/slash?and=equals")).toBe(
			"/inbox?conversation=conv+with%2Fslash%3Fand%3Dequals",
		);
	});
});
