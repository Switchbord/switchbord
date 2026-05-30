/**
 * Save self-hosted LLM provider configuration (Ollama or vLLM).
 * Stores baseUrl and model in llm_provider_configs.
 */
import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireAiProviderConfigAccess();

		const body = (await request.json()) as {
			provider?: string;
			baseUrl?: string;
			model?: string;
			apiKey?: string;
		};

		const { provider, baseUrl, model, apiKey } = body;

		if (!provider || !baseUrl || !model) {
			return NextResponse.json(
				{ error: "provider_base_url_and_model_required" },
				{ status: 400 },
			);
		}

		if (!["ollama", "vllm"].includes(provider)) {
			return NextResponse.json(
				{ error: "unsupported_provider" },
				{ status: 400 },
			);
		}

		const admin = createAdminClient();

		// Store config in llm_provider_configs with baseUrl + model in config jsonb.
		// Cast to any: generated types don't include the config jsonb column yet.
		// biome-ignore lint/suspicious/noExplicitAny: llm_provider_configs.config not yet in generated types
		const { error } = await (admin.from("llm_provider_configs") as any).upsert(
			{
				workspace_id: workspaceId,
				provider,
				is_enabled: true,
				config: {
					baseUrl,
					model,
					...(apiKey ? { apiKey } : {}),
				},
			},
			{ onConflict: "workspace_id, provider" },
		);

		if (error) {
			captureException(error);
			return NextResponse.json(
				{ error: "self_hosted_save_failed" },
				{ status: 500 },
			);
		}

		return NextResponse.json({ success: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureException(error);
		return NextResponse.json(
			{
				error:
					error instanceof Error ? error.message : "self_hosted_save_failed",
			},
			{ status: 500 },
		);
	}
};
