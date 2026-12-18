import { beforeEach, describe, expect, it, vi } from "vitest";

const requireWorkspaceSettingsAccessMock = vi.hoisted(() => vi.fn());
const requireAiProviderConfigAccessMock = vi.hoisted(() => vi.fn());
const getSettingsMock = vi.hoisted(() => vi.fn());
const saveSettingsMock = vi.hoisted(() => vi.fn());
const readWorkspaceSecretMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireWorkspaceSettingsAccess: requireWorkspaceSettingsAccessMock,
	requireAiProviderConfigAccess: requireAiProviderConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	getReplyTriageSettingsForWorkspace: getSettingsMock,
	saveReplyTriageSettingsForWorkspace: saveSettingsMock,
	readWorkspaceSecret: readWorkspaceSecretMock,
	isValidReplyTriageModelId: (value: string) =>
		/^~?[\w.-]+\/[\w.:-]+$/.test(value),
	REPLY_TRIAGE_DEFAULT_MODEL: "google/gemini-2.5-flash-lite",
	REPLY_TRIAGE_MAX_CONTEXT_MESSAGES: 5,
}));

vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));

const settings = {
	workspaceId: "ws-1",
	enabled: true,
	model: "google/gemini-2.5-flash-lite",
	contextMessages: 5,
	lastSuccessAt: null,
	lastError: "The OpenRouter account has no credits left.",
	lastErrorAt: "2026-12-18T10:00:00.000Z",
	updatedAt: "2026-12-18T09:00:00.000Z",
};

const put = (body: unknown) =>
	new Request("http://localhost/api/settings/reply-triage", {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

describe("/api/settings/reply-triage", () => {
	beforeEach(() => {
		vi.unstubAllEnvs();
		for (const mock of [
			requireWorkspaceSettingsAccessMock,
			requireAiProviderConfigAccessMock,
			getSettingsMock,
			saveSettingsMock,
			readWorkspaceSecretMock,
		]) {
			mock.mockReset();
		}
		requireWorkspaceSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
		});
		requireAiProviderConfigAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
		});
	});

	it("returns settings, availability and whether a key exists, never the key", async () => {
		getSettingsMock.mockResolvedValue({ available: true, settings });
		readWorkspaceSecretMock.mockResolvedValue("sk-or-secret");
		const { GET } = await import("./route");

		const response = await GET();
		const body = await response.json();

		expect(response.status).toBe(200);
		expect(body).toMatchObject({
			available: true,
			openRouterConfigured: true,
			defaultModel: "google/gemini-2.5-flash-lite",
			settings: {
				enabled: true,
				model: "google/gemini-2.5-flash-lite",
				contextMessages: 5,
				lastError: "The OpenRouter account has no credits left.",
			},
		});
		expect(body.recommendedModels.length).toBeGreaterThan(0);
		expect(JSON.stringify(body)).not.toContain("sk-or-secret");
	});

	it("reports no key when neither the vault nor the server env has one", async () => {
		vi.stubEnv("OPENROUTER_API_KEY", "");
		getSettingsMock.mockResolvedValue({ available: false, settings });
		readWorkspaceSecretMock.mockResolvedValue(undefined);
		const { GET } = await import("./route");

		const body = await (await GET()).json();
		expect(body.available).toBe(false);
		expect(body.openRouterConfigured).toBe(false);
	});

	it("does not count the server's key unless the platform fallback is switched on", async () => {
		getSettingsMock.mockResolvedValue({ available: true, settings });
		readWorkspaceSecretMock.mockResolvedValue(undefined);
		vi.stubEnv("OPENROUTER_API_KEY", "sk-or-platform");
		const { GET } = await import("./route");

		vi.stubEnv("REPLY_TRIAGE_PLATFORM_KEY_FALLBACK", "");
		expect((await (await GET()).json()).openRouterConfigured).toBe(false);

		vi.stubEnv("REPLY_TRIAGE_PLATFORM_KEY_FALLBACK", "1");
		const body = await (await GET()).json();
		expect(body.openRouterConfigured).toBe(true);
		expect(JSON.stringify(body)).not.toContain("sk-or-platform");
	});

	it("saves enabled, model and context size for the caller's workspace", async () => {
		saveSettingsMock.mockResolvedValue({
			...settings,
			model: "anthropic/claude-haiku-5.5",
			contextMessages: 3,
		});
		const { PUT } = await import("./route");

		const response = await PUT(
			put({
				enabled: true,
				model: "anthropic/claude-haiku-5.5",
				contextMessages: 3,
			}),
		);

		expect(response.status).toBe(200);
		expect(saveSettingsMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			enabled: true,
			model: "anthropic/claude-haiku-5.5",
			contextMessages: 3,
		});
	});

	it.each([
		[{ enabled: true, model: "not a model", contextMessages: 3 }],
		[
			{
				enabled: true,
				model: "google/gemini-2.5-flash-lite",
				contextMessages: 6,
			},
		],
		[
			{
				enabled: "yes",
				model: "google/gemini-2.5-flash-lite",
				contextMessages: 3,
			},
		],
	])("rejects %j", async (body) => {
		const { PUT } = await import("./route");
		const response = await PUT(put(body));
		expect(response.status).toBe(400);
		expect(saveSettingsMock).not.toHaveBeenCalled();
	});

	it("answers 409 while the migration is missing", async () => {
		saveSettingsMock.mockRejectedValue(
			new Error("reply_triage_migration_required"),
		);
		const { PUT } = await import("./route");
		const response = await PUT(
			put({
				enabled: true,
				model: "google/gemini-2.5-flash-lite",
				contextMessages: 5,
			}),
		);
		expect(response.status).toBe(409);
	});

	it("lets only roles with AI provider access save", async () => {
		requireAiProviderConfigAccessMock.mockRejectedValue(new Error("forbidden"));
		const { PUT } = await import("./route");
		const response = await PUT(
			put({
				enabled: true,
				model: "google/gemini-2.5-flash-lite",
				contextMessages: 5,
			}),
		);
		expect(response.status).toBe(403);
		expect(saveSettingsMock).not.toHaveBeenCalled();
	});
});
