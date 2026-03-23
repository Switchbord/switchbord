import { handleContactCompatibility } from "@/lib/compat-contact";

export const PUT = async (request: Request) =>
	handleContactCompatibility(request, "legacy");
