import { getSettingsOverview, updateWorkspaceSecrets } from "@repo/database";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

type LlmProviderId = "openai" | "anthropic" | "openrouter";

type LlmProviderStatus = {
	readonly id: LlmProviderId;
	readonly label: string;
	readonly configured: boolean;
	readonly maskedKey?: string;
	readonly validationStatus: "unknown" | "valid" | "invalid";
};

type LlmProviderConfig = {
	readonly provider: string;
	readonly is_enabled: boolean;
	readonly workflow_model: string | null;
	readonly conversation_model: string | null;
	readonly total_tokens_used: number;
	readonly total_requests: number;
	readonly estimated_spend_usd: number;
	readonly last_used_at: string | null;
};

const PROVIDER_DEFS: ReadonlyArray<{
	readonly id: LlmProviderId;
	readonly label: string;
	readonly secretKind: string;
}> = [
	{ id: "openai", label: "OpenAI", secretKind: "openai-api-key" },
	{ id: "anthropic", label: "Anthropic", secretKind: "anthropic-api-key" },
	{ id: "openrouter", label: "OpenRouter", secretKind: "openrouter-api-key" },
];

export const GET = async () => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const overview = await getSettingsOverview(workspaceId);

		const providerStatuses: LlmProviderStatus[] = PROVIDER_DEFS.map((def) => {
			const credential = overview.developer.credentials.find(
				(c) => c.id === def.secretKind,
			);
			return {
				id: def.id,
				label: def.label,
				configured: credential?.configured ?? false,
				maskedKey: credential?.maskedValue ?? undefined,
				validationStatus:
					(credential?.validationStatus as "unknown" | "valid" | "invalid") ??
					"unknown",
			};
		});

		// Read llm_provider_configs via Supabase client
		let configs: readonly LlmProviderConfig[] = [];
		try {
			const { createClient } = await import("@supabase/supabase-js");
			const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
			const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
			if (url && key) {
				const admin = createClient(url, key);
				const { data } = await admin
					.from("llm_provider_configs")
					.select(
						"provider, is_enabled, workflow_model, conversation_model, total_tokens_used, total_requests, estimated_spend_usd, last_used_at",
					)
					.eq("workspace_id", overview.workspace.id);
				configs = (data as LlmProviderConfig[]) ?? [];
			}
		} catch {
			// Table not yet migrated — graceful
		}

		return NextResponse.json({
			providers: providerStatuses,
			configs,
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{
				error:
					error instanceof Error ? error.message : "llm_providers_fetch_failed",
			},
			{ status: 500 },
		);
	}
};

export const POST = async (request: Request) => {
	try {
		const { userId, workspaceId } = await requireSettingsAccess();

		const body = (await request.json()) as {
			provider?: string;
			apiKey?: string;
			workflowModel?: string;
			conversationModel?: string;
		};

		const { provider, apiKey, workflowModel, conversationModel } = body;

		if (!provider || !apiKey) {
			return NextResponse.json(
				{ error: "provider_and_api_key_required" },
				{ status: 400 },
			);
		}

		if (!["openai", "anthropic", "openrouter"].includes(provider)) {
			return NextResponse.json({ error: "invalid_provider" }, { status: 400 });
		}

		if (apiKey.trim().length < 6) {
			return NextResponse.json({ error: "api_key_too_short" }, { status: 400 });
		}

		const kind = `${provider}-api-key` as
			| "openai-api-key"
			| "anthropic-api-key"
			| "openrouter-api-key";

		// Save the secret via the existing vault mechanism
		const overview = await updateWorkspaceSecrets({
			actorUserId: userId,
			workspaceId,
			secrets: [{ kind, value: apiKey.trim() }],
		});

		// Optionally save model config to llm_provider_configs
		if (workflowModel || conversationModel) {
			try {
				const { createClient } = await import("@supabase/supabase-js");
				const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
				const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
				if (url && key) {
					const admin = createClient(url, key);
					await admin.from("llm_provider_configs").upsert(
						{
							workspace_id: overview.workspace.id,
							provider,
							is_enabled: true,
							...(workflowModel ? { workflow_model: workflowModel } : {}),
							...(conversationModel
								? { conversation_model: conversationModel }
								: {}),
						},
						{ onConflict: "workspace_id, provider" },
					);
				}
			} catch {
				// Non-critical — model config save can fail independently
			}
		}

		// Return the full overview so the settings page refreshes credentials
		return NextResponse.json({ success: true, overview });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof Error && error.message === "supabase_db_url_missing") {
			return NextResponse.json(
				{ error: "workspace_secret_store_unavailable" },
				{ status: 503 },
			);
		}
		return NextResponse.json(
			{
				error:
					error instanceof Error ? error.message : "llm_provider_save_failed",
			},
			{ status: 400 },
		);
	}
};
