import type { Conversation, Message } from "@repo/domain";

const timestamp = (value: string) => {
	const parsed = Date.parse(value);
	return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
};

const latestSentMessage = (
	messages: readonly Message[],
): Message | undefined => {
	let latest: Message | undefined;
	for (const message of messages) {
		// System rows are neither side of the conversation (as in the worker).
		if (message.direction !== "inbound" && message.direction !== "outbound") {
			continue;
		}
		// Unsent optimistic rows are the operator replying right now.
		if (message.id.startsWith("local-")) {
			if (message.direction === "outbound") return message;
			continue;
		}
		if (
			!latest ||
			timestamp(message.createdAt) >= timestamp(latest.createdAt)
		) {
			latest = message;
		}
	}
	return latest;
};

/**
 * Whether the inbox shows the "needs a reply" ! on this conversation: the
 * stored answer is yes, the latest message is the customer's, and nothing is
 * newer than the message the answer was about. Compared by time, not id:
 * WhatsApp timestamps have one-second resolution, so a burst can tie and the
 * list preview may pick another row of that second than the worker did. A
 * reply (even one still sending) or a newer customer message that is not
 * classified yet hides it until the worker decides again.
 */
export const resolveNeedsReplyIndicator = (
	conversation: Pick<Conversation, "messages" | "replyTriage">,
): { readonly show: boolean; readonly reason: string | null } => {
	const triage = conversation.replyTriage;
	if (!triage?.needsReply) return { show: false, reason: null };
	const latest = latestSentMessage(conversation.messages);
	if (!latest) return { show: true, reason: triage.reason ?? null };
	const show =
		latest.direction === "inbound" &&
		(latest.id === triage.messageId ||
			timestamp(latest.createdAt) <= timestamp(triage.messageCreatedAt));
	return { show, reason: show ? (triage.reason ?? null) : null };
};
