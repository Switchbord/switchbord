/**
 * GET  /api/settings/llm-providers/models   — public, no auth
 *      Fetches the OpenRouter model catalogue and returns models grouped by lab.
 *
 * POST /api/settings/llm-providers/models   — requires auth
 *      Save global model preferences (workflow model + conversation model).
 */
import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type MappedModel = {
	id: string;
	name: string;
	lab: string;
	created: number;
	contextLength: number;
	pricing: { prompt: number; completion: number };
};

type OpenRouterModel = {
	id: string;
	name: string;
	created: number;
	context_length: number;
	architecture?: {
		modality?: string;
		output_modalities?: string[];
	};
	pricing?: {
		prompt?: string;
		completion?: string;
	};
};

// ---------------------------------------------------------------------------
// Fallback list shown when OpenRouter is unreachable
// ---------------------------------------------------------------------------

const FALLBACK_MODELS: MappedModel[] = [
	{
		id: "openai/gpt-4o",
		name: "OpenAI: GPT-4o",
		lab: "openai",
		created: 1715367049,
		contextLength: 128000,
		pricing: { prompt: 0.0000025, completion: 0.00001 },
	},
	{
		id: "openai/gpt-4o-mini",
		name: "OpenAI: GPT-4o Mini",
		lab: "openai",
		created: 1715367049,
		contextLength: 128000,
		pricing: { prompt: 0.00000015, completion: 0.0000006 },
	},
	{
		id: "anthropic/claude-sonnet-4",
		name: "Anthropic: Claude Sonnet 4",
		lab: "anthropic",
		created: 1715367049,
		contextLength: 200000,
		pricing: { prompt: 0.000003, completion: 0.000015 },
	},
	{
		id: "anthropic/claude-haiku-3-5",
		name: "Anthropic: Claude Haiku 3.5",
		lab: "anthropic",
		created: 1715367049,
		contextLength: 200000,
		pricing: { prompt: 0.00000025, completion: 0.00000125 },
	},
];

function groupByLab(models: MappedModel[]): Record<string, MappedModel[]> {
	const grouped: Record<string, MappedModel[]> = {};
	for (const m of models) {
		if (!grouped[m.lab]) grouped[m.lab] = [];
		grouped[m.lab].push(m);
	}
	// Sort each lab's models newest-first
	for (const lab of Object.keys(grouped)) {
		grouped[lab].sort((a, b) => b.created - a.created);
	}
	// Return object with labs sorted alphabetically
	return Object.fromEntries(
		Object.keys(grouped)
			.sort()
			.map((k) => [k, grouped[k]]),
	);
}

// ---------------------------------------------------------------------------
// GET — public, no auth needed
// ---------------------------------------------------------------------------

export const GET = async () => {
	try {
		const res = await fetch("https://openrouter.ai/api/v1/models", {
			next: { revalidate: 3600 },
		});

		if (!res.ok) {
			throw new Error(`OpenRouter returned ${res.status}`);
		}

		const json = (await res.json()) as { data: OpenRouterModel[] };

		const models: MappedModel[] = json.data
			.filter((m) => m.architecture?.output_modalities?.includes("text"))
			.map((m) => ({
				id: m.id,
				name: m.name,
				lab: m.id.split("/")[0].toLowerCase(),
				created: m.created ?? 0,
				contextLength: m.context_length ?? 0,
				pricing: {
					prompt: parseFloat(m.pricing?.prompt ?? "0"),
					completion: parseFloat(m.pricing?.completion ?? "0"),
				},
			}));

		const groupedByLab = groupByLab(models);

		return NextResponse.json({ models, groupedByLab });
	} catch (_err) {
		// Graceful degradation — return hardcoded fallback
		const groupedByLab = groupByLab(FALLBACK_MODELS);
		return NextResponse.json({ models: FALLBACK_MODELS, groupedByLab });
	}
};

// ---------------------------------------------------------------------------
// POST — requires auth
// ---------------------------------------------------------------------------

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireAiProviderConfigAccess();

		const body = (await request.json()) as {
			workflowModel?: string;
			conversationModel?: string;
		};

		const { workflowModel, conversationModel } = body;

		if (!workflowModel && !conversationModel) {
			return NextResponse.json(
				{ error: "at_least_one_model_required" },
				{ status: 400 },
			);
		}

		const admin = createAdminClient();

		// Update existing provider configs with the chosen models
		// We store this on all active provider rows so it can be read back easily
		if (workflowModel || conversationModel) {
			const { data: existingConfigs } = await admin
				.from("llm_provider_configs")
				.select("id, provider")
				.eq("workspace_id", workspaceId);

			if (existingConfigs && existingConfigs.length > 0) {
				// Update the first provider row as the canonical model config holder
				const firstConfig = existingConfigs[0];
				await admin
					.from("llm_provider_configs")
					.update({
						...(workflowModel ? { workflow_model: workflowModel } : {}),
						...(conversationModel
							? { conversation_model: conversationModel }
							: {}),
					})
					.eq("id", firstConfig.id);
			} else {
				// No provider configs yet — create a placeholder row
				await admin.from("llm_provider_configs").insert({
					workspace_id: workspaceId,
					provider: "openai",
					is_enabled: false,
					...(workflowModel ? { workflow_model: workflowModel } : {}),
					...(conversationModel
						? { conversation_model: conversationModel }
						: {}),
				});
			}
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
					error instanceof Error
						? error.message
						: "model_preferences_save_failed",
			},
			{ status: 500 },
		);
	}
};
