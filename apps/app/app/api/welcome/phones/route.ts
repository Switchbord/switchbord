import {
	createAdminClient,
	resolveWorkspaceSecret,
	updateChannelSettings,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

const isDemoMode = () => process.env.SWITCHBORD_DEMO_MODE === "1";

interface MetaPhoneRecord {
	readonly id: string;
	readonly display_phone_number?: string;
	readonly verified_name?: string;
	readonly quality_rating?: string;
	readonly code_verification_status?: string;
}

interface MetaPhoneListResponse {
	readonly data?: readonly MetaPhoneRecord[];
}

interface MetaAccountsResponse {
	readonly data?: readonly { readonly id: string; readonly name?: string }[];
}

/**
 * Discover a WABA id for the given access token, either from env
 * (DEFAULT_CHANNEL_WABA_ID) or by calling `GET /me/businesses` +
 * `GET /{business_id}/owned_whatsapp_business_accounts`. The first WABA
 * found is used.
 */
const resolveWabaId = async (
	accessToken: string,
	apiVersion: string,
): Promise<string | undefined> => {
	const envWaba = process.env.DEFAULT_CHANNEL_WABA_ID?.trim();
	if (envWaba) return envWaba;

	// Fallback: Business discovery via the Graph API
	try {
		const businessesRes = await fetch(
			`https://graph.facebook.com/${apiVersion}/me/businesses`,
			{
				headers: {
					Authorization: `Bearer ${accessToken}`,
					"Content-Type": "application/json",
				},
			},
		);
		if (!businessesRes.ok) return undefined;
		const body = (await businessesRes.json()) as MetaAccountsResponse;
		const firstBusiness = body.data?.[0]?.id;
		if (!firstBusiness) return undefined;

		const wabaRes = await fetch(
			`https://graph.facebook.com/${apiVersion}/${firstBusiness}/owned_whatsapp_business_accounts`,
			{
				headers: {
					Authorization: `Bearer ${accessToken}`,
					"Content-Type": "application/json",
				},
			},
		);
		if (!wabaRes.ok) return undefined;
		const wabaBody = (await wabaRes.json()) as MetaAccountsResponse;
		return wabaBody.data?.[0]?.id;
	} catch {
		return undefined;
	}
};

export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();

		const { searchParams } = new URL(request.url);
		const wabaIdParam = searchParams.get("wabaId")?.trim();

		if (isDemoMode()) {
			return NextResponse.json({
				wabaId: "demo-waba",
				phones: [
					{
						id: "demo-phone-1",
						displayPhoneNumber: "+1 555 010 4321",
						verifiedName: "Switchbord Demo",
						qualityRating: "GREEN",
					},
				],
			});
		}

		const accessToken = await resolveWorkspaceSecret(
			"meta-access-token",
			workspaceId,
		);
		if (!accessToken) {
			return NextResponse.json(
				{ error: "meta_access_token_missing" },
				{ status: 400 },
			);
		}

		const apiVersion = resolveProviderApiVersion();
		const wabaId =
			wabaIdParam ?? (await resolveWabaId(accessToken, apiVersion));
		if (!wabaId) {
			return NextResponse.json({ error: "waba_not_found" }, { status: 400 });
		}

		const response = await fetch(
			`https://graph.facebook.com/${apiVersion}/${wabaId}/phone_numbers`,
			{
				headers: {
					Authorization: `Bearer ${accessToken}`,
					"Content-Type": "application/json",
				},
			},
		);

		if (!response.ok) {
			const body = await response.text().catch(() => "");
			return NextResponse.json(
				{ error: "meta_phone_list_failed", detail: body.slice(0, 500) },
				{ status: 502 },
			);
		}

		const body = (await response.json()) as MetaPhoneListResponse;
		const phones = (body.data ?? []).map((row) => ({
			id: row.id,
			displayPhoneNumber: row.display_phone_number ?? "",
			verifiedName: row.verified_name ?? "",
			qualityRating: row.quality_rating ?? "UNKNOWN",
			codeVerificationStatus: row.code_verification_status ?? "UNKNOWN",
		}));

		return NextResponse.json({ wabaId, phones });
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
				error: error instanceof Error ? error.message : "welcome_phones_failed",
			},
			{ status: 500 },
		);
	}
};

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const body = (await request.json()) as {
			wabaId?: string;
			phoneNumberId?: string;
			displayPhoneNumber?: string;
			verifiedName?: string;
		};

		if (!body.wabaId || !body.phoneNumberId) {
			return NextResponse.json({ error: "missing_fields" }, { status: 400 });
		}

		const overview = await updateChannelSettings({
			workspaceId,
			displayName: body.verifiedName || "WhatsApp channel",
			isActive: true,
			phoneNumberId: body.phoneNumberId,
			wabaId: body.wabaId,
			phoneNumberE164: body.displayPhoneNumber,
		});

		// Best-effort telemetry — don't let this break the happy path.
		try {
			const { userId } = await requireChannelConfigAccess();
			const admin = createAdminClient();
			await (
				admin as unknown as {
					from: (t: string) => { insert: (row: unknown) => Promise<unknown> };
				}
			)
				.from("onboarding_events")
				.insert({
					workspace_id: workspaceId,
					user_id: userId,
					step_name: "phone_selected",
					metadata: {
						phoneNumberId: body.phoneNumberId,
						wabaId: body.wabaId,
					},
				});
		} catch {
			// Swallow telemetry errors
		}

		return NextResponse.json({ overview });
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
					error instanceof Error ? error.message : "welcome_phone_save_failed",
			},
			{ status: 400 },
		);
	}
};
