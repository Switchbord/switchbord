import { describe, expect, it } from "vitest";
import {
	DEFAULT_GB_AGENT_WORKSPACE_SETTINGS,
	normalizeProactiveDraftSuppressAfterHumanReplyMinutes,
	PROACTIVE_DRAFT_SUPPRESS_AFTER_HUMAN_REPLY_DEFAULT,
	PROACTIVE_DRAFT_SUPPRESS_AFTER_HUMAN_REPLY_MAX,
} from "./gb-agent";

describe("normalizeProactiveDraftSuppressAfterHumanReplyMinutes", () => {
	it("defaults to 10 for non-numeric / non-finite input", () => {
		expect(
			normalizeProactiveDraftSuppressAfterHumanReplyMinutes(undefined),
		).toBe(PROACTIVE_DRAFT_SUPPRESS_AFTER_HUMAN_REPLY_DEFAULT);
		expect(normalizeProactiveDraftSuppressAfterHumanReplyMinutes("nope")).toBe(
			10,
		);
		expect(
			normalizeProactiveDraftSuppressAfterHumanReplyMinutes(Number.NaN),
		).toBe(10);
		expect(
			normalizeProactiveDraftSuppressAfterHumanReplyMinutes(
				Number.POSITIVE_INFINITY,
			),
		).toBe(10);
	});

	it("passes through valid values, rounding to whole minutes", () => {
		expect(normalizeProactiveDraftSuppressAfterHumanReplyMinutes(0)).toBe(0);
		expect(normalizeProactiveDraftSuppressAfterHumanReplyMinutes(10)).toBe(10);
		expect(normalizeProactiveDraftSuppressAfterHumanReplyMinutes(30)).toBe(30);
		expect(normalizeProactiveDraftSuppressAfterHumanReplyMinutes(12.4)).toBe(
			12,
		);
		expect(normalizeProactiveDraftSuppressAfterHumanReplyMinutes(12.6)).toBe(
			13,
		);
	});

	it("clamps to the [0, 1440] range", () => {
		expect(normalizeProactiveDraftSuppressAfterHumanReplyMinutes(-5)).toBe(0);
		expect(normalizeProactiveDraftSuppressAfterHumanReplyMinutes(99999)).toBe(
			PROACTIVE_DRAFT_SUPPRESS_AFTER_HUMAN_REPLY_MAX,
		);
	});

	it("ships a default of 10 in DEFAULT_GB_AGENT_WORKSPACE_SETTINGS", () => {
		expect(
			DEFAULT_GB_AGENT_WORKSPACE_SETTINGS.proactiveDraftSuppressAfterHumanReplyMinutes,
		).toBe(10);
	});
});
