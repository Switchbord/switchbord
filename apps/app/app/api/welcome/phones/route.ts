import {
	createAdminClient,
	resolvePhoneDiscoveryCredentials,
	updateChannelSettings,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import { NextResponse } from "next/server";
import {
	metaIdVerificationResponse,
	phoneRoutingConflictResponse,
} from "@/lib/channel-identity-http";
import { formatRegistrationTarget } from "@/lib/channel-registration-view";
import { verifyChannelIdentityChange } from "@/lib/meta-phone-ownership";
import {
	autoRegisterChannel,
	type ImportRegistrationOutcome,
} from "@/lib/meta-phone-registration";
import { captureRegistrationFailure } from "@/lib/registration-observability";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
import {
	discoverWelcomePhones,
	isGraphId,
	PhoneDiscoveryError,
} from "./phone-discovery";

const isDemoMode = () => process.env.SWITCHBORD_DEMO_MODE === "1";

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

export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess({
			existingMembershipOnly: true,
		});

		const { searchParams } = new URL(request.url);
		const wabaIdParam = searchParams.get("wabaId")?.trim();
		const identityOnly = searchParams.get("view") === "identity";
		if (identityOnly && (!isGraphId(wabaIdParam) || wabaIdParam.length > 32)) {
			return NextResponse.json({ error: "invalid_waba_id" }, { status: 400 });
		}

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

		if (wabaIdParam !== undefined && !isGraphId(wabaIdParam)) {
			return NextResponse.json({ error: "invalid_waba_id" }, { status: 400 });
		}
		const credential = await resolvePhoneDiscoveryCredentials(
			createAdminClient(),
			{
				workspaceId,
				wabaId: wabaIdParam,
			},
		);
		if (!credential) {
			return NextResponse.json(
				{ error: "meta_access_token_missing" },
				{ status: 400 },
			);
		}

		const result = await discoverWelcomePhones({
			...credential,
			apiVersion: resolveProviderApiVersion(),
			wabaId: wabaIdParam,
			identityOnly,
		});
		if (!result) {
			return NextResponse.json({ error: "waba_not_found" }, { status: 400 });
		}
		return NextResponse.json(result);
	} catch (error) {
		if (error instanceof PhoneDiscoveryError) {
			captureException(new Error("welcome_meta_phone_list_failed"), {
				area: "welcome_phone_discovery",
				category: error.code,
				...error.diagnostics,
			});
			return NextResponse.json(
				{ error: error.code, diagnostics: error.diagnostics },
				{ status: 502 },
			);
		}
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

		// The selected number must be in the WABA for this workspace's own
		// token: the body is client-supplied, the list shown by GET is not proof.
		const identity = await verifyChannelIdentityChange({
			workspaceId,
			current: { phoneNumberId: "", wabaId: "" },
			next: { phoneNumberId: body.phoneNumberId, wabaId: body.wabaId },
		});
		if (!identity.ok) {
			return metaIdVerificationResponse(identity);
		}

		const overview = await updateChannelSettings({
			workspaceId,
			displayName: body.verifiedName || "WhatsApp channel",
			isActive: true,
			phoneNumberId: body.phoneNumberId,
			wabaId: body.wabaId,
			phoneNumberE164: body.displayPhoneNumber,
			...(identity.verifiedPhoneOwnership
				? { verifiedPhoneOwnership: identity.verifiedPhoneOwnership }
				: {}),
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
		const conflict = phoneRoutingConflictResponse(error);
		if (conflict) return conflict;
		captureRegistrationFailure("welcome_phone_save", "wizard");
		return NextResponse.json(
			{ error: "welcome_phone_save_failed" },
			{ status: 400 },
		);
	}
};
