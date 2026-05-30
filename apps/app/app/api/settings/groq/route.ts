/**
 * Groq API key settings.
 * GET  → { configured: boolean, maskedKey: string | null }
 * POST → saves groq-api-key to Vault, returns same shape
 */
import { createAdminClient, updateWorkspaceSecrets } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

const payloadSchema = z.object({
	apiKey: z.string().trim().min(6).max(4096),
});

async function loadState(workspaceId: string) {
	const admin = createAdminClient();
	const { data: bindingRow } = await (
		admin as unknown as {
			schema: (s: string) => {
				from: (t: string) => {
					select: (c: string) => {
						eq: (
							c: string,
							v: string,
						) => {
							eq: (
								c: string,
								v: string,
							) => {
								maybeSingle: () => Promise<{
									data: { masked_hint?: string | null } | null;
								}>;
							};
						};
					};
				};
			};
		}
	)
		.schema("app_private")
		.from("workspace_secret_bindings")
		.select("masked_hint")
		.eq("workspace_id", workspaceId)
		.eq("secret_kind", "groq-api-key")
		.maybeSingle();

	return {
		configured: Boolean(bindingRow?.masked_hint),
		maskedKey: bindingRow?.masked_hint ?? null,
	};
}

export const GET = async () => {
	try {
		const { workspaceId } = await requireAiProviderConfigAccess();
		const state = await loadState(workspaceId);
		return NextResponse.json(state);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated")
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		if (error instanceof Error && error.message === "forbidden")
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		captureException(error);
		return NextResponse.json(
			{ error: "groq_settings_fetch_failed" },
			{ status: 500 },
		);
	}
};

export const POST = async (request: Request) => {
	try {
		const { userId, workspaceId } = await requireAiProviderConfigAccess();
		const payload = payloadSchema.parse(await request.json());
		await updateWorkspaceSecrets({
			actorUserId: userId,
			workspaceId,
			secrets: [{ kind: "groq-api-key", value: payload.apiKey }],
		});
		const state = await loadState(workspaceId);
		return NextResponse.json(state);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated")
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		if (error instanceof Error && error.message === "forbidden")
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		captureException(error);
		return NextResponse.json(
			{ error: "groq_settings_save_failed" },
			{ status: 500 },
		);
	}
};
