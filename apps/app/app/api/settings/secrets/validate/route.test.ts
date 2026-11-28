import { beforeEach, describe, expect, it, vi } from "vitest";

const { access, validateWorkspaceSecrets } = vi.hoisted(() => ({
	access: vi.fn(),
	validateWorkspaceSecrets: vi.fn(),
}));

vi.mock("@/lib/settings-auth", () => ({ requireChannelConfigAccess: access }));
vi.mock("@repo/database", () => ({ validateWorkspaceSecrets }));

import { POST } from "./route";

beforeEach(() => {
	vi.clearAllMocks();
	access.mockResolvedValue({ workspaceId: "ws-1" });
});

describe("POST /api/settings/secrets/validate", () => {
	it("returns the refreshed overview", async () => {
		validateWorkspaceSecrets.mockResolvedValue({ channel: {} });

		const response = await POST();

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ overview: { channel: {} } });
	});

	it("says clearly when the workspace has no token of its own", async () => {
		validateWorkspaceSecrets.mockRejectedValue(
			new Error("missing_access_token"),
		);

		const response = await POST();

		expect(response.status).toBe(412);
		expect(await response.json()).toEqual({ error: "missing_access_token" });
	});
});
