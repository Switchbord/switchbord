import { describe, expect, it, vi } from "vitest";
import { useFeatureFlag } from "./feature-flags";

describe("feature flags", () => {
	it("keeps GB-Agent draft review cards off by default", () => {
		vi.stubEnv("NEXT_PUBLIC_FLAG_INBOX_GB_AGENT_DRAFT_REVIEW_CARD", "");
		expect(useFeatureFlag("inbox.gbAgentDraftReviewCard")).toBe(false);
	});

	it("enables GB-Agent draft review cards only with an explicit public env flag", () => {
		vi.stubEnv("NEXT_PUBLIC_FLAG_INBOX_GB_AGENT_DRAFT_REVIEW_CARD", "true");
		expect(useFeatureFlag("inbox.gbAgentDraftReviewCard")).toBe(true);
		vi.stubEnv("NEXT_PUBLIC_FLAG_INBOX_GB_AGENT_DRAFT_REVIEW_CARD", "0");
		expect(useFeatureFlag("inbox.gbAgentDraftReviewCard")).toBe(false);
	});
});
