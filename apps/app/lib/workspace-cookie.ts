import { cookies } from "next/headers";
import type { NextResponse } from "next/server";

export const CURRENT_WORKSPACE_COOKIE = "sw_workspace_id";
const LEGACY_CURRENT_WORKSPACE_COOKIE = "swb_workspace_id";
const LEGACY_CURRENT_WORKSPACE_COOKIE_2 = "current_workspace_id";

export const currentWorkspaceCookieOptions = {
	httpOnly: true,
	secure: process.env.NODE_ENV === "production",
	sameSite: "lax" as const,
	path: "/",
	maxAge: 60 * 60 * 24 * 30,
};

const isWorkspaceIdLike = (value: string) =>
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
		value,
	);

export const readCurrentWorkspaceIdCookie = async (): Promise<
	string | null
> => {
	const cookieStore = await cookies();
	const value =
		cookieStore.get(CURRENT_WORKSPACE_COOKIE)?.value ??
		cookieStore.get(LEGACY_CURRENT_WORKSPACE_COOKIE)?.value ??
		cookieStore.get(LEGACY_CURRENT_WORKSPACE_COOKIE_2)?.value;
	if (!value) {
		return null;
	}
	return isWorkspaceIdLike(value) ? value : null;
};

export const setCurrentWorkspaceCookie = (
	response: NextResponse,
	workspaceId: string,
) => {
	response.cookies.set(
		CURRENT_WORKSPACE_COOKIE,
		workspaceId,
		currentWorkspaceCookieOptions,
	);
	response.cookies.delete(LEGACY_CURRENT_WORKSPACE_COOKIE);
	response.cookies.delete(LEGACY_CURRENT_WORKSPACE_COOKIE_2);
};

export const clearCurrentWorkspaceCookie = (response: NextResponse) => {
	response.cookies.delete(CURRENT_WORKSPACE_COOKIE);
	response.cookies.delete(LEGACY_CURRENT_WORKSPACE_COOKIE);
	response.cookies.delete(LEGACY_CURRENT_WORKSPACE_COOKIE_2);
};
