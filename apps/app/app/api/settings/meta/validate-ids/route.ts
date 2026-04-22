/**
 * BORD-179: Validate Phone Number ID and WABA ID against Meta Graph API.
 *
 * POST body:
 *   { kind: "phoneNumberId" | "wabaId", value: string }
 *
 * Response:
 *   { ok: true, displayName?, phoneNumber? } | { ok: false, error, errorCode? }
 *
 * Uses the workspace's stored `meta-access-token` (vault) as bearer.
 */
import { readWorkspaceSecret } from "@repo/database";
import { validatePhoneNumberId, validateWabaId } from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";

const bodySchema = z.object({
	kind: z.enum(["phoneNumberId", "wabaId"]),
	value: z.string().trim().min(1).max(64),
});

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const { kind, value } = bodySchema.parse(await request.json());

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

		const result =
			kind === "phoneNumberId"
				? await validatePhoneNumberId(value, { accessToken })
				: await validateWabaId(value, { accessToken });

		return NextResponse.json(result);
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
