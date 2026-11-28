import { beforeEach, describe, expect, it, vi } from "vitest";

const { access, createChannel, listChannels, updateChannel, verify } =
	vi.hoisted(() => ({
		access: vi.fn(),
		createChannel: vi.fn(),
		listChannels: vi.fn(),
		updateChannel: vi.fn(),
		verify: vi.fn(),
	}));

vi.mock("@/lib/settings-auth", () => ({ requireChannelConfigAccess: access }));
vi.mock("@repo/database", () => ({
	createChannel,
	deactivateChannel: vi.fn(),
	listChannels,
	updateChannel,
}));
vi.mock("@/lib/meta-phone-ownership", () => ({
	verifyChannelIdentityChange: verify,
	saveWithOwnershipProof: vi.fn(
		async (input: {
			readonly proof?: unknown;
			readonly save: (proof?: unknown) => Promise<unknown>;
		}) => ({ ok: true, value: await input.save(input.proof) }),
	),
}));

import { PATCH } from "./[channelId]/route";
import { POST } from "./route";

// Synthetic ids only.
const WABA = "2000000000000101";
const PHONE = "1000000000000101";
const OTHER_PHONE = "1000000000000202";

const createRequest = () =>
	new Request("http://localhost/api/settings/channels", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			displayName: "Second line",
			phoneNumberId: PHONE,
			wabaId: WABA,
			phoneNumberE164: "+15550100101",
		}),
	});

const patch = (body: unknown) =>
	PATCH(
		new Request("http://localhost/api/settings/channels/ch-1", {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
		{ params: Promise.resolve({ channelId: "ch-1" }) },
	);

beforeEach(() => {
	vi.clearAllMocks();
	access.mockResolvedValue({ workspaceId: "ws-1" });
	listChannels.mockResolvedValue([
		{ id: "ch-1", phoneNumberId: OTHER_PHONE, wabaId: WABA },
	]);
});

describe("POST /api/settings/channels", () => {
	it("creates the channel only after the Graph ownership check", async () => {
		const proof = { phoneNumberId: PHONE, wabaId: WABA };
		verify.mockResolvedValue({ ok: true, verifiedPhoneOwnership: proof });
		createChannel.mockResolvedValue({ id: "ch-2" });

		const response = await POST(createRequest());

		expect(response.status).toBe(201);
		expect(verify).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			current: { phoneNumberId: "", wabaId: "" },
			next: proof,
		});
		expect(createChannel).toHaveBeenCalledWith(
			expect.objectContaining({ verifiedPhoneOwnership: proof }),
		);
	});

	it("does not create it when the number is not in the WABA", async () => {
		verify.mockResolvedValue({
			ok: false,
			status: 422,
			error: "phone_number_not_in_waba",
		});

		const response = await POST(createRequest());

		expect(response.status).toBe(422);
		expect(createChannel).not.toHaveBeenCalled();
	});

	it("returns 409 when another workspace owns the number", async () => {
		verify.mockResolvedValue({ ok: true });
		createChannel.mockRejectedValue(new Error("phone_number_claimed"));

		const response = await POST(createRequest());

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: "phone_number_claimed" });
	});
});

describe("PATCH /api/settings/channels/:id", () => {
	it("verifies a changed phone number against the channel's WABA", async () => {
		verify.mockResolvedValue({
			ok: false,
			status: 422,
			error: "phone_number_not_in_waba",
		});

		const response = await patch({ phoneNumberId: PHONE });

		expect(response.status).toBe(422);
		expect(verify).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			current: { phoneNumberId: OTHER_PHONE, wabaId: WABA },
			next: { phoneNumberId: PHONE, wabaId: WABA },
		});
		expect(updateChannel).not.toHaveBeenCalled();
	});

	it("reactivation needs no Graph call but maps a claimed number to 409", async () => {
		updateChannel.mockRejectedValue(new Error("phone_number_claimed"));

		const response = await patch({ isActive: true });

		expect(response.status).toBe(409);
		expect(verify).not.toHaveBeenCalled();
	});
});

describe("PATCH reactivation of a channel whose number nobody routes (F4)", () => {
	it("runs the save through saveWithOwnershipProof with the channel's ids", async () => {
		const { saveWithOwnershipProof } = await import(
			"@/lib/meta-phone-ownership"
		);
		vi.mocked(saveWithOwnershipProof).mockResolvedValueOnce({
			ok: false,
			status: 422,
			error: "phone_number_not_in_waba",
		});

		const response = await patch({ isActive: true });

		expect(response.status).toBe(422);
		expect(await response.json()).toEqual({
			error: "phone_number_not_in_waba",
		});
		expect(vi.mocked(saveWithOwnershipProof).mock.calls.at(-1)?.[0]).toEqual(
			expect.objectContaining({
				workspaceId: "ws-1",
				identity: { phoneNumberId: OTHER_PHONE, wabaId: WABA },
			}),
		);
		expect(updateChannel).not.toHaveBeenCalled();
	});
});
