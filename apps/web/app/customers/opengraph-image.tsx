import { buildOgImage, fetchWordmarkDataUrl, getSiteBaseUrl } from "@/lib/og";

export const runtime = "nodejs";
export const revalidate = 86400; // 24 h

export default async function og() {
	const wordmark = await fetchWordmarkDataUrl(getSiteBaseUrl());
	return await buildOgImage({
		title: "Customers",
		description:
			"Real teams, real results — see how companies run WhatsApp operations with Switchbord",
		wordmarkDataUrl: wordmark,
	});
}
