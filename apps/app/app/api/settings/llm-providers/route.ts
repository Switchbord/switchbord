import { getSettingsOverview, updateWorkspaceSecrets } from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";

type LlmProviderId = "openai" | "anthropic" | "openrouter";
type LlmProviderSecretKind =
	| "openai-api-key"
	| "anthropic-api-key"
	| "openrouter-api-key";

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

type OverviewCredential = {
	readonly id: string;
	readonly configured: boolean;
	readonly maskedValue?: string;
	readonly validationStatus: "unknown" | "valid" | "invalid";
};

type SettingsOverviewWithCredentials = {
	readonly workspace: {
		readonly id: string;
	};
	readonly developer: {
		readonly credentials: readonly OverviewCredential[];
	};
};

const providerSaveSchema = z.object({
	provider: z.enum(["openai", "anthropic", "openrouter"]),
	apiKey: z.string().trim().min(6).max(4096),
	workflowModel: z.string().trim().min(1).max(256).optional(),
	conversationModel: z.string().trim().min(1).max(256).optional(),
});

const PROVIDER_DEFS: ReadonlyArray<{
	readonly id: LlmProviderId;
	readonly label: string;
	readonly secretKind: LlmProviderSecretKind;
}> = [
	{ id: "openai", label: "OpenAI", secretKind: "openai-api-key" },
	{ id: "anthropic", label: "Anthropic", secretKind: "anthropic-api-key" },
	{ id: "openrouter", label: "OpenRouter", secretKind: "openrouter-api-key" },
];

const findProviderDef = (provider: LlmProviderId) => {
	const found = PROVIDER_DEFS.find((candidate) => candidate.id === provider);
	if (!found) {
		throw new Error("invalid_provider");
	}
	return found;
};

const getProviderStatusFromOverview = (
	overview: SettingsOverviewWithCredentials,
	provider: LlmProviderId,
): LlmProviderStatus => {
	const def = findProviderDef(provider);
	const credential = overview.developer.credentials.find(
		(candidate) => candidate.id === def.secretKind,
	);

	return {
		id: def.id,
		label: def.label,
		configured: credential?.configured ?? false,
		maskedKey: credential?.maskedValue ?? undefined,
		validationStatus: credential?.validationStatus ?? "unknown",
	};
};

const getProviderStatusesFromOverview = (
	overview: SettingsOverviewWithCredentials,
): LlmProviderStatus[] => {
	return PROVIDER_DEFS.map((def) => {
		const credential = overview.developer.credentials.find(
			(candidate) => candidate.id === def.secretKind,
		);
		return {
			id: def.id,
			label: def.label,
			configured: credential?.configured ?? false,
			maskedKey: credential?.maskedValue ?? undefined,
			validationStatus: credential?.validationStatus ?? "unknown",
		};
	});
};

const createSupabaseServiceClient = async () => {
	const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
	const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

	if (!url || !key) {
		return null;
	}

	const { createClient } = await import("@supabase/supabase-js");
	return createClient(url, key);
};

export const GET = async () => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const overview = (await getSettingsOverview(
			workspaceId,
		)) as SettingsOverviewWithCredentials;

		const providerStatuses = getProviderStatusesFromOverview(overview);
		let configs: readonly LlmProviderConfig[] = [];

		try {
			const admin = await createSupabaseServiceClient();
			if (admin) {
				const { data } = await admin
					.from("llm_provider_configs")
					.select(
						"provider, is_enabled, workflow_model, conversation_model, total_tokens_used, total_requests, estimated_spend_usd, last_used_at",
					)
					.eq("workspace_id", workspaceId);
				configs = (data as LlmProviderConfig[]) ?? [];
			}
		} catch {
			// Table/config migration may not be present yet — return statuses only.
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
		const payload = providerSaveSchema.parse(await request.json());
		const providerDef = findProviderDef(payload.provider);

		const overview = (await updateWorkspaceSecrets({
			actorUserId: userId,
			workspaceId,
			secrets: [{ kind: providerDef.secretKind, value: payload.apiKey }],
		})) as SettingsOverviewWithCredentials;

		if (payload.workflowModel || payload.conversationModel) {
			try {
				const admin = await createSupabaseServiceClient();
				if (admin) {
					await admin.from("llm_provider_configs").upsert(
						{
							workspace_id: workspaceId,
							provider: payload.provider,
							is_enabled: true,
							...(payload.workflowModel
								? { workflow_model: payload.workflowModel }
								: {}),
							...(payload.conversationModel
								? { conversation_model: payload.conversationModel }
								: {}),
						},
						{ onConflict: "workspace_id, provider" },
					);
				}
			} catch {
				// Non-critical. Credential persistence succeeded in vault.
			}
		}

		return NextResponse.json({
			success: true,
			overview,
			provider: getProviderStatusFromOverview(overview, payload.provider),
		});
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
		if (error instanceof z.ZodError) {
			return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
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
