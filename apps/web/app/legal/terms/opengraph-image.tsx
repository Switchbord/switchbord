import { buildOgImage, fetchWordmarkDataUrl, getSiteBaseUrl } from "@/lib/og";

export const runtime = "nodejs";
export const revalidate = 86400; // 24 h

export default async function og() {
	const wordmark = await fetchWordmarkDataUrl(getSiteBaseUrl());
	return await buildOgImage({
		title: "Terms of Service",
		description: "The terms governing use of the Switchbord platform",
		category: "Legal",
		wordmarkDataUrl: wordmark,
	});
}
