/**
 * BORD-355: MM API Intent API — generate an onboarding URL for businesses to
 * sign up for the Marketing Messages API via Meta's Intent API.
 *
 * POST /api/settings/mm-api/intent
 * Body: { type?: 'EMBEDDED_SIGNUP' | 'WHATSAPP_MANAGER' }
 * Response: { onboardingUrl: string | null }
 */
import { getSettingsOverview, readWorkspaceSecret } from "@repo/database";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";

const bodySchema = z.object({
	type: z
		.enum(["EMBEDDED_SIGNUP", "WHATSAPP_MANAGER"])
		.default("EMBEDDED_SIGNUP"),
});

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();

		const body = bodySchema.parse(await request.json());

		const overview = await getSettingsOverview(workspaceId);
		const wabaId = overview.channel.wabaId;
		if (!wabaId) {
			return NextResponse.json(
				{ error: "missing_waba_id" },
				{ status: 400 },
			);
		}

		const accessToken = await readWorkspaceSecret({
			workspaceId,
			kind: "meta-access-token",
			allowMissing: true,
		});
		if (!accessToken) {
			return NextResponse.json(
				{ error: "missing_access_token" },
				{ status: 400 },
			);
		}

		const apiVersion = resolveProviderApiVersion();
		const metaUrl = `https://graph.facebook.com/${apiVersion}/${encodeURIComponent(wabaId)}/mm_lite_intent`;
		const res = await fetch(metaUrl, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ type: body.type }),
		});

		if (!res.ok) {
			const err = await res.json().catch(() => ({}));
			return NextResponse.json(
				{ error: "meta_intent_api_failed", detail: err },
				{ status: 502 },
			);
		}

		const data = (await res.json()) as { onboarding_url?: string };
		return NextResponse.json({ onboardingUrl: data.onboarding_url ?? null });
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
					error instanceof Error ? error.message : "intent_api_request_failed",
			},
			{ status: 400 },
		);
	}
};
