import { handleContactCompatibility } from "@/lib/compat-contact";
import {
	rejectUnauthorizedLegacyCompatRequest,
	validateLegacyCompatSecret,
} from "@/lib/legacy-compat-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const PUT = async (request: Request) => {
	if (!validateLegacyCompatSecret(request)) {
		return rejectUnauthorizedLegacyCompatRequest();
	}

	return handleContactCompatibility(
		request,
		// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
		(await resolveDefaultWorkspaceId())!,
		"legacy",
	);
};
