import { persistResponseAiOptOutInSupabase } from "@repo/database";
import { detectConsentKeyword } from "@repo/whatsapp";

type PersistOptOutInput = Parameters<
	typeof persistResponseAiOptOutInSupabase
>[1];

type ResponseAiOptOutCandidate = {
	readonly admin: Parameters<typeof persistResponseAiOptOutInSupabase>[0];
	readonly workspaceId: string;
	readonly contactId?: string | null;
	readonly channelId?: string | null;
	readonly conversationId?: string | null;
	readonly inboundMessageId?: string | null;
	readonly providerMessageId?: string | null;
	readonly body?: string | null;
	readonly reason: string;
	readonly detectedOptOut?: boolean;
};

export const persistFreeTextOptOutBeforeResponseAi = async (
	input: ResponseAiOptOutCandidate,
): Promise<{ readonly optedOut: boolean }> => {
	if (!input.contactId || !input.inboundMessageId) return { optedOut: false };
	const body = input.body ?? "";
	const keyword = detectConsentKeyword(body);
	if (input.detectedOptOut !== true && keyword !== "stop") {
		return { optedOut: false };
	}

	const persistInput = {
		workspaceId: input.workspaceId,
		contactId: input.contactId,
		channelId: input.channelId ?? null,
		conversationId: input.conversationId ?? null,
		inboundMessageId: input.inboundMessageId,
		providerMessageId: input.providerMessageId ?? null,
		reason: input.reason,
		rawText: body,
	} satisfies PersistOptOutInput;

	await persistResponseAiOptOutInSupabase(input.admin, persistInput);
	return { optedOut: true };
};
