/**
 * GDPR Art.25: AI Privacy settings API route.
 *
 * GET  /api/settings/ai-privacy — return current PII pseudonymization settings
 * POST /api/settings/ai-privacy — save PII settings; validates self-hosted provider
 *                                  is configured when disabling pseudonymization
 */
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

type PiiLevel = "conservative" | "aggressive" | "disabled";

type AiPrivacySettings = {
	piiPseudonymizationEnabled: boolean;
	piiLevel: PiiLevel;
};

const getSupabaseAdmin = async () => {
	const { createClient } = await import("@supabase/supabase-js");
	const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
	const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
	if (!url || !key) {
		throw new Error("supabase_config_missing");
	}
	return createClient(url, key);
};

export const GET = async () => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const admin = await getSupabaseAdmin();

		const { data, error } = await admin
			.from("workspaces")
			.select(
				"llm_pii_pseudonymization_enabled, llm_pii_pseudonymization_level",
			)
			.eq("id", workspaceId)
			.single();

		if (error) {
			// Column may not exist yet if migration hasn't run — return safe defaults
			return NextResponse.json({
				piiPseudonymizationEnabled: true,
				piiLevel: "conservative",
			} satisfies AiPrivacySettings);
		}

		return NextResponse.json({
			piiPseudonymizationEnabled:
				data?.llm_pii_pseudonymization_enabled ?? true,
			piiLevel: (data?.llm_pii_pseudonymization_level ?? "conservative") as PiiLevel,
		} satisfies AiPrivacySettings);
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
						: "ai_privacy_fetch_failed",
			},
			{ status: 500 },
		);
	}
};

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();

		const body = (await request.json()) as {
			piiPseudonymizationEnabled?: boolean;
			piiLevel?: PiiLevel;
		};

		const { piiPseudonymizationEnabled, piiLevel } = body;

		if (typeof piiPseudonymizationEnabled !== "boolean") {
			return NextResponse.json(
				{ error: "pii_enabled_required" },
				{ status: 400 },
			);
		}

		if (
			piiLevel !== undefined &&
			!["conservative", "aggressive", "disabled"].includes(piiLevel)
		) {
			return NextResponse.json(
				{ error: "invalid_pii_level" },
				{ status: 400 },
			);
		}

		// GDPR guard: if disabling pseudonymization, verify a self-hosted provider
		// (ollama or vllm) is configured for this workspace
		if (!piiPseudonymizationEnabled) {
			const admin = await getSupabaseAdmin();
			const { data: selfHostedConfigs } = await admin
				.from("llm_provider_configs")
				.select("provider")
				.eq("workspace_id", workspaceId)
				.eq("is_enabled", true)
				.in("provider", ["ollama", "vllm"]);

			const hasSelfHosted =
				selfHostedConfigs !== null && selfHostedConfigs.length > 0;

			if (!hasSelfHosted) {
				return NextResponse.json(
					{
						error: "self_hosted_provider_required",
						message:
							"Pseudonymization can only be disabled when a self-hosted provider (Ollama or vLLM) is configured. This ensures customer PII does not leave your infrastructure.",
					},
					{ status: 400 },
				);
			}
		}

		const admin = await getSupabaseAdmin();

		const { error } = await admin
			.from("workspaces")
			.update({
				llm_pii_pseudonymization_enabled: piiPseudonymizationEnabled,
				...(piiLevel !== undefined
					? { llm_pii_pseudonymization_level: piiLevel }
					: {}),
			})
			.eq("id", workspaceId);

		if (error) {
			return NextResponse.json(
				{ error: "ai_privacy_save_failed" },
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
		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "ai_privacy_save_failed",
			},
			{ status: 500 },
		);
	}
};
