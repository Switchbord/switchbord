import { beforeEach, describe, expect, it, vi } from "vitest";

const requireChannelConfigAccessMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const updateChannelSettingsMock = vi.hoisted(() => vi.fn());
const adminFromMock = vi.hoisted(() => vi.fn());
const verifyChannelIdentityChangeMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireChannelConfigAccessMock,
}));

vi.mock("@/lib/meta-phone-ownership", () => ({
	verifyChannelIdentityChange: verifyChannelIdentityChangeMock,
	saveWithOwnershipProof: vi.fn(
		async (input: {
			readonly proof?: unknown;
			readonly save: (proof?: unknown) => Promise<unknown>;
		}) => ({ ok: true, value: await input.save(input.proof) }),
	),
}));

vi.mock("@repo/database", () => ({
	createAdminClient: () => ({ from: adminFromMock }),
	getSettingsOverview: getSettingsOverviewMock,
	updateChannelSettings: updateChannelSettingsMock,
}));

import { POST } from "./route";

const mockAgentLookup = (result: {
	readonly data: unknown;
	readonly error: unknown;
}) => {
	const maybeSingle = vi.fn().mockResolvedValue(result);
	const query = {
		select: vi.fn(() => query),
		eq: vi.fn(() => query),
		maybeSingle,
	};
	adminFromMock.mockReturnValue(query);
	return query;
};

describe("POST /api/settings/channel-field", () => {
	beforeEach(() => {
		requireChannelConfigAccessMock.mockReset();
		getSettingsOverviewMock.mockReset();
		updateChannelSettingsMock.mockReset();
		adminFromMock.mockReset();
	});

	it("rejects generic Response AI auto-send mode in SaaS by default", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
				phoneNumberE164: "+15551234567",
			},
		});

		const response = await POST(
			new Request("http://localhost/api/settings/channel-field", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					field: "autoReplyMode",
					value: "auto_send",
				}),
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "auto_reply_auto_send_disabled",
		});
		expect(updateChannelSettingsMock).not.toHaveBeenCalled();
	});

	it("still accepts draft mode", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
				phoneNumberE164: "+15551234567",
			},
		});
		updateChannelSettingsMock.mockResolvedValue({
			channel: { autoReplyMode: "draft" },
		});

		const response = await POST(
			new Request("http://localhost/api/settings/channel-field", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					field: "autoReplyMode",
					value: "draft",
				}),
			}),
		);

		expect(response.status).toBe(200);
		expect(updateChannelSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "workspace-1",
				autoReplyMode: "draft",
			}),
		);
	});

	it("preserves the existing auto-reply agent when updating mode", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
				phoneNumberE164: "+155****4567",
				autoReplyMode: "off",
				autoReplyAgentId: "agent-1",
			},
		});
		updateChannelSettingsMock.mockResolvedValue({
			channel: { autoReplyMode: "draft", autoReplyAgentId: "agent-1" },
		});

		const response = await POST(
			new Request("http://localhost/api/settings/channel-field", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					field: "autoReplyMode",
					value: "draft",
				}),
			}),
		);

		expect(response.status).toBe(200);
		expect(updateChannelSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "workspace-1",
				autoReplyMode: "draft",
				autoReplyAgentId: "agent-1",
			}),
		);
	});

	it("accepts a same-workspace active auto-reply agent", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
				phoneNumberE164: "+155****4567",
				autoReplyMode: "draft",
				autoReplyAgentId: null,
			},
		});
		mockAgentLookup({ data: { id: "agent-1", is_active: true }, error: null });
		updateChannelSettingsMock.mockResolvedValue({
			channel: { autoReplyAgentId: "agent-1" },
		});

		const response = await POST(
			new Request("http://localhost/api/settings/channel-field", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ field: "autoReplyAgentId", value: "agent-1" }),
			}),
		);

		expect(response.status).toBe(200);
		expect(updateChannelSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				autoReplyMode: "draft",
				autoReplyAgentId: "agent-1",
			}),
		);
	});

	it("rejects auto-reply agents outside the caller workspace", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
				phoneNumberE164: "+155****4567",
				autoReplyMode: "draft",
				autoReplyAgentId: null,
			},
		});
		mockAgentLookup({ data: null, error: null });

		const response = await POST(
			new Request("http://localhost/api/settings/channel-field", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					field: "autoReplyAgentId",
					value: "foreign-agent",
				}),
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "auto_reply_agent_not_found",
		});
		expect(updateChannelSettingsMock).not.toHaveBeenCalled();
	});

	it("clears the auto-reply agent without requiring an agent lookup", async () => {
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
				phoneNumberE164: "+155****4567",
				autoReplyMode: "draft",
				autoReplyAgentId: "agent-1",
			},
		});
		updateChannelSettingsMock.mockResolvedValue({
			channel: { autoReplyAgentId: null },
		});

		const response = await POST(
			new Request("http://localhost/api/settings/channel-field", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ field: "autoReplyAgentId", value: "" }),
			}),
		);

		expect(response.status).toBe(200);
		expect(adminFromMock).not.toHaveBeenCalled();
		expect(updateChannelSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({ autoReplyAgentId: null }),
		);
	});

	describe("several fields in one request", () => {
		const offChannel = {
			displayName: "Main",
			isActive: true,
			phoneNumberId: "phone-1",
			wabaId: "waba-1",
			phoneNumberE164: "+155****4567",
			autoReplyMode: "off",
			autoReplyAgentId: null,
		};
		const post = (updates: unknown) =>
			POST(
				new Request("http://localhost/api/settings/channel-field", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ updates }),
				}),
			);

		beforeEach(() => {
			requireChannelConfigAccessMock.mockResolvedValue({
				workspaceId: "workspace-1",
			});
			getSettingsOverviewMock.mockResolvedValue({ channel: offChannel });
		});

		it("writes mode and agent together in one channel update", async () => {
			mockAgentLookup({
				data: { id: "agent-1", is_active: true },
				error: null,
			});
			updateChannelSettingsMock.mockResolvedValue({
				channel: { autoReplyMode: "draft", autoReplyAgentId: "agent-1" },
			});

			const response = await post([
				{ field: "autoReplyMode", value: "draft" },
				{ field: "autoReplyAgentId", value: "agent-1" },
			]);

			expect(response.status).toBe(200);
			expect(updateChannelSettingsMock).toHaveBeenCalledOnce();
			expect(updateChannelSettingsMock).toHaveBeenCalledWith(
				expect.objectContaining({
					workspaceId: "workspace-1",
					autoReplyMode: "draft",
					autoReplyAgentId: "agent-1",
				}),
			);
		});

		it("saves nothing when the agent is inactive, even though the mode is valid", async () => {
			mockAgentLookup({
				data: { id: "agent-2", is_active: false },
				error: null,
			});

			const response = await post([
				{ field: "autoReplyMode", value: "draft" },
				{ field: "autoReplyAgentId", value: "agent-2" },
			]);

			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({
				error: "auto_reply_agent_not_found",
			});
			expect(updateChannelSettingsMock).not.toHaveBeenCalled();
		});

		it("saves nothing when the mode is refused, even though the agent is valid", async () => {
			mockAgentLookup({
				data: { id: "agent-1", is_active: true },
				error: null,
			});

			const response = await post([
				{ field: "autoReplyAgentId", value: "agent-1" },
				{ field: "autoReplyMode", value: "auto_send" },
			]);

			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({
				error: "auto_reply_auto_send_disabled",
			});
			expect(updateChannelSettingsMock).not.toHaveBeenCalled();
		});

		it("rejects an empty or unknown batch before reading settings", async () => {
			expect((await post([])).status).toBe(400);
			expect((await post([{ field: "notAField", value: "x" }])).status).toBe(
				400,
			);
			expect(getSettingsOverviewMock).not.toHaveBeenCalled();
			expect(updateChannelSettingsMock).not.toHaveBeenCalled();
		});
	});
});

// P1: Settings → Identity used to save any typed phone_number_id, and the
// routing upsert then took over another tenant's inbound webhooks.
describe("POST /api/settings/channel-field identity ids", () => {
	const WORKSPACE = "workspace-1";
	const WABA = "2000000000000101";
	const CURRENT_PHONE = "1000000000000202";
	const NEW_PHONE = "1000000000000101";

	const save = (field: string, value: string) =>
		POST(
			new Request("http://localhost/api/settings/channel-field", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ field, value }),
			}),
		);

	beforeEach(() => {
		requireChannelConfigAccessMock.mockReset();
		getSettingsOverviewMock.mockReset();
		updateChannelSettingsMock.mockReset();
		verifyChannelIdentityChangeMock.mockReset();
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId: WORKSPACE,
		});
		getSettingsOverviewMock.mockResolvedValue({
			channel: {
				displayName: "Main",
				isActive: true,
				phoneNumberId: CURRENT_PHONE,
				wabaId: WABA,
				phoneNumberE164: "+15550100001",
			},
		});
	});

	it("verifies a new phone number ID with Meta before saving it, and passes the proof on", async () => {
		const proof = { phoneNumberId: NEW_PHONE, wabaId: WABA };
		verifyChannelIdentityChangeMock.mockResolvedValue({
			ok: true,
			verifiedPhoneOwnership: proof,
		});
		updateChannelSettingsMock.mockResolvedValue({ channel: {} });

		const response = await save("phoneNumberId", NEW_PHONE);

		expect(response.status).toBe(200);
		expect(verifyChannelIdentityChangeMock).toHaveBeenCalledWith({
			workspaceId: WORKSPACE,
			current: { phoneNumberId: CURRENT_PHONE, wabaId: WABA },
			next: { phoneNumberId: NEW_PHONE, wabaId: WABA },
		});
		expect(updateChannelSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				phoneNumberId: NEW_PHONE,
				verifiedPhoneOwnership: proof,
			}),
		);
		expect(
			verifyChannelIdentityChangeMock.mock.invocationCallOrder[0],
		).toBeLessThan(updateChannelSettingsMock.mock.invocationCallOrder[0]);
	});

	it.each([
		[422, "phone_number_not_in_waba"],
		[400, "missing_access_token"],
		[502, "meta_verification_failed"],
	] as const)("returns %i %s and saves nothing when the Graph check fails", async (status, error) => {
		verifyChannelIdentityChangeMock.mockResolvedValue({
			ok: false,
			status,
			error,
		});

		const response = await save("phoneNumberId", NEW_PHONE);

		expect(response.status).toBe(status);
		expect(await response.json()).toEqual({ error });
		expect(updateChannelSettingsMock).not.toHaveBeenCalled();
	});

	it("returns 409 phone_number_claimed when another workspace owns the number", async () => {
		verifyChannelIdentityChangeMock.mockResolvedValue({ ok: true });
		updateChannelSettingsMock.mockRejectedValue(
			new Error("phone_number_claimed"),
		);

		const response = await save("phoneNumberId", NEW_PHONE);

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: "phone_number_claimed" });
	});

	it("checks a new WABA ID too", async () => {
		verifyChannelIdentityChangeMock.mockResolvedValue({
			ok: false,
			status: 422,
			error: "waba_not_accessible",
		});

		const response = await save("wabaId", "2000000000000909");

		expect(response.status).toBe(422);
		expect(verifyChannelIdentityChangeMock).toHaveBeenCalledWith(
			expect.objectContaining({
				next: { phoneNumberId: CURRENT_PHONE, wabaId: "2000000000000909" },
			}),
		);
		expect(updateChannelSettingsMock).not.toHaveBeenCalled();
	});

	it("does not call Meta for fields that cannot change the number", async () => {
		updateChannelSettingsMock.mockResolvedValue({ channel: {} });

		const response = await save("displayName", "Renamed");

		expect(response.status).toBe(200);
		expect(verifyChannelIdentityChangeMock).not.toHaveBeenCalled();
		expect(updateChannelSettingsMock).toHaveBeenCalledWith(
			expect.not.objectContaining({
				verifiedPhoneOwnership: expect.anything(),
			}),
		);
	});
});
