/**
 * BORD-340: resolveLlmApiKey priority — vault first, env fallback.
 */

import { describe, expect, it, vi } from "vitest";
import { resolveLlmApiKey } from "../resolve-key";

const WORKSPACE_ID = "ws-test";

describe("resolveLlmApiKey", () => {
	it("prefers a non-empty workspace vault secret over env", async () => {
		const readVaultSecret = vi.fn().mockResolvedValue("vault-key-123");
		const getEnv = vi.fn().mockReturnValue("env-key-456");

		const result = await resolveLlmApiKey("openrouter", WORKSPACE_ID, {
			readVaultSecret,
			getEnv,
		});

		expect(result).toEqual({ key: "vault-key-123" });
		expect(readVaultSecret).toHaveBeenCalledWith({
			workspaceId: WORKSPACE_ID,
			kind: "openrouter-api-key",
			allowMissing: true,
		});
		// env must not even be consulted when vault has a value.
		expect(getEnv).not.toHaveBeenCalled();
	});

	it("falls back to the env var when vault returns undefined", async () => {
		const readVaultSecret = vi.fn().mockResolvedValue(undefined);
		const getEnv = vi.fn((name: string) =>
			name === "ANTHROPIC_API_KEY" ? "env-anthro-789" : undefined,
		);

		const result = await resolveLlmApiKey("anthropic", WORKSPACE_ID, {
			readVaultSecret,
			getEnv,
		});

		expect(result).toEqual({ key: "env-anthro-789" });
		expect(getEnv).toHaveBeenCalledWith("ANTHROPIC_API_KEY");
	});

	it("treats an empty-string vault value as unset and falls back to env", async () => {
		const readVaultSecret = vi.fn().mockResolvedValue("   ");
		const getEnv = vi.fn((name: string) =>
			name === "OPENAI_API_KEY" ? "env-openai-k" : undefined,
		);

		const result = await resolveLlmApiKey("openai", WORKSPACE_ID, {
			readVaultSecret,
			getEnv,
		});

		expect(result).toEqual({ key: "env-openai-k" });
	});

	it("returns a helpful error when neither vault nor env has a key", async () => {
		const readVaultSecret = vi.fn().mockResolvedValue(undefined);
		const getEnv = vi.fn().mockReturnValue(undefined);

		const result = await resolveLlmApiKey("openrouter", WORKSPACE_ID, {
			readVaultSecret,
			getEnv,
		});

		expect("error" in result).toBe(true);
		if ("error" in result) {
			expect(result.error).toContain("No API key configured");
			expect(result.error).toContain("openrouter");
			expect(result.error).toContain("OPENROUTER_API_KEY");
			expect(result.error).toContain("Settings");
		}
	});

	it("rejects unsupported providers with a clear error", async () => {
		const readVaultSecret = vi.fn();
		const result = await resolveLlmApiKey("cohere", WORKSPACE_ID, {
			readVaultSecret,
			getEnv: () => undefined,
		});
		expect("error" in result).toBe(true);
		expect(readVaultSecret).not.toHaveBeenCalled();
	});

	it("recovers to env when vault throws (e.g. self-hosted without Supabase config)", async () => {
		const readVaultSecret = vi
			.fn()
			.mockRejectedValue(new Error("vault_unavailable"));
		const getEnv = vi.fn((name: string) =>
			name === "OPENROUTER_API_KEY" ? "env-or-1" : undefined,
		);

		const result = await resolveLlmApiKey("openrouter", WORKSPACE_ID, {
			readVaultSecret,
			getEnv,
		});

		expect(result).toEqual({ key: "env-or-1" });
	});
});
