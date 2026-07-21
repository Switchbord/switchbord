import { getChangelogBySlug } from "@/lib/changelog";
import { buildOgImage, fetchWordmarkDataUrl, getSiteBaseUrl } from "@/lib/og";

export const runtime = "nodejs";
// Revalidate every hour so newly published entries get fresh OG images
export const revalidate = 3600;

type Props = {
	params: Promise<{ version: string }>;
};

export default async function og({ params }: Props) {
	const { version } = await params;
	const entry = getChangelogBySlug(version);

	const wordmark = await fetchWordmarkDataUrl(getSiteBaseUrl());

	return await buildOgImage({
		title: entry?.title ?? `v${version}`,
		description: entry?.summary ?? "Release notes for this Switchbord version",
		category: "Changelog",
		wordmarkDataUrl: wordmark,
	});
}
