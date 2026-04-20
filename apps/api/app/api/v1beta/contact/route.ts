import { handleContactCompatibility } from "@/lib/compat-contact";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const PUT = async (request: Request) =>
	handleContactCompatibility(
		request,
		// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
		(await resolveDefaultWorkspaceId())!,
		"legacy",
	);
