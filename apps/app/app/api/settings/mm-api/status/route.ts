/**
 * Marketing Messages API (MM API) onboarding status + reconcile.
 *
 * POST /api/settings/mm-api/status
 *
 * Reads the primary channel WABA's `marketing_messages_onboarding_status` and
 * its owner business's ToS status (`owner_business_info`) from Graph with the
 * workspace's own management token, plus the token's issuing app (`/app`) for
 * the App Dashboard link. When Meta reports `ONBOARDED`, enables MM API on this
 * workspace's channels for that WABA, so activation no longer depends on the
 * `account_update` MM_LITE_TERMS_SIGNED webhook alone.
 *
 * Docs: developers.facebook.com/documentation/business-messaging/whatsapp/
 * marketing-messages/onboarding (direct integrators accept the ToS in
 * WhatsApp Manager or the App Dashboard Quickstart; there is no API for it).
 */
import {
	createAdminClient,
	getSettingsOverview,
	markWabaMmApiOnboarded,
	readWorkspaceSecret,
	resolveWabaManagementAccessToken,
} from "@repo/database";
import { NextResponse } from "next/server";
import { metaGraphRequest } from "@/lib/meta-webhook-subscription";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

type WabaStatusResponse = {
	readonly marketing_messages_onboarding_status?: string;
	readonly owner_business_info?: {
		readonly id?: string;
		readonly name?: string;
		readonly marketing_messages_onboarding_status?: {
			readonly status?: string;
		};
	};
};

const upper = (value: unknown) =>
	typeof value === "string" && value ? value.toUpperCase() : null;

export const POST = async () => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const overview = await getSettingsOverview(workspaceId);
		const wabaId = overview.channel.wabaId;
		if (!wabaId || !/^\d+$/.test(wabaId)) {
			return NextResponse.json({ error: "missing_waba_id" }, { status: 400 });
		}

		const admin = createAdminClient();
		const accessToken = await resolveWabaManagementAccessToken(admin, {
			workspaceId,
			wabaId,
		});
		if (!accessToken) {
			return NextResponse.json(
				{ error: "missing_access_token" },
				{ status: 400 },
			);
		}

		// Signed with appsecret_proof only if the tenant's app requires it.
		const appSecret = (
			await readWorkspaceSecret({
				workspaceId,
				kind: "webhook-signing-secret",
				allowMissing: true,
			}).catch(() => undefined)
		)?.trim();
		const credentials = { accessToken, appSecret: appSecret || undefined };
		const [status, app] = await Promise.all([
			metaGraphRequest<WabaStatusResponse>(
				credentials,
				"GET",
				encodeURIComponent(wabaId),
				{ fields: "marketing_messages_onboarding_status,owner_business_info" },
			),
			metaGraphRequest<{ id?: string; name?: string }>(
				credentials,
				"GET",
				"app",
				{ fields: "id,name" },
			),
		]);
		if (!status.ok) {
			return NextResponse.json(
				{ error: "meta_status_failed", meta: status.error },
				{ status: 502 },
			);
		}

		const onboardingStatus = upper(
			status.data.marketing_messages_onboarding_status,
		);
		const business = status.data.owner_business_info;
		let activatedNow = false;
		let refreshedOverview = overview;
		// Reconcile every channel of this workspace on the WABA, not only the
		// primary one; idempotent, so it writes only while one is still inactive.
		const inactiveOnWaba =
			!overview.channel.mmApiTosSigned ||
			(overview.channels ?? []).some(
				(item) => item.wabaId === wabaId && !item.mmApiTosSigned,
			);
		if (onboardingStatus === "ONBOARDED" && inactiveOnWaba) {
			const updated = await markWabaMmApiOnboarded(admin, {
				workspaceId,
				wabaId,
			});
			activatedNow = updated > 0;
			console.log(
				JSON.stringify({
					event: "mm_api.activated",
					source: "settings_refresh",
					workspaceId,
					wabaId,
					channels: updated,
				}),
			);
			refreshedOverview = await getSettingsOverview(workspaceId);
		}

		return NextResponse.json({
			wabaId,
			onboardingStatus,
			business: business?.id
				? {
						id: business.id,
						name: business.name ?? null,
						tosStatus: upper(
							business.marketing_messages_onboarding_status?.status,
						),
					}
				: null,
			appId:
				app.ok && app.data.id && /^\d+$/.test(app.data.id) ? app.data.id : null,
			mmApiEnabled: refreshedOverview.channel.mmApiTosSigned,
			activatedNow,
			overview: refreshedOverview,
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{ error: "mm_api_status_failed" },
			{ status: 500 },
		);
	}
};
