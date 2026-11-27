import { resolveOperatorWorkspaceAccess } from "@repo/database";
import { readCurrentWorkspaceIdCookie } from "@/lib/workspace-cookie";

const WORKSPACE_ID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CURRENT_WORKSPACE_COOKIE = "sw_workspace_id";
const LEGACY_CURRENT_WORKSPACE_COOKIE = "swb_workspace_id";
const LEGACY_CURRENT_WORKSPACE_COOKIE_2 = "current_workspace_id";

const resolveWorkspaceIdFromRequestCookie = (
	request: Request,
): string | null => {
	const cookieHeader = request.headers.get("cookie");
	if (!cookieHeader) {
		return null;
	}

	for (const cookie of cookieHeader.split(";")) {
		const entry = cookie.trim();
		if (!entry) {
			continue;
		}

		const separator = entry.indexOf("=");
		if (separator <= 0) {
			continue;
		}

		const name = entry.slice(0, separator).trim();
		if (
			name !== CURRENT_WORKSPACE_COOKIE &&
			name !== LEGACY_CURRENT_WORKSPACE_COOKIE &&
			name !== LEGACY_CURRENT_WORKSPACE_COOKIE_2
		) {
			continue;
		}

		const rawValue = entry.slice(separator + 1).trim();
		if (!rawValue) {
			return null;
		}

		try {
			const decodedValue = decodeURIComponent(rawValue);
			return WORKSPACE_ID_PATTERN.test(decodedValue) ? decodedValue : null;
		} catch {
			return null;
		}
	}

	return null;
};

export const resolveOperatorWorkspaceAccessForRequest = async (input: {
	readonly userId: string;
	readonly email?: string | null;
	readonly emailConfirmed?: boolean;
	readonly existingMembershipOnly?: boolean;
	readonly request?: Request;
	readonly userMetadata?: Record<string, unknown> | null;
}) => {
	const { request, ...accessInput } = input;
	const preferredWorkspaceId = request
		? resolveWorkspaceIdFromRequestCookie(request)
		: await readCurrentWorkspaceIdCookie();

	return resolveOperatorWorkspaceAccess({
		...accessInput,
		preferredWorkspaceId,
	});
};
