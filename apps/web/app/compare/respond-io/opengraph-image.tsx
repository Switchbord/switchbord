import { buildOgImage, fetchWordmarkDataUrl, getSiteBaseUrl } from "@/lib/og";

export const runtime = "nodejs";
export const revalidate = 86400; // 24 h

export default async function og() {
	const wordmark = await fetchWordmarkDataUrl(getSiteBaseUrl());
	return await buildOgImage({
		title: "Switchbord vs respond.io",
		description:
			"Open source, EU-hosted, developer-first — a complete feature comparison",
		category: "Compare",
		wordmarkDataUrl: wordmark,
	});
}
