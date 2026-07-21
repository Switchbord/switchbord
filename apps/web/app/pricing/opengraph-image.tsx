import { buildOgImage, fetchWordmarkDataUrl, getSiteBaseUrl } from "@/lib/og";

export const runtime = "nodejs";
export const revalidate = 86400; // 24 h

export default async function og() {
	const wordmark = await fetchWordmarkDataUrl(getSiteBaseUrl());
	return await buildOgImage({
		title: "Pricing",
		description:
			"Self-host for free, managed EU Cloud, or Enterprise with dedicated infrastructure",
		wordmarkDataUrl: wordmark,
	});
}
