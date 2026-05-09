export const INBOX_FLOW_RESPONSE_BUBBLE_FLAG =
	"NEXT_PUBLIC_INBOX_FLOW_RESPONSE_BUBBLE_ENABLED";

export const isInboxFlowResponseBubbleEnabled = () => {
	const value = process.env[INBOX_FLOW_RESPONSE_BUBBLE_FLAG];
	return value?.trim().toLowerCase() !== "false";
};
