import { describe, expect, it } from "vitest";
import type { Row } from "../../types";
import {
	isGroupConversationRow,
	mapGroupConversationSummary,
} from "./conversations";

const baseConversation = {
	assignee_user_id: null,
	channel_id: "channel-1",
	contact_id: "contact-1",
	created_at: "2026-05-10T10:00:00.000Z",
	id: "conversation-1",
	last_message_at: "2026-05-10T10:00:00.000Z",
	metadata: {},
	needs_human: false,
	queue: "general",
	service_window_closes_at: "2026-05-11T10:00:00.000Z",
	service_window_state: "open",
	status: "open",
	subject: "Internal team",
	tags: [],
	unread_count: 0,
	updated_at: "2026-05-10T10:00:00.000Z",
	workspace_id: "workspace-1",
} satisfies Row<"conversations">;

describe("group conversation mapping", () => {
	it("detects group conversations from first-class or metadata markers", () => {
		expect(
			isGroupConversationRow({
				...baseConversation,
				metadata: { chatType: "group" },
			}),
		).toBe(true);
		expect(
			isGroupConversationRow({
				...baseConversation,
				metadata: { isGroup: true },
			}),
		).toBe(true);
		expect(isGroupConversationRow(baseConversation)).toBe(false);
	});

	it("maps group metadata into the domain conversation summary", () => {
		const group = mapGroupConversationSummary({
			...baseConversation,
			metadata: {
				chatType: "group",
				groupId: "120363-team",
				participantCount: 6,
				inviteLink: "https://chat.whatsapp.com/example",
			},
		});

		expect(group?.id).toBe("120363-team");
		expect(group?.participantCount).toBe(6);
		expect(group?.inviteLink).toBe("https://chat.whatsapp.com/example");
	});
});
