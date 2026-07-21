import { buildOgImage, fetchWordmarkDataUrl, getSiteBaseUrl } from "@/lib/og";

export const runtime = "nodejs";
export const revalidate = 86400; // 24 h

export default async function og() {
	const wordmark = await fetchWordmarkDataUrl(getSiteBaseUrl());
	return await buildOgImage({
		title: "Privacy Policy",
		description: "How Switchbord collects, stores, and protects your data",
		category: "Legal",
		wordmarkDataUrl: wordmark,
	});
}
