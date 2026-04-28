import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	API_KEYS_MIGRATION_REQUIRED_ERROR,
	API_KEYS_MIGRATION_REQUIRED_MESSAGE,
} from "@/lib/api-keys-errors";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const getWorkspaceContextMock = vi.hoisted(() => vi.fn());
const listApiKeysMock = vi.hoisted(() => vi.fn());
const createApiKeyMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireApiKeysAccess: requireSettingsAccessMock,
	requireSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	createApiKey: createApiKeyMock,
	getWorkspaceContext: getWorkspaceContextMock,
	listApiKeys: listApiKeysMock,
}));

import { GET } from "./route";

describe("GET /api/settings/api-keys", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		getWorkspaceContextMock.mockReset();
		listApiKeysMock.mockReset();
		createApiKeyMock.mockReset();

		requireSettingsAccessMock.mockResolvedValue({
			role: "developer",
			userId: "user-1",
			workspaceId: "ws-1",
		});
		getWorkspaceContextMock.mockResolvedValue({ id: "ws-1" });
	});

	it("returns keys in the existing-table path", async () => {
		listApiKeysMock.mockResolvedValue([
			{
				id: "key-1",
				workspaceId: "ws-1",
				name: "Primary key",
				keyPrefix: "sk_live_abcd",
				scope: "data_read",
				createdAt: "2026-01-01T00:00:00.000Z",
				createdBy: "user-1",
			},
		]);

		const response = await GET();

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			keys: [
				{
					id: "key-1",
					workspaceId: "ws-1",
					name: "Primary key",
					keyPrefix: "sk_live_abcd",
					scope: "data_read",
					createdAt: "2026-01-01T00:00:00.000Z",
					createdBy: "user-1",
				},
			],
			status: "ok",
		});
		expect(listApiKeysMock).toHaveBeenCalledWith("ws-1");
	});

	it("returns migration-required payload when api_keys table is missing", async () => {
		listApiKeysMock.mockRejectedValue(
			new Error("Could not find table public.api_keys in schema cache"),
		);

		const response = await GET();

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			error: API_KEYS_MIGRATION_REQUIRED_ERROR,
			message: API_KEYS_MIGRATION_REQUIRED_MESSAGE,
			keys: [],
			status: "migration_required",
		});
	});

	it("does not mask unrelated list failures", async () => {
		listApiKeysMock.mockRejectedValue(new Error("list_keys_failed"));

		const response = await GET();

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({ error: "list_keys_failed" });
	});
});
