import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const updateWorkspaceSecretsMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireSettingsAccessMock,
	requireSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	updateWorkspaceSecrets: updateWorkspaceSecretsMock,
}));

import { POST } from "./route";

describe("POST /api/settings/secrets", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		updateWorkspaceSecretsMock.mockReset();
	});

	it("maps supabase_db_url_missing to workspace_secret_store_unavailable with 503", async () => {
		requireSettingsAccessMock.mockResolvedValue({ userId: "user-1" });
		updateWorkspaceSecretsMock.mockRejectedValue(
			new Error("supabase_db_url_missing"),
		);

		const response = await POST(
			new Request("http://localhost/api/settings/secrets", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					secrets: [{ kind: "meta-verify-token", value: "abcdef" }],
				}),
			}),
		);

		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({
			error: "workspace_secret_store_unavailable",
		});
	});

	it("returns a 400 for other secret update failures", async () => {
		requireSettingsAccessMock.mockResolvedValue({ userId: "user-2" });
		updateWorkspaceSecretsMock.mockRejectedValue(
			new Error("secret_update_failed"),
		);

		const response = await POST(
			new Request("http://localhost/api/settings/secrets", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					secrets: [{ kind: "meta-verify-token", value: "abcdef" }],
				}),
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "secret_update_failed" });
	});
});
