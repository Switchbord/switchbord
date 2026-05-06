import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const updateWorkspaceSecretsMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireAiProviderConfigAccess: requireSettingsAccessMock,
	requireSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	getSettingsOverview: getSettingsOverviewMock,
	updateWorkspaceSecrets: updateWorkspaceSecretsMock,
}));

import { POST } from "./route";

describe("POST /api/settings/llm-providers", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		getSettingsOverviewMock.mockReset();
		updateWorkspaceSecretsMock.mockReset();
	});

	it("persists provider API key in workspace-scoped vault and returns provider status", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		updateWorkspaceSecretsMock.mockResolvedValue({
			workspace: { id: "ws-1" },
			developer: {
				credentials: [
					{
						id: "openai-api-key",
						configured: true,
						maskedValue: "••••1234",
						validationStatus: "unknown",
					},
				],
			},
		});

		const response = await POST(
			new Request("http://localhost/api/settings/llm-providers", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					provider: "openai",
					apiKey: "sk-test-abcdef",
				}),
			}),
		);

		expect(updateWorkspaceSecretsMock).toHaveBeenCalledWith({
			actorUserId: "user-1",
			workspaceId: "ws-1",
			secrets: [{ kind: "openai-api-key", value: "sk-test-abcdef" }],
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			success: true,
			overview: {
				workspace: { id: "ws-1" },
				developer: {
					credentials: [
						{
							id: "openai-api-key",
							configured: true,
							maskedValue: "••••1234",
							validationStatus: "unknown",
						},
					],
				},
			},
			provider: {
				id: "openai",
				label: "OpenAI",
				configured: true,
				maskedKey: "••••1234",
				validationStatus: "unknown",
			},
		});
	});

	it("maps supabase_db_url_missing to workspace_secret_store_unavailable (503)", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		updateWorkspaceSecretsMock.mockRejectedValue(
			new Error("supabase_db_url_missing"),
		);

		const response = await POST(
			new Request("http://localhost/api/settings/llm-providers", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					provider: "openai",
					apiKey: "sk-test-abcdef",
				}),
			}),
		);

		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({
			error: "workspace_secret_store_unavailable",
		});
	});

	it("persists a Groq API key through the shared provider endpoint", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		updateWorkspaceSecretsMock.mockResolvedValue({
			workspace: { id: "ws-1" },
			developer: {
				credentials: [
					{
						id: "groq-api-key",
						configured: true,
						maskedValue: "••••groq",
						validationStatus: "unknown",
					},
				],
			},
		});

		const response = await POST(
			new Request("http://localhost/api/settings/llm-providers", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					provider: "groq",
					apiKey: "gsk_test_key",
				}),
			}),
		);

		expect(updateWorkspaceSecretsMock).toHaveBeenCalledWith({
			actorUserId: "user-1",
			workspaceId: "ws-1",
			secrets: [{ kind: "groq-api-key", value: "gsk_test_key" }],
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			success: true,
			provider: {
				id: "groq",
				label: "Groq",
				configured: true,
				maskedKey: "••••groq",
				validationStatus: "unknown",
			},
		});
	});

	it("returns invalid_payload when request body does not pass validation", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});

		const response = await POST(
			new Request("http://localhost/api/settings/llm-providers", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					provider: "openai",
				}),
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "invalid_payload" });
		expect(updateWorkspaceSecretsMock).not.toHaveBeenCalled();
	});

	it("returns 400 for other save failures", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		updateWorkspaceSecretsMock.mockRejectedValue(
			new Error("llm_provider_save_failed"),
		);

		const response = await POST(
			new Request("http://localhost/api/settings/llm-providers", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					provider: "openrouter",
					apiKey: "sk-test-openrouter",
				}),
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "llm_provider_save_failed",
		});
	});
});
