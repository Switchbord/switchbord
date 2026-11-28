/**
 * BORD-179: Validate Phone Number ID and WABA ID against Meta Graph API.
 *
 * POST body:
 *   { kind: "phoneNumberId" | "wabaId", value: string }
 *
 * Response:
 *   { ok: true, displayName?, phoneNumber? } | { ok: false, error, meta? }
 *
 * The Settings identity fields call POST before saving. It runs the same
 * ownership check as the save routes (meta-phone-ownership.ts) with the
 * workspace's own management token: a phone number ID must be listed under
 * the channel's WABA (GET /{waba_id}/phone_numbers), a WABA ID must be
 * readable. The save routes repeat the check; this one only gives feedback.
 */
import { getSettingsOverview, readWorkspaceSecret } from "@repo/database";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { z } from "zod";
import { metaIdVerificationBody } from "@/lib/channel-identity-http";
import {
	isRealMetaId,
	verifyWorkspacePhoneOwnership,
	verifyWorkspaceWabaAccess,
} from "@/lib/meta-phone-ownership";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

const bodySchema = z.object({
	kind: z.enum(["phoneNumberId", "wabaId"]),
	value: z.string().trim().min(1).max(64),
});

export const GET = async (request: Request) => {
	try {
		const url = new URL(request.url);
		const wabaId = url.searchParams.get("wabaId");
		const fields = url.searchParams.get("fields");

		if (!wabaId) {
			return NextResponse.json(
				{ ok: false, error: "missing_waba_id" },
				{ status: 400 },
			);
		}

		const { workspaceId } = await requireChannelConfigAccess();

		const accessToken = await readWorkspaceSecret({
			workspaceId,
			kind: "meta-access-token",
			allowMissing: true,
		});
		if (!accessToken) {
			return NextResponse.json(
				{ ok: false, error: "missing_access_token" },
				{ status: 400 },
			);
		}

		const apiVersion = resolveProviderApiVersion();
		const fieldsParam = fields ?? "marketing_messages_onboarding_status";
		const metaUrl = `https://graph.facebook.com/${apiVersion}/${encodeURIComponent(wabaId)}?fields=${encodeURIComponent(fieldsParam)}`;
		const res = await fetch(metaUrl, {
			cache: "no-store",
			headers: { Authorization: `Bearer ${accessToken}` },
		});
		if (!res.ok) {
			const err = await res.json().catch(() => ({}));
			return NextResponse.json(
				{ ok: false, error: "meta_api_error", detail: err },
				{ status: 502 },
			);
		}
		const data = (await res.json()) as unknown;
		return NextResponse.json(data);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{
				ok: false,
				error: error instanceof Error ? error.message : "request_failed",
			},
			{ status: 400 },
		);
	}
};

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const { kind, value } = bodySchema.parse(await request.json());
		if (!isRealMetaId(value)) {
			return NextResponse.json(
				{ ok: false, error: "placeholder_or_invalid_id" },
				{ status: 400 },
			);
		}

		if (kind === "wabaId") {
			const access = await verifyWorkspaceWabaAccess({
				workspaceId,
				wabaId: value,
			});
			if (!access.ok) {
				return NextResponse.json(
					{ ok: false, ...metaIdVerificationBody(access) },
					{ status: access.status },
				);
			}
			return NextResponse.json({ ok: true });
		}

		// A phone number ID is checked against the channel's saved WABA.
		const overview = await getSettingsOverview(workspaceId);
		const owned = await verifyWorkspacePhoneOwnership({
			workspaceId,
			wabaId: overview.channel.wabaId,
			phoneNumberId: value,
		});
		if (!owned.ok) {
			return NextResponse.json(
				{ ok: false, ...metaIdVerificationBody(owned) },
				{ status: owned.status },
			);
		}
		return NextResponse.json({
			ok: true,
			...(owned.phone.verifiedName
				? { displayName: owned.phone.verifiedName }
				: {}),
			...(owned.phone.displayPhoneNumber
				? { phoneNumber: owned.phone.displayPhoneNumber }
				: {}),
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{
				ok: false,
				error: error instanceof Error ? error.message : "validation_failed",
			},
			{ status: 400 },
		);
	}
};
