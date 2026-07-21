import { buildOgImage, fetchWordmarkDataUrl, getSiteBaseUrl } from "@/lib/og";

export const runtime = "nodejs";
export const revalidate = 86400; // 24 h

export default async function og() {
	const wordmark = await fetchWordmarkDataUrl(getSiteBaseUrl());
	return await buildOgImage({
		title: "Switchbord vs Charles",
		description:
			"Self-serve sign-up, transparent pricing, AI-native — a complete feature comparison",
		category: "Compare",
		wordmarkDataUrl: wordmark,
	});
}
