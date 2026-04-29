import { auth } from "@repo/auth/server";
import {
	getUserSettingsProfile,
	normalizeUserSettingsPreferences,
	updateUserSettingsProfile,
} from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const settingsSchema = z.object({
	firstName: z.string().max(80).optional(),
	lastName: z.string().max(80).optional(),
	avatarUrl: z.string().max(2048).nullable().optional(),
	locale: z.enum(["en", "it"]).optional(),
	preferences: z.unknown().optional(),
});

const requireUserSettingsAccess = async () => {
	const authState = await auth();
	if (!authState.userId) {
		return { error: "unauthenticated" as const };
	}
	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});
	if (access.status !== "active" || !access.workspace) {
		return { error: "forbidden" as const };
	}
	return {
		workspaceId: access.workspace.id,
		userId: authState.userId,
		email: authState.user?.email ?? null,
	};
};

export const GET = async () => {
	const access = await requireUserSettingsAccess();
	if ("error" in access) {
		return NextResponse.json(
			{ error: access.error },
			{ status: access.error === "unauthenticated" ? 401 : 403 },
		);
	}
	const profile = await getUserSettingsProfile(access);
	return NextResponse.json({ profile });
};

export const PATCH = async (request: Request) => {
	const access = await requireUserSettingsAccess();
	if ("error" in access) {
		return NextResponse.json(
			{ error: access.error },
			{ status: access.error === "unauthenticated" ? 401 : 403 },
		);
	}
	const parsed = settingsSchema.safeParse(await request.json());
	if (!parsed.success) {
		return NextResponse.json(
			{ error: "invalid_payload", issues: parsed.error.flatten() },
			{ status: 400 },
		);
	}
	const existing = await getUserSettingsProfile(access);
	const profile = await updateUserSettingsProfile({
		...access,
		firstName: parsed.data.firstName ?? existing.firstName,
		lastName: parsed.data.lastName ?? existing.lastName,
		avatarUrl:
			parsed.data.avatarUrl === undefined
				? existing.avatarUrl
				: parsed.data.avatarUrl,
		locale: parsed.data.locale ?? existing.locale,
		preferences: normalizeUserSettingsPreferences({
			...existing.preferences,
			...(parsed.data.preferences && typeof parsed.data.preferences === "object"
				? (parsed.data.preferences as Record<string, unknown>)
				: {}),
		}),
	});
	return NextResponse.json({ profile });
};
