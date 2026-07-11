import { describe, expect, it } from "vitest";
import {
	DEFAULT_GB_AGENT_WORKSPACE_SETTINGS,
	normalizeProactiveDraftGenerationMaxRetries,
	normalizeProactiveDraftGenerationTimeoutSeconds,
	normalizeProactiveDraftSuppressAfterHumanReplyMinutes,
	PROACTIVE_DRAFT_GENERATION_MAX_RETRIES_DEFAULT,
	PROACTIVE_DRAFT_GENERATION_MAX_RETRIES_MAX,
	PROACTIVE_DRAFT_GENERATION_MAX_RETRIES_MIN,
	PROACTIVE_DRAFT_GENERATION_TIMEOUT_DEFAULT_SECONDS,
	PROACTIVE_DRAFT_GENERATION_TIMEOUT_MAX_SECONDS,
	PROACTIVE_DRAFT_GENERATION_TIMEOUT_MIN_SECONDS,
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

	// ── BORD-922: per-call GBCA generation timeout + outbox retry cap ────────────

	describe("normalizeProactiveDraftGenerationTimeoutSeconds", () => {
		it("defaults to 300 for non-numeric / non-finite input", () => {
			expect(normalizeProactiveDraftGenerationTimeoutSeconds(undefined)).toBe(
				PROACTIVE_DRAFT_GENERATION_TIMEOUT_DEFAULT_SECONDS,
			);
			expect(normalizeProactiveDraftGenerationTimeoutSeconds("nope")).toBe(300);
			expect(normalizeProactiveDraftGenerationTimeoutSeconds(Number.NaN)).toBe(
				300,
			);
			expect(
				normalizeProactiveDraftGenerationTimeoutSeconds(
					Number.POSITIVE_INFINITY,
				),
			).toBe(300);
		});

		it("clamps below 30 to the floor (avoids premature AbortController)", () => {
			expect(normalizeProactiveDraftGenerationTimeoutSeconds(0)).toBe(
				PROACTIVE_DRAFT_GENERATION_TIMEOUT_MIN_SECONDS,
			);
			expect(normalizeProactiveDraftGenerationTimeoutSeconds(1)).toBe(30);
			expect(normalizeProactiveDraftGenerationTimeoutSeconds(29)).toBe(30);
		});

		it("clamps above 600 to the ceiling (keeps a single attempt well below the outbox watchdog)", () => {
			expect(normalizeProactiveDraftGenerationTimeoutSeconds(601)).toBe(
				PROACTIVE_DRAFT_GENERATION_TIMEOUT_MAX_SECONDS,
			);
			expect(normalizeProactiveDraftGenerationTimeoutSeconds(99999)).toBe(600);
		});

		it("passes through values in [30, 600], rounding to whole seconds", () => {
			expect(normalizeProactiveDraftGenerationTimeoutSeconds(30)).toBe(30);
			expect(normalizeProactiveDraftGenerationTimeoutSeconds(300)).toBe(300);
			expect(normalizeProactiveDraftGenerationTimeoutSeconds(600)).toBe(600);
			expect(normalizeProactiveDraftGenerationTimeoutSeconds(120.6)).toBe(121);
		});

		it("ships a default of 300 in DEFAULT_GB_AGENT_WORKSPACE_SETTINGS", () => {
			expect(
				DEFAULT_GB_AGENT_WORKSPACE_SETTINGS.proactiveDraftGenerationTimeoutSeconds,
			).toBe(300);
		});
	});

	describe("normalizeProactiveDraftGenerationMaxRetries", () => {
		it("defaults to 3 for non-numeric / non-finite input", () => {
			expect(normalizeProactiveDraftGenerationMaxRetries(undefined)).toBe(
				PROACTIVE_DRAFT_GENERATION_MAX_RETRIES_DEFAULT,
			);
			expect(normalizeProactiveDraftGenerationMaxRetries("nope")).toBe(3);
			expect(normalizeProactiveDraftGenerationMaxRetries(Number.NaN)).toBe(3);
		});

		it("clamps below 0 to the floor", () => {
			expect(normalizeProactiveDraftGenerationMaxRetries(-1)).toBe(
				PROACTIVE_DRAFT_GENERATION_MAX_RETRIES_MIN,
			);
			expect(normalizeProactiveDraftGenerationMaxRetries(-99)).toBe(0);
		});

		it("clamps above 6 to the ceiling", () => {
			expect(normalizeProactiveDraftGenerationMaxRetries(7)).toBe(
				PROACTIVE_DRAFT_GENERATION_MAX_RETRIES_MAX,
			);
			expect(normalizeProactiveDraftGenerationMaxRetries(9999)).toBe(6);
		});

		it("passes through values in [0, 6], rounding to whole numbers", () => {
			expect(normalizeProactiveDraftGenerationMaxRetries(0)).toBe(0);
			expect(normalizeProactiveDraftGenerationMaxRetries(3)).toBe(3);
			expect(normalizeProactiveDraftGenerationMaxRetries(6)).toBe(6);
			expect(normalizeProactiveDraftGenerationMaxRetries(2.4)).toBe(2);
		});

		it("ships a default of 3 in DEFAULT_GB_AGENT_WORKSPACE_SETTINGS", () => {
			expect(
				DEFAULT_GB_AGENT_WORKSPACE_SETTINGS.proactiveDraftGenerationMaxRetries,
			).toBe(3);
		});
	});
});
