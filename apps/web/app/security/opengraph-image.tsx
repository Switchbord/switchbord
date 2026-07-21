import { buildOgImage, fetchWordmarkDataUrl, getSiteBaseUrl } from "@/lib/og";

export const runtime = "nodejs";
export const revalidate = 86400; // 24 h

export default async function og() {
	const wordmark = await fetchWordmarkDataUrl(getSiteBaseUrl());
	return await buildOgImage({
		title: "Security",
		description:
			"Open source, EU data residency, AES-256 encryption, and GDPR compliance",
		wordmarkDataUrl: wordmark,
	});
}
