/**
 * Save global model preferences (workflow model + conversation model).
 */
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();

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

		const { createClient } = await import("@supabase/supabase-js");
		const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
		const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

		if (!url || !key) {
			return NextResponse.json(
				{ error: "supabase_config_missing" },
				{ status: 503 },
			);
		}

		const admin = createClient(url, key);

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
