import { handleContactCompatibility } from "@/lib/compat-contact";

export const POST = async (request: Request) =>
	handleContactCompatibility(request, "compat");
