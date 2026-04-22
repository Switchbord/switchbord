/**
 * BORD-340: Resolve an LLM provider API key for Margaret.
 *
 * Workspace-scoped vault entry (via `readWorkspaceSecret`) is the base case;
 * `process.env.<PROVIDER>_API_KEY` is a fallback kept for single-tenant
 * self-hosted deployments. Empty strings from the vault are treated as unset.
 *
 * Returning `{ key }` or `{ error }` rather than throwing keeps the calling
 * route's control flow explicit — a missing key should surface as a 503 to
 * the user, not an opaque 500.
 */

import type { WorkspaceSecretKind } from "@repo/domain";

export type LlmProvider = "openrouter" | "anthropic" | "openai";

type ResolveResult = { readonly key: string } | { readonly error: string };

export const LLM_ENV_VAR_MAP: Record<LlmProvider, string> = {
	openrouter: "OPENROUTER_API_KEY",
	anthropic: "ANTHROPIC_API_KEY",
	openai: "OPENAI_API_KEY",
};

const LLM_SECRET_KIND_MAP: Record<LlmProvider, WorkspaceSecretKind> = {
	openrouter: "openrouter-api-key",
	anthropic: "anthropic-api-key",
	openai: "openai-api-key",
};

export const isSupportedLlmProvider = (
	provider: string,
): provider is LlmProvider =>
	provider === "openrouter" ||
	provider === "anthropic" ||
	provider === "openai";

/**
 * Read from the vault first; if empty/missing, fall back to process.env.
 *
 * We use `allowMissing: true` so the vault helper resolves to `undefined`
 * for "not configured yet" rather than throwing — that's a valid state for
 * workspaces relying on the env fallback (self-hosted single-tenant).
 */
export const resolveLlmApiKey = async (
	provider: string,
	workspaceId: string,
	deps: {
		readonly readVaultSecret: (input: {
			readonly workspaceId: string;
			readonly kind: WorkspaceSecretKind;
			readonly allowMissing: true;
		}) => Promise<string | undefined>;
		readonly getEnv?: (name: string) => string | undefined;
	},
): Promise<ResolveResult> => {
	if (!isSupportedLlmProvider(provider)) {
		return { error: `Unsupported LLM provider "${provider}".` };
	}

	const getEnv = deps.getEnv ?? ((name: string) => process.env[name]);
	const envVar = LLM_ENV_VAR_MAP[provider];
	const secretKind = LLM_SECRET_KIND_MAP[provider];

	let vaultValue: string | undefined;
	try {
		vaultValue = await deps.readVaultSecret({
			workspaceId,
			kind: secretKind,
			allowMissing: true,
		});
	} catch (error) {
		// Don't let vault read errors mask an available env fallback in
		// self-hosted setups. Log and continue to env.
		console.warn(
			`[margaret] Vault read failed for ${secretKind}; trying env fallback.`,
			error,
		);
		vaultValue = undefined;
	}

	const trimmedVault = vaultValue?.trim();
	if (trimmedVault) {
		return { key: trimmedVault };
	}

	const envValue = getEnv(envVar)?.trim();
	if (envValue) {
		return { key: envValue };
	}

	return {
		error:
			`No API key configured for provider ${provider}. ` +
			`Add one in Settings → AI, or set ${envVar} in the server env.`,
	};
};
