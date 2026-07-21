import { buildOgImage, fetchWordmarkDataUrl, getSiteBaseUrl } from "@/lib/og";

export const runtime = "nodejs";
export const revalidate = 86400; // 24 h

export default async function og() {
	const wordmark = await fetchWordmarkDataUrl(getSiteBaseUrl());
	return await buildOgImage({
		title: "Product",
		description:
			"Shared inbox, broadcast campaigns, AI agents, and full WhatsApp API access",
		wordmarkDataUrl: wordmark,
	});
}
