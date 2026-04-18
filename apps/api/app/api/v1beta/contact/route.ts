import { handleContactCompatibility } from "@/lib/compat-contact";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const PUT = async (request: Request) =>
	handleContactCompatibility(
		request,
		(await resolveDefaultWorkspaceId())!,
		"legacy",
	);
