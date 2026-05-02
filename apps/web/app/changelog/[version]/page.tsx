import type { Article, WithContext } from "@repo/seo/json-ld";
import { JsonLd } from "@repo/seo/json-ld";
import { createMetadata } from "@repo/seo/metadata";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { LandingNav } from "@/components/landing-nav";
import {
	getAllChangelog,
	getChangelogBySlug,
	markdownToHtml,
} from "@/lib/changelog";

type Props = {
	params: Promise<{ version: string }>;
};

export async function generateStaticParams() {
	const entries = getAllChangelog();
	return entries.map((e) => ({ version: e.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
	const { version } = await params;
	const entry = getChangelogBySlug(version);
	if (!entry) return {};

	const t = await getTranslations("changelog");
	return createMetadata({
		title: t("entry.metadataTitle", { title: entry.title }),
		description: entry.summary,
		pathname: `/changelog/${version}`,
	});
}

function formatDate(iso: string, locale: string): string {
	const d = new Date(iso);
	return d.toLocaleDateString(locale, {
		day: "numeric",
		month: "long",
		year: "numeric",
	});
}

const ChangelogEntryPage = async ({ params }: Props) => {
	const { version } = await params;
	const entry = getChangelogBySlug(version);
	if (!entry) notFound();

	const bodyHtml = markdownToHtml(entry.body);
	const allEntries = getAllChangelog();
	const currentIdx = allEntries.findIndex((e) => e.slug === version);
	const newer = currentIdx > 0 ? allEntries[currentIdx - 1] : null;
	const older =
		currentIdx < allEntries.length - 1 ? allEntries[currentIdx + 1] : null;
	const t = await getTranslations("changelog.entry");
	const locale = await getLocale();

	const articleJsonLd: WithContext<Article> = {
		"@context": "https://schema.org",
		"@type": "Article",
		headline: entry.title,
		datePublished: entry.date,
		description: entry.summary ?? "",
		author: {
			"@type": "Organization",
			name: "Switchbord",
			url: "https://switchbord.ai",
		},
		publisher: {
			"@type": "Organization",
			name: "Switchbord",
			url: "https://switchbord.ai",
		},
	};

	return (
		<div className="min-h-screen bg-background text-foreground">
			<JsonLd code={articleJsonLd} />
			<LandingNav />

			<main className="mx-auto max-w-3xl px-6 py-16">
				<div className="mb-8">
					<Link
						href={"/changelog" as Route}
						className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
					>
						<svg
							viewBox="0 0 16 16"
							fill="currentColor"
							className="size-3.5"
							aria-hidden="true"
						>
							<path
								fillRule="evenodd"
								d="M14 8a.75.75 0 0 1-.75.75H4.56l2.22 2.22a.75.75 0 1 1-1.06 1.06l-3.5-3.5a.75.75 0 0 1 0-1.06l3.5-3.5a.75.75 0 0 1 1.06 1.06L4.56 7.25H13.25A.75.75 0 0 1 14 8Z"
								clipRule="evenodd"
							/>
						</svg>
						{t("allReleases")}
					</Link>
				</div>

				<div className="mb-10 border-b border-border pb-8">
					<div className="mb-3 flex flex-wrap items-center gap-2">
						<span className="inline-flex items-center rounded-full bg-zinc-100 px-2.5 py-0.5 font-mono text-sm font-medium text-zinc-700">
							{entry.version}
						</span>
						{entry.date && (
							<time
								dateTime={entry.date}
								className="text-sm text-muted-foreground"
							>
								{formatDate(entry.date, locale)}
							</time>
						)}
					</div>

					<h1 className="text-3xl font-bold tracking-tight">{entry.title}</h1>

					{entry.summary && (
						<p className="mt-3 text-muted-foreground">{entry.summary}</p>
					)}
				</div>

				<article
					className="prose-like"
					// biome-ignore lint/security/noDangerouslySetInnerHtml: controlled markdown-to-HTML conversion from local MDX files
					dangerouslySetInnerHTML={{ __html: bodyHtml }}
				/>

				<div className="mt-14 flex items-center justify-between gap-4 border-t border-border pt-8">
					{older ? (
						<Link
							href={`/changelog/${older.slug}` as Route}
							className="group flex flex-col items-start text-sm"
						>
							<span className="text-xs text-muted-foreground">
								{t("older")}
							</span>
							<span className="mt-0.5 font-medium text-muted-foreground transition-colors group-hover:text-foreground">
								← {older.version}
							</span>
						</Link>
					) : (
						<span />
					)}
					{newer ? (
						<Link
							href={`/changelog/${newer.slug}` as Route}
							className="group flex flex-col items-end text-sm"
						>
							<span className="text-xs text-muted-foreground">
								{t("newer")}
							</span>
							<span className="mt-0.5 font-medium text-muted-foreground transition-colors group-hover:text-foreground">
								{newer.version} →
							</span>
						</Link>
					) : (
						<span />
					)}
				</div>
			</main>
		</div>
	);
};

export default ChangelogEntryPage;
