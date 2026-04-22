import { beforeEach, describe, expect, it, vi } from "vitest";

const sendMock = vi.fn();

vi.mock("resend", () => ({
	Resend: class MockResend {
		emails = { send: sendMock };
	},
}));

import { sendInviteEmail } from "./send.js";

describe("sendInviteEmail", () => {
	beforeEach(() => {
		sendMock.mockReset();
		process.env.RESEND_API_KEY = "re_test_key";
		process.env.RESEND_FROM_EMAIL = "test@switchbord.ai";
	});

	it("forwards args to Resend and returns the id on success", async () => {
		sendMock.mockResolvedValue({ data: { id: "mock" }, error: null });

		const result = await sendInviteEmail({
			to: "invitee@example.com",
			workspaceName: "Acme Ops",
			inviterName: "Jane",
			inviteUrl: "https://app.switchbord.ai/invite/tok123",
		});

		expect(result).toEqual({ id: "mock" });
		expect(sendMock).toHaveBeenCalledTimes(1);
		const payload = sendMock.mock.calls[0][0];
		expect(payload.to).toBe("invitee@example.com");
		expect(payload.from).toBe("test@switchbord.ai");
		expect(payload.subject).toContain("Acme Ops");
		expect(payload.subject).toContain("Jane");
		expect(payload.react).toBeDefined();
	});

	it("returns an error shape when Resend returns an error", async () => {
		sendMock.mockResolvedValue({
			data: null,
			error: { message: "rate_limited" },
		});

		const result = await sendInviteEmail({
			to: "x@example.com",
			workspaceName: "W",
			inviterName: "I",
			inviteUrl: "https://example.com",
		});

		expect(result).toEqual({ error: "rate_limited" });
	});

	it("returns an error shape when the SDK throws (never rethrows)", async () => {
		sendMock.mockRejectedValue(new Error("network_down"));

		const result = await sendInviteEmail({
			to: "x@example.com",
			workspaceName: "W",
			inviterName: "I",
			inviteUrl: "https://example.com",
		});

		expect(result).toEqual({ error: "network_down" });
	});

	it("returns an error when RESEND_API_KEY is missing", async () => {
		delete process.env.RESEND_API_KEY;

		const result = await sendInviteEmail({
			to: "x@example.com",
			workspaceName: "W",
			inviterName: "I",
			inviteUrl: "https://example.com",
		});

		expect("error" in result).toBe(true);
		expect(sendMock).not.toHaveBeenCalled();
	});
});
