import { buildOgImage, fetchWordmarkDataUrl, getSiteBaseUrl } from "@/lib/og";

export const runtime = "nodejs";
export const revalidate = 86400; // 24 h

// Mirror the caseStudies data inline — avoids importing the full page module
// and keeps this file self-contained for the OG runtime context.
const storyMeta: Record<
	string,
	{ company: string; title: string; result: string }
> = {
	gbvai: {
		company: "GBVAI",
		title: "GBVAI — Internal Migration from Charles",
		result: "100% message delivery visibility",
	},
};

type Props = {
	params: Promise<{ slug: string }>;
};

export default async function og({ params }: Props) {
	const { slug } = await params;
	const meta = storyMeta[slug];

	const wordmark = await fetchWordmarkDataUrl(getSiteBaseUrl());

	return await buildOgImage({
		title: meta?.company ?? slug,
		description: meta?.title ?? "Customer story",
		category: "Customers",
		wordmarkDataUrl: wordmark,
	});
}
