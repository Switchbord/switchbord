/**
 * BORD-849: Store + validate the Meta Marketing API credential.
 *
 * POST body:
 *   {
 *     metaAdAccountId: string (act_<digits>),
 *     adsToken?: string,          // dedicated ads token to store in Vault
 *     reuseWhatsappToken?: boolean // reuse the workspace meta-access-token instead
 *   }
 *
 * Response (NEVER includes the token):
 *   { ok, maskedHint, tokenSource, adAccountId, validationStatus, errorCode? }
 *
 * SECURITY: the token is written to Vault and only ever forwarded to Meta via
 * the Authorization header (server-side). It is never logged, never returned to
 * the client, and never placed in a URL.
 */
import { upsertMetaAdsCredential } from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

const bodySchema = z
	.object({
		metaAdAccountId: z
			.string()
			.trim()
			.regex(/^act_[0-9]+$/, "invalid_ad_account_id"),
		adsToken: z.string().trim().min(1).max(2048).optional(),
		reuseWhatsappToken: z.boolean().optional(),
	})
	.refine((value) => !(value.adsToken && value.reuseWhatsappToken), {
		message: "ambiguous_token_source",
	});

export const POST = async (request: Request) => {
	try {
		const { userId, workspaceId } = await requireChannelConfigAccess();
		const body = bodySchema.parse(await request.json());

		const result = await upsertMetaAdsCredential({
			workspaceId,
			actorUserId: userId,
			metaAdAccountId: body.metaAdAccountId,
			adsToken: body.adsToken,
			reuseWhatsappToken: body.reuseWhatsappToken,
		});

		// Return only the masked hint + validation outcome — never the token.
		return NextResponse.json({
			ok: result.ok,
			maskedHint: result.maskedHint,
			tokenSource: result.tokenSource,
			adAccountId: result.adAccountId,
			validationStatus: result.validationStatus,
			errorCode: result.errorCode,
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
		// Redact: surface only a stable code, never the underlying value/token.
		const code =
			error instanceof z.ZodError
				? "invalid_request"
				: error instanceof Error &&
						(error.message === "invalid_ad_account_id" ||
							error.message === "ambiguous_token_source")
					? error.message
					: "ads_credential_update_failed";
		return NextResponse.json({ ok: false, error: code }, { status: 400 });
	}
};
