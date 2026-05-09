import { beforeEach, describe, expect, it, vi } from "vitest";

const detectConsentKeywordMock = vi.hoisted(() => vi.fn());
const persistResponseAiOptOutInSupabaseMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/whatsapp", () => ({
	detectConsentKeyword: detectConsentKeywordMock,
}));

vi.mock("@repo/database", () => ({
	persistResponseAiOptOutInSupabase: persistResponseAiOptOutInSupabaseMock,
}));

describe("persistFreeTextOptOutBeforeResponseAi", () => {
	beforeEach(() => {
		detectConsentKeywordMock.mockReset();
		persistResponseAiOptOutInSupabaseMock.mockReset();
	});

	it("persists STOP-style free-text opt-outs before responder execution", async () => {
		detectConsentKeywordMock.mockReturnValueOnce("stop");
		persistResponseAiOptOutInSupabaseMock.mockResolvedValueOnce({
			persisted: true,
		});
		const { persistFreeTextOptOutBeforeResponseAi } = await import(
			"./response-ai-opt-out-policy"
		);

		const result = await persistFreeTextOptOutBeforeResponseAi({
			admin: { from: vi.fn() } as never,
			workspaceId: "ws-1",
			contactId: "contact-1",
			channelId: "channel-1",
			conversationId: "conversation-1",
			inboundMessageId: "inbound-1",
			providerMessageId: "wamid.inbound-1",
			body: "Non contattarmi",
			reason: "test_reason",
		});

		expect(result.optedOut).toBe(true);
		expect(detectConsentKeywordMock).toHaveBeenCalledWith("Non contattarmi");
		expect(persistResponseAiOptOutInSupabaseMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				workspaceId: "ws-1",
				contactId: "contact-1",
				conversationId: "conversation-1",
				inboundMessageId: "inbound-1",
				reason: "test_reason",
				rawText: "Non contattarmi",
			}),
		);
	});

	it("persists classifier-detected free-text opt-outs even when the exact keyword detector is conservative", async () => {
		detectConsentKeywordMock.mockReturnValueOnce(null);
		persistResponseAiOptOutInSupabaseMock.mockResolvedValueOnce({
			persisted: true,
		});
		const { persistFreeTextOptOutBeforeResponseAi } = await import(
			"./response-ai-opt-out-policy"
		);

		const result = await persistFreeTextOptOutBeforeResponseAi({
			admin: { from: vi.fn() } as never,
			workspaceId: "ws-1",
			contactId: "contact-1",
			inboundMessageId: "inbound-1",
			body: "Cancellami per favore",
			reason: "futura_classifier_opt_out",
			detectedOptOut: true,
		});

		expect(result.optedOut).toBe(true);
		expect(persistResponseAiOptOutInSupabaseMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				reason: "futura_classifier_opt_out",
				rawText: "Cancellami per favore",
			}),
		);
	});

	it("does nothing for non-stop text", async () => {
		detectConsentKeywordMock.mockReturnValueOnce(null);
		const { persistFreeTextOptOutBeforeResponseAi } = await import(
			"./response-ai-opt-out-policy"
		);

		const result = await persistFreeTextOptOutBeforeResponseAi({
			admin: { from: vi.fn() } as never,
			workspaceId: "ws-1",
			contactId: "contact-1",
			inboundMessageId: "inbound-1",
			body: "Sì, idee",
			reason: "test_reason",
		});

		expect(result.optedOut).toBe(false);
		expect(persistResponseAiOptOutInSupabaseMock).not.toHaveBeenCalled();
	});
});
