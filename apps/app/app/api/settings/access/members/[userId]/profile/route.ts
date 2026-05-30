import {
	getSettingsOverview,
	getUserSettingsProfile,
	normalizeUserSettingsPreferences,
	updateUserSettingsProfile,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAccessManagementAccess } from "@/lib/settings-auth";

const profileSchema = z.object({
	firstName: z.string().max(80).default(""),
	lastName: z.string().max(80).default(""),
	avatarUrl: z.string().max(2048).nullable().default(null),
});

interface RouteContext {
	readonly params: Promise<{ readonly userId: string }>;
}

/**
 * PATCH /api/settings/access/members/:userId/profile
 *
 * Admin-only endpoint that lets workspace owners/admins update the
 * firstName, lastName, and avatarUrl of any workspace member without
 * touching their locale or notification preferences.
 */
export const PATCH = async (request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await requireAccessManagementAccess();
		const { userId: targetUserId } = await context.params;

		const parsed = profileSchema.safeParse(
			await request.json().catch(() => ({})),
		);
		if (!parsed.success) {
			return NextResponse.json(
				{ error: "invalid_payload", issues: parsed.error.flatten() },
				{ status: 400 },
			);
		}

		// Fetch existing settings to preserve locale and preferences
		const existing = await getUserSettingsProfile({
			workspaceId,
			userId: targetUserId,
		});

		// Update only name + avatar; preserve locale and preferences
		await updateUserSettingsProfile({
			workspaceId,
			userId: targetUserId,
			firstName: parsed.data.firstName,
			lastName: parsed.data.lastName,
			avatarUrl: parsed.data.avatarUrl,
			locale: existing.locale,
			preferences: normalizeUserSettingsPreferences({
				...existing.preferences,
			}),
		});

		// Return updated overview so the UI can refresh the member list
		const overview = await getSettingsOverview(workspaceId);
		return NextResponse.json({ overview });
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
				error: error instanceof Error ? error.message : "profile_update_failed",
			},
			{ status: 500 },
		);
	}
};
