import { beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGE_RECEIVED } from "./broadcast-events";

const channelMock = vi.hoisted(() => vi.fn());
const removeChannelMock = vi.hoisted(() => vi.fn());

vi.mock("./admin-client", () => ({
	createAdminClient: () => ({
		channel: channelMock,
		removeChannel: removeChannelMock,
	}),
}));

const { broadcastEvent } = await import("./broadcast");

describe("broadcastEvent", () => {
	beforeEach(() => {
		channelMock.mockReset();
		removeChannelMock.mockReset();
		removeChannelMock.mockResolvedValue(undefined);
	});

	it("publishes webhook message broadcasts as private workspace channel messages", async () => {
		const httpSend = vi.fn().mockResolvedValue({ success: true });
		const channel = { httpSend };
		channelMock.mockReturnValue(channel);

		await broadcastEvent("workspace-123", MESSAGE_RECEIVED, {
			conversationId: "conversation-123",
		});

		expect(channelMock).toHaveBeenCalledWith(
			"workspace:workspace-123:messages",
			{
				config: { private: true },
			},
		);
		expect(httpSend).toHaveBeenCalledWith(MESSAGE_RECEIVED, {
			conversationId: "conversation-123",
		});
		expect(removeChannelMock).toHaveBeenCalledWith(channel);
	});
});
