import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const resolveWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const updateChannelSettingsMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireSettingsAccessMock,
	requireSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	resolveWorkspaceSecret: resolveWorkspaceSecretMock,
	updateChannelSettings: updateChannelSettingsMock,
	createAdminClient: createAdminClientMock,
}));

vi.mock("@repo/whatsapp", () => ({
	resolveProviderApiVersion: () => "v25.0",
}));

import { GET, POST } from "./route";

describe("GET /api/welcome/phones", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		resolveWorkspaceSecretMock.mockReset();
		updateChannelSettingsMock.mockReset();
		createAdminClientMock.mockReset();
		delete process.env.SWITCHBORD_DEMO_MODE;
		delete process.env.DEFAULT_CHANNEL_WABA_ID;
	});

	it("returns a canned phone list in demo mode", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		process.env.SWITCHBORD_DEMO_MODE = "1";
		const response = await GET(
			new Request("http://localhost/api/welcome/phones"),
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			wabaId: string;
			phones: { id: string }[];
		};
		expect(body.wabaId).toBe("demo-waba");
		expect(body.phones).toHaveLength(1);
	});

	it("returns 401 when unauthenticated", async () => {
		requireSettingsAccessMock.mockRejectedValue(new Error("unauthenticated"));
		const response = await GET(
			new Request("http://localhost/api/welcome/phones"),
		);
		expect(response.status).toBe(401);
	});

	it("returns 400 when no access token is stored", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		resolveWorkspaceSecretMock.mockResolvedValue(undefined);
		const response = await GET(
			new Request("http://localhost/api/welcome/phones"),
		);
		expect(response.status).toBe(400);
		const body = (await response.json()) as { error: string };
		expect(body.error).toBe("meta_access_token_missing");
	});
});

describe("POST /api/welcome/phones", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		updateChannelSettingsMock.mockReset();
		createAdminClientMock.mockReset();
		createAdminClientMock.mockReturnValue({
			from: () => ({
				insert: async () => ({ error: null }),
			}),
		});
	});

	it("returns 400 when required fields are missing", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		const response = await POST(
			new Request("http://localhost/api/welcome/phones", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({}),
			}),
		);
		expect(response.status).toBe(400);
	});

	it("writes the channel update when input is valid", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		updateChannelSettingsMock.mockResolvedValue({ ok: true });
		const response = await POST(
			new Request("http://localhost/api/welcome/phones", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					wabaId: "waba-1",
					phoneNumberId: "phone-1",
					displayPhoneNumber: "+1 555",
					verifiedName: "Acme",
				}),
			}),
		);
		expect(response.status).toBe(200);
		expect(updateChannelSettingsMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				phoneNumberId: "phone-1",
				wabaId: "waba-1",
			}),
		);
	});
});
