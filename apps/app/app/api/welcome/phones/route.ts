import {
	createAdminClient,
	resolveWabaManagementAccessToken,
	updateChannelSettings,
} from "@repo/database";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { formatRegistrationTarget } from "@/lib/channel-registration-view";
import {
	autoRegisterChannel,
	type ImportRegistrationOutcome,
} from "@/lib/meta-phone-registration";
import { captureRegistrationFailure } from "@/lib/registration-observability";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

const isDemoMode = () => process.env.SWITCHBORD_DEMO_MODE === "1";

// BORD-1133: request the registration fields explicitly (Meta's default
// projection omits status / platform_type / is_on_biz_app).
const WELCOME_PHONE_FIELDS = [
	"id",
	"display_phone_number",
	"verified_name",
	"quality_rating",
	"code_verification_status",
	"name_status",
	"status",
	"platform_type",
	"is_on_biz_app",
].join(",");

interface MetaPhoneRecord {
	readonly id: string;
	readonly display_phone_number?: string;
	readonly verified_name?: string;
	readonly quality_rating?: string;
	readonly code_verification_status?: string;
	readonly name_status?: string;
	readonly status?: string;
	readonly platform_type?: string;
	readonly is_on_biz_app?: boolean;
}

const textOrNull = (value: unknown): string | null =>
	typeof value === "string" && value.trim() ? value.trim() : null;

/** Registration is advisory here: it can never fail the wizard save. */
const autoRegisterSafely = async (
	input: Parameters<typeof autoRegisterChannel>[0],
): Promise<ImportRegistrationOutcome> => {
	try {
		return await autoRegisterChannel(input);
	} catch {
		captureRegistrationFailure("welcome_auto_register", "wizard");
		return { status: "failed", error: "registration_action_failed" };
	}
};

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
						codeVerificationStatus: "VERIFIED",
						status: "CONNECTED",
						platformType: "CLOUD_API",
						nameStatus: "APPROVED",
						isOnBizApp: false,
					},
				],
			});
		}

		const accessToken = await resolveWabaManagementAccessToken(
			createAdminClient(),
			{
				workspaceId,
				wabaId: wabaIdParam,
			},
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
			`https://graph.facebook.com/${apiVersion}/${encodeURIComponent(wabaId)}/phone_numbers?fields=${encodeURIComponent(WELCOME_PHONE_FIELDS)}`,
			{
				headers: {
					Authorization: `Bearer ${accessToken}`,
					"Content-Type": "application/json",
				},
			},
		);

		if (!response.ok) {
			return NextResponse.json(
				{ error: "meta_phone_list_failed" },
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
			status: textOrNull(row.status),
			platformType: textOrNull(row.platform_type),
			nameStatus: textOrNull(row.name_status),
			isOnBizApp:
				typeof row.is_on_biz_app === "boolean" ? row.is_on_biz_app : null,
		}));

		return NextResponse.json({ wabaId, phones });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureRegistrationFailure("welcome_phone_list", "wizard");
		return NextResponse.json(
			{ error: "welcome_phones_failed" },
			{ status: 500 },
		);
	}
};

export const POST = async (request: Request) => {
	try {
		const { workspaceId, userId } = await requireChannelConfigAccess();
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

		// BORD-1133: best-effort Cloud API registration of the saved channel
		// (guarded: preflight → canRegister → ledger → workspace PIN → one
		// register). The outcome is advisory; the save response stays 200.
		const registration = await autoRegisterSafely({
			workspaceId,
			userId,
			channelId: overview.channel?.id,
			expectedTarget: formatRegistrationTarget(body.phoneNumberId, body.wabaId),
			source: "wizard",
		});

		return NextResponse.json({ overview, registration });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureRegistrationFailure("welcome_phone_save", "wizard");
		return NextResponse.json(
			{ error: "welcome_phone_save_failed" },
			{ status: 400 },
		);
	}
};
