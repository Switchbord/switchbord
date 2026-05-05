import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const resolveWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireSettingsAccessMock,
	requireSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	resolveWorkspaceSecret: resolveWorkspaceSecretMock,
	createAdminClient: createAdminClientMock,
}));

vi.mock("@repo/whatsapp", () => ({
	resolveProviderApiVersion: () => "v25.0",
	normalizeMetaRecipient: (r: string) => r,
	buildMetaSendPayload: (input: unknown) => ({
		built: true,
		...(input as object),
	}),
}));

import { POST } from "./route";

describe("POST /api/welcome/send-test", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		resolveWorkspaceSecretMock.mockReset();
		createAdminClientMock.mockReset();
		delete process.env.SWITCHBORD_DEMO_MODE;
	});

	it("rejects missing recipient", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		const response = await POST(
			new Request("http://localhost/api/welcome/send-test", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({}),
			}),
		);
		expect(response.status).toBe(400);
	});

	it("returns a demo envelope in demo mode without calling Meta", async () => {
		process.env.SWITCHBORD_DEMO_MODE = "1";
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "u-1",
		});
		const query = {
			select: vi.fn(() => query),
			eq: vi.fn(() => query),
			limit: vi.fn(() => query),
			maybeSingle: vi.fn(async () => ({ data: { id: "ch-1" } })),
			insert: vi.fn(async () => ({ error: null })),
		};
		createAdminClientMock.mockReturnValue({
			from: vi.fn(() => query),
		});
		const response = await POST(
			new Request("http://localhost/api/welcome/send-test", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ recipient: "+14155551212" }),
			}),
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as { demo: boolean };
		expect(body.demo).toBe(true);
	});
});
